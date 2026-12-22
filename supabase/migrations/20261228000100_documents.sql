-- MCA Procurement: documents.
-- Files attached to POs, receipts, invoices, payments and vendors, and the PO PDF stored
-- for each approved revision. Files live in the private procurement-docs bucket.
--
-- Nobody uploads to the bucket directly. The documents Edge Function takes the file, checks
-- its first bytes (PDF, PNG, JPEG or WebP only) and its size, asks begin_document as the
-- signed-in user (which checks their permission and makes a pending row), writes the file
-- with the service key, and then calls complete_document as the service role. A stored file
-- is never overwritten or deleted. Removing a document hides it and keeps the file.
-- Who can see a document follows who can see the record it is attached to.

insert into public.app_settings (key, value, description) values
  ('document_max_mb', '15'::jsonb, 'Largest file that can be attached, in MB'),
  ('po_terms', to_jsonb(''::text), 'Terms and conditions printed on the PO PDF')
on conflict (key) do nothing;

create type public.document_category as enum (
  'quote', 'po_pdf', 'delivery_slip', 'photo', 'invoice_scan', 'payment_proof', 'w9', 'insurance', 'license', 'other');
create type public.document_status as enum ('pending', 'active', 'removed');

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  entity_type text not null check (entity_type in ('purchase_order', 'goods_receipt', 'vendor_invoice', 'payment', 'vendor')),
  entity_id uuid not null,
  project_id uuid references public.projects(id),
  po_id uuid references public.purchase_orders(id),
  vendor_id uuid references public.vendors(id),
  category public.document_category not null,
  title text check (title is null or length(title) <= 200),
  file_name text not null check (length(file_name) between 1 and 200),
  mime_type text not null check (mime_type in ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text not null unique,
  po_revision_no int,
  expires_on date,
  status public.document_status not null default 'pending',
  uploaded_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  removed_by uuid references public.profiles(id),
  removed_at timestamptz,
  remove_reason text check (remove_reason is null or length(remove_reason) <= 2000),
  check ((category = 'po_pdf') = (po_revision_no is not null))
);
create index documents_entity on public.documents (entity_type, entity_id) where status = 'active';
create index documents_po on public.documents (po_id) where status = 'active';
create unique index documents_po_pdf on public.documents (po_id, po_revision_no) where category = 'po_pdf';

-- Rows change only through the functions below, and never lose what was stored.
create or replace function public.documents_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then raise exception 'Documents are never deleted'; end if;
  if new.storage_path <> old.storage_path or new.entity_id <> old.entity_id or new.entity_type <> old.entity_type
     or new.mime_type <> old.mime_type or new.category <> old.category or new.uploaded_by is distinct from old.uploaded_by then
    raise exception 'A stored document can''t be changed';
  end if;
  if old.status = 'active' and new.sha256 is distinct from old.sha256 then raise exception 'A stored document can''t be changed'; end if;
  if old.status = 'removed' and new.status <> 'removed' then raise exception 'A removed document stays removed'; end if;
  return new;
end $$;
create trigger documents_guard before update or delete on public.documents
  for each row execute function public.documents_guard();

-- Which categories go on which record, and the permission needed to add them.
create or replace function public.document_rule(p_entity text, p_category public.document_category) returns text
language sql immutable set search_path = public as $$
  select case
    when p_entity = 'purchase_order' and p_category in ('quote', 'photo', 'other') then 'po.create'
    when p_entity = 'goods_receipt' and p_category in ('delivery_slip', 'photo', 'other') then 'grn.create'
    when p_entity = 'vendor_invoice' and p_category in ('invoice_scan', 'other') then 'invoice.record'
    when p_entity = 'payment' and p_category in ('payment_proof', 'other') then 'payment.record'
    when p_entity = 'vendor' and p_category in ('w9', 'insurance', 'license', 'other') then 'vendor.manage'
  end
$$;

-- The record a document is attached to: its project, PO and vendor. Null if it doesn't exist.
create or replace function public.document_target(p_entity text, p_id uuid,
  out project_id uuid, out po_id uuid, out vendor_id uuid, out label text)
language plpgsql stable security definer set search_path = public as $$
begin
  if p_entity = 'purchase_order' then
    select p.project_id, p.id, p.vendor_id, p.po_number into project_id, po_id, vendor_id, label
    from public.purchase_orders p where p.id = p_id;
  elsif p_entity = 'goods_receipt' then
    select p.project_id, p.id, p.vendor_id, g.grn_number into project_id, po_id, vendor_id, label
    from public.goods_receipts g join public.purchase_orders p on p.id = g.po_id where g.id = p_id;
  elsif p_entity = 'vendor_invoice' then
    select i.project_id, i.po_id, i.vendor_id, i.number into project_id, po_id, vendor_id, label
    from public.vendor_invoices i where i.id = p_id;
  elsif p_entity = 'payment' then
    select null, null, m.vendor_id, m.number into project_id, po_id, vendor_id, label
    from public.payments m where m.id = p_id;
  elsif p_entity = 'vendor' then
    select null, null, v.id, v.name into project_id, po_id, vendor_id, label from public.vendors v where v.id = p_id;
  end if;
end $$;

-- A file name that is safe in a storage path and still recognizable.
create or replace function public.safe_file_name(p_name text, p_mime text) returns text
language sql immutable set search_path = public as $$
  select left(coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(coalesce(p_name, ''), '\.[A-Za-z0-9]{1,5}$', ''),
           '[^A-Za-z0-9._-]+', '-', 'g'), '^[-.]+|[-.]+$', '', 'g'), ''), 'file'), 80)
         || case p_mime when 'application/pdf' then '.pdf' when 'image/png' then '.png' when 'image/jpeg' then '.jpg' else '.webp' end
$$;

-- Called by the Edge Function as the signed-in user, before the file is stored.
create or replace function public.begin_document(p_entity text, p_entity_id uuid, p_category public.document_category,
  p_file_name text, p_mime text, p_size bigint, p_title text default null, p_expires_on date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t record;
  v_perm text := public.document_rule(p_entity, p_category);
  v_max bigint := coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'document_max_mb'), 15) * 1024 * 1024;
  v_id uuid := gen_random_uuid();
  v_path text;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  if v_perm is null then raise exception 'A % can''t be attached here', replace(p_category::text, '_', ' '); end if;
  select * into t from public.document_target(p_entity, p_entity_id);
  if t.vendor_id is null or (t.project_id is not null and not public.can_view_project(t.project_id)) then
    raise exception 'Record not found';
  end if;
  perform public.require_permission(v_perm, t.project_id);
  if p_mime not in ('application/pdf', 'image/png', 'image/jpeg', 'image/webp') then
    raise exception 'Only PDF, PNG, JPEG and WebP files can be attached';
  end if;
  if p_size is null or p_size <= 0 then raise exception 'The file is empty'; end if;
  if p_size > v_max then raise exception 'Files can be up to % MB', v_max / 1024 / 1024; end if;
  if p_title is not null and length(p_title) > 200 then raise exception 'The title is too long'; end if;
  if p_expires_on is not null and p_category not in ('insurance', 'license', 'w9') then
    raise exception 'Only insurance, license and W-9 documents have an expiry date';
  end if;
  v_path := coalesce(t.project_id::text, case p_entity when 'vendor' then 'vendors' else 'payments' end)
            || '/' || v_id || '/' || public.safe_file_name(p_file_name, p_mime);
  insert into public.documents (id, entity_type, entity_id, project_id, po_id, vendor_id, category, title, file_name,
    mime_type, size_bytes, storage_path, expires_on, uploaded_by)
  values (v_id, p_entity, p_entity_id, t.project_id, t.po_id, t.vendor_id, p_category, nullif(trim(p_title), ''),
    left(coalesce(nullif(trim(p_file_name), ''), 'file'), 200), p_mime, p_size, v_path, p_expires_on, auth.uid());
  return jsonb_build_object('id', v_id, 'path', v_path);
end $$;

-- Called by the Edge Function with the service key, before the PO PDF is stored.
-- Returns the stored PDF for that revision if there already is one.
create or replace function public.begin_po_pdf(p_po uuid, p_revision_no int, p_user uuid, p_size bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  d public.documents;
  v_id uuid := gen_random_uuid();
  v_path text;
begin
  select * into po from public.purchase_orders where id = p_po;
  if not found then raise exception 'PO not found'; end if;
  if not exists (select 1 from public.po_revisions where po_id = p_po and revision_no = p_revision_no and status in ('approved', 'superseded')) then
    raise exception 'Only an approved revision gets a PDF';
  end if;
  select * into d from public.documents where po_id = p_po and po_revision_no = p_revision_no and category = 'po_pdf';
  if found then return jsonb_build_object('id', d.id, 'path', d.storage_path, 'status', d.status, 'existing', true); end if;
  v_path := po.project_id || '/' || v_id || '/' || public.safe_file_name(po.po_number || '-' || public.rev_code(p_revision_no), 'application/pdf');
  insert into public.documents (id, entity_type, entity_id, project_id, po_id, vendor_id, category, title, file_name,
    mime_type, size_bytes, storage_path, po_revision_no, uploaded_by)
  values (v_id, 'purchase_order', p_po, po.project_id, p_po, po.vendor_id, 'po_pdf',
    po.po_number || ' ' || public.rev_code(p_revision_no), po.po_number || '-' || public.rev_code(p_revision_no) || '.pdf',
    'application/pdf', p_size, v_path, p_revision_no, p_user)
  on conflict do nothing;
  if not found then
    select * into d from public.documents where po_id = p_po and po_revision_no = p_revision_no and category = 'po_pdf';
    return jsonb_build_object('id', d.id, 'path', d.storage_path, 'status', d.status, 'existing', true);
  end if;
  return jsonb_build_object('id', v_id, 'path', v_path, 'status', 'pending', 'existing', false);
end $$;

create or replace function public.rev_code(p_no int) returns text language sql immutable as $$
  select case when p_no = 0 then 'Original' else 'Rev' || lpad(p_no::text, 2, '0') end $$;

-- Called by the Edge Function with the service key once the file is stored.
create or replace function public.complete_document(p_id uuid, p_size bigint, p_sha256 text) returns void
language plpgsql security definer set search_path = public as $$
declare d public.documents;
begin
  select * into d from public.documents where id = p_id for update;
  if not found then raise exception 'Document not found'; end if;
  if d.status = 'active' then return; end if;
  if d.status <> 'pending' then raise exception 'This document was removed'; end if;
  -- A PO PDF is described by whatever was stored first. An upload must match what was checked.
  if p_size <> d.size_bytes and d.category <> 'po_pdf' then raise exception 'The stored file size doesn''t match'; end if;
  update public.documents set status = 'active', size_bytes = p_size, sha256 = lower(p_sha256), completed_at = now() where id = p_id;
  d.size_bytes := p_size;
  -- The service role makes this call, so the audit entry names the person who uploaded.
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, project_id, summary, details)
  values (d.uploaded_by, 'attach', d.entity_type, d.entity_id, d.project_id,
    format('Attached %s to %s', d.file_name, (select label from public.document_target(d.entity_type, d.entity_id))),
    jsonb_build_object('document_id', p_id, 'category', d.category, 'size', d.size_bytes, 'sha256', lower(p_sha256),
                       'po_revision_no', d.po_revision_no));
end $$;

-- Hide a document. The file stays in storage. PO PDFs can't be removed.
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

-- Everything the PO PDF prints, for one approved revision (the current one by default).
create or replace function public.po_document_data(p_po uuid, p_revision_no int default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  po public.purchase_orders;
  r public.po_revisions;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into po from public.purchase_orders where id = p_po;
  if not found or not public.can_view_project(po.project_id) then raise exception 'PO not found'; end if;
  select * into r from public.po_revisions where po_id = p_po and revision_no = coalesce(p_revision_no, po.approved_revision_no)
    and status in ('approved', 'superseded');
  if not found then raise exception 'This PO has no approved revision yet'; end if;
  return jsonb_build_object(
    'company', (select value from public.app_settings where key = 'company'),
    'terms', (select value #>> '{}' from public.app_settings where key = 'po_terms'),
    'po', jsonb_build_object('id', po.id, 'po_number', po.po_number, 'status', po.status, 'issued_at', po.issued_at,
      'requested_by', (select coalesce(full_name, email) from public.profiles where id = po.requested_by),
      'project_manager', (select coalesce(full_name, email) from public.profiles where id = po.project_manager_id)),
    'revision', to_jsonb(r) - 'version' - 'approval_round' - 'created_by' - 'submitted_by',
    'approved_by', (select coalesce(jsonb_agg(jsonb_build_object('level', s.level, 'name', coalesce(p.full_name, p.email), 'at', s.decided_at)
                      order by s.level), '[]'::jsonb)
                    from public.po_approval_steps s left join public.profiles p on p.id = s.decided_by
                    where s.revision_id = r.id and s.round = r.approval_round and s.status = 'approved'),
    'vendor', (select jsonb_build_object('name', v.name, 'code', v.vendor_code, 'address', v.billing_address) from public.vendors v where v.id = po.vendor_id),
    'project', (select jsonb_build_object('job_number', p.job_number, 'name', p.name, 'location', p.location) from public.projects p where p.id = po.project_id),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('line_no', l.line_no, 'item_code', l.item_code, 'description', l.description,
                'quantity', l.quantity, 'unit', l.unit, 'unit_price', l.unit_price, 'discount_percent', l.discount_percent,
                'tax_percent', l.tax_percent, 'line_total', l.line_total, 'cost_code', c.code) order by l.line_no), '[]'::jsonb)
              from public.po_lines l left join public.cost_codes c on c.id = l.cost_code_id where l.revision_id = r.id));
end $$;

-- Company details and PO terms, from Settings.
create or replace function public.save_company_settings(p_company jsonb, p_terms text) returns void
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  perform public.require_permission('settings.manage');
  if jsonb_typeof(p_company) <> 'object' then raise exception 'Company details are missing'; end if;
  if length(coalesce(trim(p_company ->> 'name'), '')) < 2 then raise exception 'Enter the company name'; end if;
  v := jsonb_build_object('name', left(trim(p_company ->> 'name'), 200), 'address', left(coalesce(trim(p_company ->> 'address'), ''), 500),
    'phone', left(coalesce(trim(p_company ->> 'phone'), ''), 60), 'email', left(coalesce(trim(p_company ->> 'email'), ''), 200));
  if length(coalesce(p_terms, '')) > 20000 then raise exception 'The terms are too long'; end if;
  update public.app_settings set value = v where key = 'company';
  update public.app_settings set value = to_jsonb(coalesce(trim(p_terms), '')) where key = 'po_terms';
  perform public.log_audit('update', 'app_setting', null, null, 'Changed company details and PO terms',
    jsonb_build_object('company', v, 'terms_length', length(coalesce(trim(p_terms), ''))));
end $$;

-- ---------------------------------------------------------------------------
-- Storage
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('procurement-docs', 'procurement-docs', false, 15 * 1024 * 1024,
        array['application/pdf', 'image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

-- Signed-in users can read a file when they can see its document row. No one but the
-- service role writes: there are no insert, update or delete policies for this bucket.
create policy procurement_docs_read on storage.objects for select to authenticated
  using (bucket_id = 'procurement-docs'
         and exists (select 1 from public.documents d where d.storage_path = storage.objects.name and d.status = 'active'));

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
-- A document is visible to whoever can see the record it is attached to. The subqueries run
-- under that record's own policy. W-9s also need vendor.manage, like vendor tax details.
alter table public.documents enable row level security;
create policy documents_read on public.documents for select to authenticated
  using (status = 'active' and case entity_type
    when 'purchase_order' then exists (select 1 from public.purchase_orders x where x.id = entity_id)
    when 'goods_receipt' then exists (select 1 from public.goods_receipts x where x.id = entity_id)
    when 'vendor_invoice' then exists (select 1 from public.vendor_invoices x where x.id = entity_id)
    when 'payment' then exists (select 1 from public.payments x where x.id = entity_id)
    when 'vendor' then public.is_active_user() and (category <> 'w9' or public.has_permission('vendor.manage'))
    else false end);

revoke all on public.documents from anon, authenticated;
grant select on public.documents to authenticated;

revoke all on function public.documents_guard(), public.document_rule(text, public.document_category),
  public.document_target(text, uuid), public.safe_file_name(text, text), public.rev_code(int),
  public.begin_document(text, uuid, public.document_category, text, text, bigint, text, date),
  public.begin_po_pdf(uuid, int, uuid, bigint), public.complete_document(uuid, bigint, text),
  public.remove_document(uuid, text), public.po_document_data(uuid, int), public.save_company_settings(jsonb, text)
  from public, anon, authenticated;
grant execute on function public.begin_document(text, uuid, public.document_category, text, text, bigint, text, date),
  public.remove_document(uuid, text), public.po_document_data(uuid, int), public.save_company_settings(jsonb, text)
  to authenticated;
grant execute on function public.begin_po_pdf(uuid, int, uuid, bigint), public.complete_document(uuid, bigint, text),
  public.rev_code(int) to service_role;
