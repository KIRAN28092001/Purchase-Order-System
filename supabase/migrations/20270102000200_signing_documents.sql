-- Work orders: the subcontractor signs a document uploaded on the work order (a PDF, kind
-- "Document to sign"). Sending needs at least one. The signing email carries the documents as
-- attachments, the signing page shows them, and the signed PDF is those pages, stamped, then the
-- work order with the signature and the signing record. The signed copy email attaches it.

-- ---------------------------------------------------------------------------
-- Uploading the document to sign
-- ---------------------------------------------------------------------------
create or replace function public.document_rule(p_entity text, p_category public.document_category) returns text
language sql immutable set search_path = public as $$
  select case
    when p_entity = 'purchase_order' and p_category in ('quote', 'photo', 'other') then 'po.create'
    when p_entity = 'goods_receipt' and p_category in ('delivery_slip', 'photo', 'other') then 'grn.create'
    when p_entity = 'vendor_invoice' and p_category in ('invoice_scan', 'other') then 'invoice.record'
    when p_entity = 'payment' and p_category in ('payment_proof', 'other') then 'payment.record'
    when p_entity = 'vendor' and p_category in ('w9', 'insurance', 'license', 'other') then 'vendor.manage'
    when p_entity = 'work_order' and p_category in ('signing_document', 'quote', 'photo', 'other') then 'wo.create'
  end
$$;

-- A document to sign is a PDF, added while the work order can still change. Once sent, what
-- the subcontractor was asked to sign stays as it was.
create or replace function public.signing_document_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.category = 'signing_document' then
    if new.entity_type <> 'work_order' then raise exception 'A document to sign belongs on a work order'; end if;
    if new.mime_type <> 'application/pdf' then raise exception 'The document to sign must be a PDF'; end if;
    if not exists (select 1 from public.work_orders w where w.id = new.entity_id and w.status in ('draft', 'declined')) then
      raise exception 'Documents to sign can only be added while the work order is a draft. Recall it first.';
    end if;
  end if;
  return new;
end $$;
create trigger documents_signing_guard before insert on public.documents
  for each row execute function public.signing_document_guard();

create or replace function public.remove_document(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare d public.documents;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into d from public.documents where id = p_id for update;
  if not found or d.status <> 'active' or (d.project_id is not null and not public.can_view_project(d.project_id)) then
    raise exception 'Document not found';
  end if;
  if d.category = 'po_pdf' then raise exception 'A PO PDF is the record of what was sent and can''t be removed'; end if;
  if d.category = 'work_order_pdf' then raise exception 'A signed work order is the record of what was signed and can''t be removed'; end if;
  if d.category = 'signing_document' and not exists (select 1 from public.work_orders w where w.id = d.entity_id and w.status in ('draft', 'declined')) then
    raise exception 'This document was sent for signature and can''t be removed. Recall the work order first.';
  end if;
  if d.uploaded_by is distinct from auth.uid() then
    perform public.require_permission(public.document_rule(d.entity_type, d.category), d.project_id);
  end if;
  if length(coalesce(trim(p_reason), '')) < 2 then raise exception 'Give a reason for removing it'; end if;
  update public.documents set status = 'removed', removed_by = auth.uid(), removed_at = now(),
    remove_reason = left(trim(p_reason), 2000) where id = p_id;
  perform public.log_audit('remove_document', d.entity_type, d.entity_id, d.project_id,
    format('Removed %s from %s', d.file_name, (select label from public.document_target(d.entity_type, d.entity_id))),
    jsonb_build_object('document_id', p_id, 'reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------------
-- The snapshot names the documents, with their fingerprints
-- ---------------------------------------------------------------------------
create or replace function public.work_order_signing_documents(p_wo uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'file_name', d.file_name, 'title', d.title,
    'size', d.size_bytes, 'sha256', d.sha256) order by d.created_at), '[]'::jsonb)
  from public.documents d
  where d.entity_type = 'work_order' and d.entity_id = p_wo and d.category = 'signing_document' and d.status = 'active'
$$;

alter table public.outbound_emails add column attachments uuid[] not null default '{}';

create or replace function public.send_work_order(p_wo uuid, p_signer_name text, p_signer_email text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  wo public.work_orders;
  v public.vendors;
  pr public.projects;
  v_problems text[];
  v_sig text;
  v_people text[] := '{}';
  u uuid;
  v_name text := trim(coalesce(p_signer_name, ''));
  v_email text := lower(trim(coalesce(p_signer_email, '')));
  v_token text;
  v_snapshot jsonb;
  v_exp timestamptz;
  v_docs uuid[];
  v_company text := coalesce(nullif(trim((select value ->> 'name' from public.app_settings where key = 'company')), ''), 'MC Aquatic Construction');
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into wo from public.work_orders where id = p_wo for update;
  if not found or not public.can_view_project(wo.project_id) then raise exception 'Work order not found'; end if;
  perform public.require_permission('wo.send', wo.project_id);
  if wo.status not in ('draft', 'declined') then raise exception 'Only a draft or declined work order can be sent'; end if;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'Enter the name of the person who will sign'; end if;
  if length(v_email) > 200 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter the signer''s email address'; end if;
  select * into v from public.vendors where id = wo.vendor_id;
  select * into pr from public.projects where id = wo.project_id;
  if not v.is_active then raise exception '% is inactive', v.name; end if;
  if not v.is_subcontractor then raise exception '% isn''t marked as a subcontractor', v.name; end if;
  if wo.total <= 0 then raise exception 'The work order total is $0. Add the amounts first.'; end if;
  select coalesce(array_agg(d.id order by d.created_at), '{}') into v_docs from public.documents d
  where d.entity_type = 'work_order' and d.entity_id = wo.id and d.category = 'signing_document' and d.status = 'active';
  if cardinality(v_docs) = 0 then raise exception 'Attach the document to be signed first (a PDF, under Documents, kind "Document to sign")'; end if;

  -- Required documents. Anything missing or expired stops the send and alerts the President,
  -- Vice President and the job's project manager (once a day for the same problems).
  select array_agg(public.compliance_problem_text(i.label, i.status, i.expires_on) order by i.label),
         md5(string_agg(i.kind || ':' || i.status || ':' || coalesce(i.expires_on::text, ''), ',' order by i.kind))
  into v_problems, v_sig
  from public.vendor_compliance_items(v.id) i where i.status <> 'current';
  if v_problems is not null then
    for u in select public.work_order_alert_people(pr.id) loop
      perform public.notify(u, 'wo_compliance',
        format('%s can''t go to %s: no active documentation', wo.wo_number, v.name),
        format('%s isn''t current for %s (job %s, %s). %s. The work order wasn''t sent. Upload current documents on the vendor page, then send it again.',
          v.name, wo.wo_number, pr.job_number, pr.name, array_to_string(v_problems, '. ')),
        '/vendors/' || v.id, 'work_order', wo.id,
        format('wo_comp:%s:%s:%s', wo.id, v_sig, public.company_today()), true);
      v_people := v_people || (select coalesce(full_name, email) from public.profiles where id = u);
    end loop;
    perform public.log_audit('send_blocked', 'work_order', wo.id, wo.project_id,
      format('%s not sent: %s', wo.wo_number, array_to_string(v_problems, '; ')), jsonb_build_object('problems', to_jsonb(v_problems)));
    perform public.send_emails_soon();
    return jsonb_build_object('sent', false, 'problems', to_jsonb(v_problems), 'notified', to_jsonb(v_people));
  end if;

  update public.work_orders set signer_name = v_name, signer_email = v_email where id = wo.id;
  v_snapshot := public.work_order_document(wo.id) || jsonb_build_object('signer', jsonb_build_object('name', v_name, 'email', v_email),
    'documents', public.work_order_signing_documents(wo.id));
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_exp := now() + make_interval(days => least(greatest(public.setting_int('work_order_link_days', 30), 1), 90));
  insert into public.work_order_signatures (wo_id, token_hash, signer_name, signer_email, snapshot, snapshot_sha256, sent_by, expires_at)
  values (wo.id, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_name, v_email, v_snapshot,
          encode(sha256(convert_to(v_snapshot::text, 'UTF8')), 'hex'), auth.uid(), v_exp);
  update public.work_orders set status = 'sent', sent_at = now(), sent_by = auth.uid(), updated_at = now(), version = version + 1
  where id = wo.id returning * into wo;
  insert into public.outbound_emails (to_email, to_name, subject, body, link_path, link_label, wo_id, attachments)
  values (v_email, v_name, format('Work order %s from %s to review and sign', wo.wo_number, v_company),
    format(E'%s sent you work order %s for %s.\nJob: %s %s%s\nTotal: $%s\n\nThe %s to sign %s attached. Please review and sign online by %s, using the button below. You can also decline there and say why.\nThe link is just for you. Please don''t forward it.',
      v_company, wo.wo_number, wo.title, pr.job_number, pr.name, coalesce(', ' || pr.location, ''),
      to_char(wo.total, 'FM999,999,999,990.00'),
      case when cardinality(v_docs) = 1 then 'document' else 'documents' end, case when cardinality(v_docs) = 1 then 'is' else 'are' end,
      to_char(v_exp at time zone public.company_tz(), 'FMMon FMDD, YYYY')),
    '/sign#' || v_token, 'Review and sign', wo.id, v_docs);
  perform public.log_audit('send', 'work_order', wo.id, wo.project_id,
    format('Sent %s to %s <%s> for signature', wo.wo_number, v_name, v_email), jsonb_build_object('expires_at', v_exp, 'total', wo.total));
  perform public.check_budget_alerts(wo.project_id);
  perform public.send_emails_soon();
  return jsonb_build_object('sent', true, 'expires_at', v_exp, 'signer_email', v_email);
end $$;

create or replace function public.signing_queue_copy(p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare
  s public.work_order_signatures;
  wo public.work_orders;
  v_company text := coalesce(nullif(trim((select value ->> 'name' from public.app_settings where key = 'company')), ''), 'MC Aquatic Construction');
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then raise exception 'This link isn''t valid'; end if;
  select * into s from public.work_order_signatures where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found or s.status <> 'signed' then raise exception 'There is no signed copy for this link'; end if;
  select * into wo from public.work_orders where id = s.wo_id;
  if exists (select 1 from public.outbound_emails where wo_id = wo.id and created_at >= s.signed_at and subject like 'Signed copy%') then return; end if;
  insert into public.outbound_emails (to_email, to_name, subject, body, link_path, link_label, wo_id, attachments)
  values (s.signer_email, s.signed_name, format('Signed copy of work order %s', wo.wo_number),
    format(E'Thank you. You signed work order %s for %s on %s.\nThe signed copy, with the signing record, is attached. You can also download it from the link below until %s. Please save a copy for your records.',
      wo.wo_number, wo.title, to_char(s.signed_at at time zone public.company_tz(), 'FMMon FMDD, YYYY'),
      to_char(s.expires_at at time zone public.company_tz(), 'FMMon FMDD, YYYY')),
    '/sign#' || p_token, 'Download the signed copy', wo.id,
    case when s.document_id is null then '{}'::uuid[] else array[s.document_id] end);
  perform public.send_emails_soon();
end $$;

-- ---------------------------------------------------------------------------
-- Emails: attachments go out with them
-- ---------------------------------------------------------------------------
drop function public.claim_outbound_emails(int);
create function public.claim_outbound_emails(p_limit int default null)
returns table (id uuid, to_email text, to_name text, subject text, body text, link text, link_label text, company text, app_url text,
               attachments jsonb)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_limit int := least(greatest(coalesce(p_limit, public.setting_int('email_batch_size', 20)), 1), 100);
  v_url text := rtrim(coalesce((select value #>> '{}' from public.app_settings where key = 'app_url'), ''), '/');
  v_company text := coalesce((select value ->> 'name' from public.app_settings where key = 'company'), '');
begin
  update public.outbound_emails o set status = 'skipped', error = 'Not sent: older than 2 days', link_path = null
  where o.status in ('pending', 'sending') and o.created_at < now() - interval '2 days';
  return query
  with pick as (
    select o.id from public.outbound_emails o
    where (o.status = 'pending' or (o.status = 'sending' and o.claimed_at < now() - interval '15 minutes')) and o.attempts < 3
    order by o.created_at limit v_limit for update skip locked
  ), claimed as (
    update public.outbound_emails o set status = 'sending', claimed_at = now(), attempts = o.attempts + 1
    from pick where o.id = pick.id
    returning o.id, o.to_email, o.to_name, o.subject, o.body, o.link_path, o.link_label, o.attachments, o.created_at
  )
  select c.id, c.to_email, c.to_name, c.subject, c.body, case when c.link_path is null then null else v_url || c.link_path end,
         c.link_label, v_company, v_url,
         (select coalesce(jsonb_agg(jsonb_build_object('path', d.storage_path, 'file_name', d.file_name, 'size', d.size_bytes,
                   'sha256', d.sha256) order by a.n), '[]'::jsonb)
          from unnest(c.attachments) with ordinality a(doc, n) join public.documents d on d.id = a.doc and d.status = 'active')
  from claimed c order by c.created_at;
end $$;

-- ---------------------------------------------------------------------------
-- The signing function reads the documents
-- ---------------------------------------------------------------------------
-- One document named in a signature's snapshot, for the signer to open. Not after the link
-- was withdrawn or ran out.
create or replace function public.signing_document_file(p_hash text, p_doc uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.work_order_signatures; d public.documents;
begin
  select * into s from public.work_order_signatures where token_hash = p_hash;
  if not found then raise exception 'This link isn''t valid. Ask the person who sent it for a new one.'; end if;
  if public.signing_state(s) in ('cancelled', 'expired') then raise exception 'This link no longer opens documents. Ask the person who sent it for a new one.'; end if;
  if not exists (select 1 from jsonb_array_elements(coalesce(s.snapshot -> 'documents', '[]'::jsonb)) x where (x ->> 'id')::uuid = p_doc) then
    raise exception 'That document isn''t part of this work order';
  end if;
  select * into d from public.documents where id = p_doc;
  return jsonb_build_object('path', d.storage_path, 'file_name', d.file_name,
    'sha256', (select x ->> 'sha256' from jsonb_array_elements(s.snapshot -> 'documents') x where (x ->> 'id')::uuid = p_doc));
end $$;

-- Every document named in a signed snapshot, in order, to build the signed PDF from.
create or replace function public.signing_source_files(p_signature uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'path', d.storage_path, 'file_name', x.value ->> 'file_name',
    'sha256', x.value ->> 'sha256') order by x.n), '[]'::jsonb)
  from public.work_order_signatures s
  cross join lateral jsonb_array_elements(coalesce(s.snapshot -> 'documents', '[]'::jsonb)) with ordinality x(value, n)
  join public.documents d on d.id = (x.value ->> 'id')::uuid
  where s.id = p_signature
$$;

revoke all on function public.signing_document_guard(), public.work_order_signing_documents(uuid), public.claim_outbound_emails(int),
  public.signing_document_file(text, uuid), public.signing_source_files(uuid), public.send_work_order(uuid, text, text),
  public.signing_queue_copy(text), public.remove_document(uuid, text)
  from public, anon, authenticated;
grant execute on function public.send_work_order(uuid, text, text), public.remove_document(uuid, text) to authenticated;
grant execute on function public.claim_outbound_emails(int), public.signing_document_file(text, uuid), public.signing_source_files(uuid),
  public.signing_queue_copy(text), public.work_order_signing_documents(uuid) to service_role;
