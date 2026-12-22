-- MCA Procurement: work orders, part 2.
-- A work order is a job-specific agreement with a subcontractor, numbered WO-<job>-<seq>
-- (WO-26-204-0001). A subcontractor is a vendor marked as one.
--
-- Work orders need no approval. Once sent they count against the job's budget, like an approved PO.
-- Before a work order can be sent, the subcontractor must have a W-9, an insurance certificate
-- and a license on file, and none of them expired. If anything is missing or expired, nothing is
-- sent, and the President, the Vice President and the job's project manager are emailed.
--
-- Sending makes a one-time signing link and emails it to the subcontractor's signer. The link
-- opens a signing page in the app that needs no account. The token is kept only as a SHA-256
-- hash. The page talks to the work-order-sign Edge Function, which uses the service key to call
-- the signing functions here. What was sent is frozen as a snapshot, with its hash, and that is
-- what the signer sees and signs. Signing stores the typed name, the drawn signature, the time,
-- IP address and browser, and the Edge Function stores a signed PDF with an audit page.

-- ---------------------------------------------------------------------------
-- Permissions and settings
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('wo.create', 'Create and edit work orders'),
  ('wo.send', 'Send work orders for signature, recall, void and complete them')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_key) values
  ('administrator', 'wo.create'), ('administrator', 'wo.send'),
  ('procurement_manager', 'wo.create'), ('procurement_manager', 'wo.send'),
  ('project_manager', 'wo.create'), ('project_manager', 'wo.send'),
  ('project_coordinator', 'wo.create')
on conflict do nothing;

insert into public.app_settings (key, value, description) values
  ('work_order_terms', to_jsonb(''::text), 'Terms and conditions printed on work orders'),
  ('work_order_link_days', '30'::jsonb, 'How many days a work order signing link stays open')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Subcontractors: vendors marked as such, with a trade.
-- ---------------------------------------------------------------------------
alter table public.vendors
  add column is_subcontractor boolean not null default false,
  add column trade text check (trade is null or length(trade) <= 80);

create or replace view public.vendor_summary with (security_invoker = true) as
select v.id, v.vendor_code, v.name, v.category, v.contact_name, v.phone, v.email, v.payment_terms, v.is_active,
       count(s.id) filter (where s.status <> 'voided') as po_count,
       coalesce(sum(s.committed_amount), 0) as committed_amount,
       coalesce(sum(s.pending_amount), 0) as pending_amount,
       count(distinct s.project_id) as project_count,
       coalesce(sum(s.received_amount), 0) as received_amount,
       coalesce(sum(s.invoiced_amount), 0) as invoiced_amount,
       coalesce(sum(s.paid_amount), 0) as paid_amount,
       v.is_subcontractor, v.trade
from public.vendors v
left join public.po_summary s on s.vendor_id = v.id
group by v.id;

create or replace function public.set_vendor_subcontractor(p_vendor uuid, p_is_sub boolean, p_trade text) returns void
language plpgsql security definer set search_path = public as $$
declare v public.vendors;
begin
  perform public.require_permission('vendor.manage');
  if p_is_sub is null then raise exception 'Choose yes or no'; end if;
  if p_trade is not null and length(trim(p_trade)) > 80 then raise exception 'The trade is too long'; end if;
  update public.vendors set is_subcontractor = p_is_sub, trade = nullif(trim(p_trade), ''), updated_at = now()
  where id = p_vendor returning * into v;
  if not found then raise exception 'Vendor not found'; end if;
  perform public.log_audit('update', 'vendor', v.id, null,
    case when p_is_sub then format('Marked %s as a subcontractor', v.name) else format('%s is no longer a subcontractor', v.name) end,
    jsonb_build_object('is_subcontractor', p_is_sub, 'trade', v.trade));
end $$;

-- ---------------------------------------------------------------------------
-- Compliance: W-9, insurance and license, from the vendor's documents.
-- For each kind, the best active document counts: one with an expiry date, the latest one.
-- A W-9 needs no expiry date. Insurance and a license do: without one they don't count.
-- ---------------------------------------------------------------------------
create or replace function public.vendor_compliance_items(p_vendor uuid)
returns table (kind text, label text, status text, expires_on date, file_name text)
language sql stable security definer set search_path = public as $$
  with k(kind, label, needs_expiry, ord) as (
    values ('w9', 'W-9', false, 1), ('insurance', 'Insurance certificate', true, 2), ('license', 'License', true, 3)),
  best as (
    select distinct on (d.category) d.category::text as kind, d.expires_on, d.file_name
    from public.documents d
    where d.entity_type = 'vendor' and d.entity_id = p_vendor and d.status = 'active' and d.category in ('w9', 'insurance', 'license')
    order by d.category, (d.expires_on is not null) desc, d.expires_on desc nulls last, d.created_at desc
  )
  select k.kind, k.label,
         case when b.kind is null then 'missing'
              when k.needs_expiry and b.expires_on is null then 'no_expiry'
              when b.expires_on < public.company_today() then 'expired'
              else 'current' end,
         b.expires_on, b.file_name
  from k left join best b on b.kind = k.kind
  order by k.ord
$$;

-- For the app: the three items and whether work orders can go out.
create or replace function public.vendor_compliance(p_vendor uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_active_user() then raise exception 'Not signed in' using errcode = '28000'; end if;
  if not exists (select 1 from public.vendors where id = p_vendor) then raise exception 'Vendor not found'; end if;
  return jsonb_build_object(
    'ok', not exists (select 1 from public.vendor_compliance_items(p_vendor) i where i.status <> 'current'),
    'items', (select jsonb_agg(jsonb_build_object('kind', i.kind, 'label', i.label, 'status', i.status, 'expires_on', i.expires_on))
              from public.vendor_compliance_items(p_vendor) i));
end $$;

-- One line per problem, for messages: "W-9 is missing", "License expired Dec 1, 2026".
create or replace function public.compliance_problem_text(p_label text, p_status text, p_expires date) returns text
language sql immutable set search_path = public as $$
  select case p_status
    when 'missing' then p_label || ' is missing'
    when 'no_expiry' then p_label || ' has no expiry date on file'
    when 'expired' then p_label || ' expired ' || to_char(p_expires, 'FMMon FMDD, YYYY')
    else p_label || ' is current' end
$$;

-- ---------------------------------------------------------------------------
-- Work orders
-- ---------------------------------------------------------------------------
create type public.work_order_status as enum ('draft', 'sent', 'signed', 'declined', 'completed', 'voided');

create table public.work_order_counters (
  project_id uuid primary key references public.projects(id),
  last_seq int not null check (last_seq > 0)
);

create table public.work_orders (
  id uuid primary key default gen_random_uuid(),
  wo_number text not null unique,
  project_id uuid not null references public.projects(id),
  seq int not null,
  vendor_id uuid not null references public.vendors(id),
  client_key uuid unique,
  status public.work_order_status not null default 'draft',
  title text not null check (length(trim(title)) between 2 and 300),
  scope_of_work text check (scope_of_work is null or length(scope_of_work) <= 20000),
  start_date date,
  completion_date date check (completion_date is null or start_date is null or completion_date >= start_date),
  payment_terms text check (payment_terms is null or length(payment_terms) <= 40),
  retainage_percent numeric(5,2) not null default 0 check (retainage_percent between 0 and 100),
  site_contact text check (site_contact is null or length(site_contact) <= 200),
  notes text check (notes is null or length(notes) <= 2000),
  signer_name text check (signer_name is null or length(signer_name) <= 120),
  signer_email text check (signer_email is null or (length(signer_email) <= 200 and signer_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  total numeric(14,2) not null default 0 check (total >= 0),
  version int not null default 1,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  sent_by uuid references public.profiles(id),
  signed_at timestamptz,
  completed_at timestamptz,
  completed_by uuid references public.profiles(id),
  voided_at timestamptz,
  voided_by uuid references public.profiles(id),
  void_reason text check (void_reason is null or length(void_reason) <= 2000),
  unique (project_id, seq)
);
create index work_orders_project on public.work_orders (project_id);
create index work_orders_vendor on public.work_orders (vendor_id);

create table public.work_order_lines (
  id uuid primary key default gen_random_uuid(),
  wo_id uuid not null references public.work_orders(id) on delete cascade,
  line_no int not null check (line_no > 0),
  description text not null check (length(trim(description)) between 1 and 500),
  quantity numeric(14,4) not null check (quantity > 0),
  unit text not null default 'LS' check (length(unit) between 1 and 12),
  unit_price numeric(14,4) not null check (unit_price >= 0),
  line_total numeric(14,2) not null check (line_total = round(quantity * unit_price, 2)),
  cost_code_id uuid not null references public.cost_codes(id),
  unique (wo_id, line_no)
);

-- One row per time a work order is sent. The token itself is never stored.
create table public.work_order_signatures (
  id uuid primary key default gen_random_uuid(),
  wo_id uuid not null references public.work_orders(id),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'signed', 'declined', 'cancelled')),
  signer_name text not null check (length(signer_name) between 2 and 120),
  signer_email text not null check (length(signer_email) <= 200 and signer_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  snapshot jsonb not null,
  snapshot_sha256 text not null check (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  sent_by uuid not null references public.profiles(id),
  sent_at timestamptz not null default now(),
  expires_at timestamptz not null,
  viewed_at timestamptz,
  view_count int not null default 0,
  signed_at timestamptz,
  signed_name text check (signed_name is null or length(signed_name) between 2 and 120),
  signature_png text check (signature_png is null or (length(signature_png) <= 400000 and signature_png like 'data:image/png;base64,%')),
  signer_ip text check (signer_ip is null or length(signer_ip) <= 100),
  signer_user_agent text check (signer_user_agent is null or length(signer_user_agent) <= 500),
  declined_at timestamptz,
  decline_reason text check (decline_reason is null or length(decline_reason) <= 2000),
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles(id),
  cancel_reason text check (cancel_reason is null or length(cancel_reason) <= 2000),
  document_id uuid references public.documents(id),
  check ((status = 'signed') = (signed_at is not null and signed_name is not null and signature_png is not null))
);
create unique index work_order_signatures_one_open on public.work_order_signatures (wo_id) where status = 'pending';

-- Emails to people outside the company (subcontractors). Sent by the send-emails Edge Function
-- with the notification emails. The link is removed once the email is sent or dropped.
create table public.outbound_emails (
  id uuid primary key default gen_random_uuid(),
  to_email text not null check (length(to_email) <= 200 and to_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  to_name text check (to_name is null or length(to_name) <= 120),
  subject text not null check (length(subject) <= 300),
  body text check (body is null or length(body) <= 4000),
  link_path text check (link_path is null or length(link_path) <= 300),
  link_label text check (link_label is null or length(link_label) <= 60),
  wo_id uuid references public.work_orders(id),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped', 'cancelled')),
  attempts int not null default 0,
  claimed_at timestamptz,
  sent_at timestamptz,
  error text check (error is null or length(error) <= 500),
  created_at timestamptz not null default now()
);
create index outbound_emails_queue on public.outbound_emails (created_at) where status in ('pending', 'sending');

-- ---------------------------------------------------------------------------
-- Documents: files on work orders, and the signed PDF.
-- ---------------------------------------------------------------------------
alter table public.documents drop constraint documents_entity_type_check;
alter table public.documents add constraint documents_entity_type_check
  check (entity_type in ('purchase_order', 'goods_receipt', 'vendor_invoice', 'payment', 'vendor', 'work_order'));

create or replace function public.document_rule(p_entity text, p_category public.document_category) returns text
language sql immutable set search_path = public as $$
  select case
    when p_entity = 'purchase_order' and p_category in ('quote', 'photo', 'other') then 'po.create'
    when p_entity = 'goods_receipt' and p_category in ('delivery_slip', 'photo', 'other') then 'grn.create'
    when p_entity = 'vendor_invoice' and p_category in ('invoice_scan', 'other') then 'invoice.record'
    when p_entity = 'payment' and p_category in ('payment_proof', 'other') then 'payment.record'
    when p_entity = 'vendor' and p_category in ('w9', 'insurance', 'license', 'other') then 'vendor.manage'
    when p_entity = 'work_order' and p_category in ('quote', 'photo', 'other') then 'wo.create'
  end
$$;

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
  elsif p_entity = 'work_order' then
    select w.project_id, null, w.vendor_id, w.wo_number into project_id, po_id, vendor_id, label
    from public.work_orders w where w.id = p_id;
  end if;
end $$;

-- As before; a signed work order PDF, like a PO PDF, is described by whatever was stored first.
create or replace function public.complete_document(p_id uuid, p_size bigint, p_sha256 text) returns void
language plpgsql security definer set search_path = public as $$
declare d public.documents;
begin
  select * into d from public.documents where id = p_id for update;
  if not found then raise exception 'Document not found'; end if;
  if d.status = 'active' then return; end if;
  if d.status <> 'pending' then raise exception 'This document was removed'; end if;
  if p_size <> d.size_bytes and d.category not in ('po_pdf', 'work_order_pdf') then raise exception 'The stored file size doesn''t match'; end if;
  update public.documents set status = 'active', size_bytes = p_size, sha256 = lower(p_sha256), completed_at = now() where id = p_id;
  d.size_bytes := p_size;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, project_id, summary, details)
  values (d.uploaded_by, 'attach', d.entity_type, d.entity_id, d.project_id,
    format('Attached %s to %s', d.file_name, (select label from public.document_target(d.entity_type, d.entity_id))),
    jsonb_build_object('document_id', p_id, 'category', d.category, 'size', d.size_bytes, 'sha256', lower(p_sha256),
                       'po_revision_no', d.po_revision_no));
end $$;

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

alter policy documents_read on public.documents
  using (status = 'active' and case entity_type
    when 'purchase_order' then exists (select 1 from public.purchase_orders x where x.id = entity_id)
    when 'goods_receipt' then exists (select 1 from public.goods_receipts x where x.id = entity_id)
    when 'vendor_invoice' then exists (select 1 from public.vendor_invoices x where x.id = entity_id)
    when 'payment' then exists (select 1 from public.payments x where x.id = entity_id)
    when 'vendor' then public.is_active_user() and (category <> 'w9' or public.has_permission('vendor.manage'))
    when 'work_order' then exists (select 1 from public.work_orders x where x.id = entity_id)
    else false end);

-- ---------------------------------------------------------------------------
-- Notifications: new kinds, and the email queue covers outbound emails too.
-- ---------------------------------------------------------------------------
create or replace function public.notification_category(p_type text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_type in ('po_approval_assigned', 'budget_adjustment', 'approval_reminder') then 'approvals'
    when p_type in ('po_approve', 'po_reject', 'po_revision', 'po_issued', 'po_receipt', 'po_return', 'delivery_overdue',
                    'wo_signed', 'wo_declined') then 'my_pos'
    when p_type in ('budget_alert', 'budget_locked', 'budget_adjustment_decided') then 'budgets'
    when p_type in ('invoice_hold', 'invoice_decided', 'payables_due') then 'invoices'
    when p_type = 'reconciliation' then 'reconciliation'
    when p_type in ('vendor_expiry', 'wo_compliance') then 'vendors'
    else 'other' end
$$;

create or replace function public.kick_notification_emails() returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_url text; v_secret text;
begin
  if not exists (select 1 from public.notifications where email_status in ('pending', 'sending'))
     and not exists (select 1 from public.outbound_emails where status in ('pending', 'sending')) then return null; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'send_emails_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'send_emails_secret';
  if v_url is null or v_secret is null then return null; end if;
  return net.http_post(url := v_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    timeout_milliseconds := 60000);
end $$;

-- Ask for the emails to go out now rather than at the next 5-minute run. The request is queued
-- and made after this transaction commits. Where that can't be done, the next run sends them.
create or replace function public.send_emails_soon() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.kick_notification_emails();
exception when others then null;
end $$;

create or replace function public.claim_outbound_emails(p_limit int default null)
returns table (id uuid, to_email text, to_name text, subject text, body text, link text, link_label text, company text, app_url text)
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
    returning o.id, o.to_email, o.to_name, o.subject, o.body, o.link_path, o.link_label
  )
  select c.id, c.to_email, c.to_name, c.subject, c.body, case when c.link_path is null then null else v_url || c.link_path end,
         c.link_label, v_company, v_url
  from claimed c;
end $$;

create or replace function public.finish_outbound_emails(p_sent uuid[], p_failed jsonb default '[]'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.outbound_emails set status = 'sent', sent_at = now(), error = null, link_path = null
  where id = any(coalesce(p_sent, '{}')) and status = 'sending';
  update public.outbound_emails o
  set status = case when o.attempts >= 3 then 'failed' else 'pending' end,
      link_path = case when o.attempts >= 3 then null else o.link_path end,
      error = left(f.value ->> 'error', 500)
  from jsonb_array_elements(coalesce(p_failed, '[]'::jsonb)) f
  where o.id = (f.value ->> 'id')::uuid and o.status = 'sending';
end $$;

-- President, Vice President and the job's project manager, for compliance warnings.
create or replace function public.work_order_alert_people(p_project uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select ur.user_id from public.user_roles ur join public.profiles p on p.id = ur.user_id and p.is_active
  where ur.role_id in ('president', 'vice_president')
  union
  select pr.project_manager_id from public.projects pr join public.profiles p on p.id = pr.project_manager_id and p.is_active
  where pr.id = p_project
$$;

-- ---------------------------------------------------------------------------
-- Budget: work orders that are sent, signed or completed count as committed.
-- Same as before (20261225000100_invoices.sql) plus the work order lines.
-- ---------------------------------------------------------------------------
create or replace function public.project_budget_position(p_project uuid)
returns table (cost_code_id uuid, original_amount numeric, adjustment_amount numeric, budget_amount numeric,
               committed_amount numeric, pending_amount numeric, received_amount numeric, invoiced_amount numeric)
language sql stable security definer set search_path = public as $$
  with pos as (
    select po.id, po.status in ('approved', 'issued', 'partially_received', 'received', 'closed') as committed,
           (select id from public.po_revisions where po_id = po.id and status = 'approved') as appr_rev,
           (select id from public.po_revisions where po_id = po.id and status = 'under_review') as review_rev
    from public.purchase_orders po where po.project_id = p_project
  ),
  committed as (
    select cc as cost_code_id, sum(amt) amt from (
      select a.cost_code_id cc, a.amount amt
      from pos cross join lateral public.revision_cost_allocation(pos.appr_rev) a
      where pos.committed
      union all
      select l.cost_code_id, l.line_total
      from public.work_orders w join public.work_order_lines l on l.wo_id = w.id
      where w.project_id = p_project and w.status in ('sent', 'signed', 'completed')) x
    group by cc
  ),
  pending as (
    select cc as cost_code_id, sum(amt) amt from (
      select a.cost_code_id cc, a.amount amt
      from pos cross join lateral public.revision_cost_allocation(pos.review_rev) a where pos.review_rev is not null
      union all
      select a.cost_code_id, -a.amount
      from pos cross join lateral public.revision_cost_allocation(pos.appr_rev) a
      where pos.review_rev is not null and pos.committed) x
    group by cc
  ),
  received as (
    select l.cost_code_id, sum(case when g.kind = 'receipt' then gl.amount else -gl.amount end) amt
    from public.goods_receipts g
    join public.purchase_orders po on po.id = g.po_id and po.project_id = p_project
    join public.goods_receipt_lines gl on gl.receipt_id = g.id
    join public.po_lines l on l.id = gl.po_line_id
    where g.status = 'posted' group by l.cost_code_id
  ),
  invoiced as (
    select cc as cost_code_id, sum(amt) amt from (
      select il.cost_code_id cc, case when i.kind = 'invoice' then il.line_total else -il.line_total end amt
      from public.vendor_invoices i join public.vendor_invoice_lines il on il.invoice_id = i.id
      where i.project_id = p_project and public.invoice_counts(i.status)
      union all
      select i.freight_cost_code_id, case when i.kind = 'invoice' then i.freight else -i.freight end
      from public.vendor_invoices i where i.project_id = p_project and public.invoice_counts(i.status) and i.freight <> 0
      union all
      select i.additional_cost_code_id, case when i.kind = 'invoice' then i.additional_charges else -i.additional_charges end
      from public.vendor_invoices i where i.project_id = p_project and public.invoice_counts(i.status) and i.additional_charges <> 0) x
    group by cc
  ),
  orig as (select cost_code_id, amount amt from public.budget_lines where project_id = p_project),
  adj as (
    select al.cost_code_id, sum(al.amount) amt
    from public.budget_adjustments a join public.budget_adjustment_lines al on al.adjustment_id = a.id
    where a.project_id = p_project and a.status = 'approved' group by al.cost_code_id
  ),
  codes as (
    select cost_code_id from orig union select cost_code_id from adj union select cost_code_id from committed
    union select cost_code_id from pending union select cost_code_id from received union select cost_code_id from invoiced
  )
  select c.cost_code_id,
         coalesce(o.amt, 0), coalesce(a.amt, 0), coalesce(o.amt, 0) + coalesce(a.amt, 0),
         coalesce(cm.amt, 0), coalesce(pe.amt, 0), coalesce(rc.amt, 0), coalesce(iv.amt, 0)
  from codes c
  left join orig o on o.cost_code_id is not distinct from c.cost_code_id
  left join adj a on a.cost_code_id is not distinct from c.cost_code_id
  left join committed cm on cm.cost_code_id is not distinct from c.cost_code_id
  left join pending pe on pe.cost_code_id is not distinct from c.cost_code_id
  left join received rc on rc.cost_code_id is not distinct from c.cost_code_id
  left join invoiced iv on iv.cost_code_id is not distinct from c.cost_code_id
  where coalesce(o.amt, 0) <> 0 or coalesce(a.amt, 0) <> 0 or coalesce(cm.amt, 0) <> 0
     or coalesce(pe.amt, 0) <> 0 or coalesce(rc.amt, 0) <> 0 or coalesce(iv.amt, 0) <> 0
     or o.cost_code_id is not null
$$;

-- ---------------------------------------------------------------------------
-- Saving a work order
-- ---------------------------------------------------------------------------
create or replace function public.save_work_order(p_id uuid, p_client_key uuid, p_project uuid, p_vendor uuid,
  p_header jsonb, p_lines jsonb, p_version int default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  wo public.work_orders;
  pr public.projects;
  v public.vendors;
  h jsonb := coalesce(p_header, '{}'::jsonb);
  l jsonb;
  n int := 0;
  v_seq int;
  v_qty numeric; v_price numeric; v_code uuid; v_unit text;
  v_start date; v_end date; v_ret numeric;
  v_signer_email text;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  if p_id is null then
    if p_client_key is not null then
      select * into wo from public.work_orders where client_key = p_client_key;
      if found then
        if wo.created_by <> auth.uid() then raise exception 'Work order not found'; end if;
        return jsonb_build_object('id', wo.id, 'wo_number', wo.wo_number, 'version', wo.version, 'created', false);
      end if;
    end if;
    select * into pr from public.projects where id = p_project;
    if not found or not public.can_view_project(p_project) then raise exception 'Project not found'; end if;
    perform public.require_permission('wo.create', p_project);
    if pr.status not in ('planning', 'active') then raise exception 'Work orders can only be added to planning or active projects'; end if;
  else
    select * into wo from public.work_orders where id = p_id for update;
    if not found or not public.can_view_project(wo.project_id) then raise exception 'Work order not found'; end if;
    perform public.require_permission('wo.create', wo.project_id);
    if wo.status not in ('draft', 'declined') then raise exception 'Only a draft or declined work order can be changed. Recall it first if it was sent.'; end if;
    if p_version is not null and p_version <> wo.version then
      raise exception 'Someone else changed this work order. Reload it and try again.';
    end if;
    select * into pr from public.projects where id = wo.project_id;
  end if;

  select * into v from public.vendors where id = p_vendor;
  if not found then raise exception 'Choose a subcontractor'; end if;
  if not v.is_subcontractor then raise exception '% isn''t marked as a subcontractor. Mark it on its vendor page first.', v.name; end if;
  if not v.is_active and (wo.id is null or wo.vendor_id <> v.id) then raise exception '% is inactive', v.name; end if;

  if length(coalesce(trim(h ->> 'title'), '')) < 2 then raise exception 'Add a short title for the work'; end if;
  if length(coalesce(h ->> 'title', '')) > 300 then raise exception 'The title is too long'; end if;
  if length(coalesce(h ->> 'scope_of_work', '')) > 20000 then raise exception 'The scope of work is too long'; end if;
  if length(coalesce(h ->> 'payment_terms', '')) > 40 then raise exception 'The payment terms are too long'; end if;
  if length(coalesce(h ->> 'site_contact', '')) > 200 then raise exception 'The site contact is too long'; end if;
  if length(coalesce(h ->> 'notes', '')) > 2000 then raise exception 'The notes are too long'; end if;
  if length(coalesce(h ->> 'signer_name', '')) > 120 then raise exception 'The signer name is too long'; end if;
  begin
    v_start := nullif(trim(h ->> 'start_date'), '')::date;
    v_end := nullif(trim(h ->> 'completion_date'), '')::date;
  exception when others then raise exception 'Dates must be real dates';
  end;
  if v_start is not null and v_end is not null and v_end < v_start then raise exception 'Completion can''t be before the start'; end if;
  begin
    v_ret := coalesce(nullif(trim(h ->> 'retainage_percent'), '')::numeric, 0);
  exception when others then raise exception 'Retainage must be a percent';
  end;
  if v_ret < 0 or v_ret > 100 or v_ret <> round(v_ret, 2) then raise exception 'Retainage must be 0 to 100, up to 2 decimals'; end if;
  v_signer_email := nullif(lower(trim(h ->> 'signer_email')), '');
  if v_signer_email is not null and (length(v_signer_email) > 200 or v_signer_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'The signer email doesn''t look right';
  end if;

  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one line'; end if;
  if jsonb_array_length(p_lines) > 200 then raise exception 'A work order can have up to 200 lines'; end if;

  if wo.id is null then
    insert into public.work_order_counters (project_id, last_seq) values (pr.id, 1)
    on conflict (project_id) do update set last_seq = public.work_order_counters.last_seq + 1
    returning last_seq into v_seq;
    insert into public.work_orders (wo_number, project_id, seq, vendor_id, client_key, title, created_by)
    values ('WO-' || pr.job_number || '-' || lpad(v_seq::text, 4, '0'), pr.id, v_seq, v.id, p_client_key, trim(h ->> 'title'), auth.uid())
    returning * into wo;
  end if;

  delete from public.work_order_lines where wo_id = wo.id;
  for l in select value from jsonb_array_elements(p_lines) loop
    n := n + 1;
    if length(coalesce(trim(l ->> 'description'), '')) = 0 then raise exception 'Line % needs a description', n; end if;
    if length(l ->> 'description') > 500 then raise exception 'Line % description is too long', n; end if;
    begin
      v_qty := replace(coalesce(l ->> 'quantity', ''), ',', '')::numeric;
      v_price := replace(coalesce(l ->> 'unit_price', ''), ',', '')::numeric;
    exception when others then raise exception 'Line %: quantity and unit price must be numbers', n;
    end;
    if v_qty is null or v_qty <= 0 or v_qty <> round(v_qty, 4) then raise exception 'Line %: quantity must be more than 0, up to 4 decimals', n; end if;
    if v_price is null or v_price < 0 or v_price <> round(v_price, 4) then raise exception 'Line %: unit price must be 0 or more, up to 4 decimals', n; end if;
    if v_qty * v_price >= 1e12 then raise exception 'Line % is too large', n; end if;
    begin v_code := (l ->> 'cost_code_id')::uuid; exception when others then v_code := null; end;
    if v_code is null or not exists (select 1 from public.cost_codes where id = v_code and is_active) then
      raise exception 'Line % needs an active cost code', n;
    end if;
    v_unit := coalesce(nullif(upper(trim(l ->> 'unit')), ''), 'LS');
    if length(v_unit) > 12 then raise exception 'Line %: the unit can be up to 12 characters', n; end if;
    insert into public.work_order_lines (wo_id, line_no, description, quantity, unit, unit_price, line_total, cost_code_id)
    values (wo.id, n, trim(l ->> 'description'), v_qty, v_unit, v_price, round(v_qty * v_price, 2), v_code);
  end loop;

  update public.work_orders set
    vendor_id = v.id, status = 'draft', title = trim(h ->> 'title'),
    scope_of_work = nullif(trim(h ->> 'scope_of_work'), ''), start_date = v_start, completion_date = v_end,
    payment_terms = coalesce(nullif(trim(h ->> 'payment_terms'), ''), v.payment_terms), retainage_percent = v_ret,
    site_contact = nullif(trim(h ->> 'site_contact'), ''), notes = nullif(trim(h ->> 'notes'), ''),
    signer_name = coalesce(nullif(trim(h ->> 'signer_name'), ''), v.contact_name), signer_email = coalesce(v_signer_email, v.email),
    total = (select coalesce(sum(line_total), 0) from public.work_order_lines where wo_id = wo.id),
    version = case when p_id is null then wo.version else wo.version + 1 end, updated_at = now()
  where id = wo.id returning * into wo;

  perform public.log_audit(case when p_id is null then 'create' else 'update' end, 'work_order', wo.id, wo.project_id,
    format('%s %s for %s, $%s', case when p_id is null then 'Created' else 'Saved' end, wo.wo_number, v.name,
           to_char(wo.total, 'FM999,999,999,990.00')),
    jsonb_build_object('total', wo.total, 'lines', n));
  return jsonb_build_object('id', wo.id, 'wo_number', wo.wo_number, 'version', wo.version, 'created', p_id is null);
end $$;

-- Everything the work order shows the subcontractor, frozen when it is sent.
create or replace function public.work_order_document(p_wo uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'company', (select value from public.app_settings where key = 'company'),
    'terms', (select value #>> '{}' from public.app_settings where key = 'work_order_terms'),
    'work_order', jsonb_build_object('wo_number', w.wo_number, 'title', w.title, 'scope_of_work', w.scope_of_work,
      'start_date', w.start_date, 'completion_date', w.completion_date, 'payment_terms', w.payment_terms,
      'retainage_percent', w.retainage_percent, 'site_contact', w.site_contact, 'total', w.total, 'version', w.version,
      'issued_by', (select coalesce(full_name, email) from public.profiles where id = auth.uid()),
      'project_manager', (select coalesce(full_name, email) from public.profiles where id = p.project_manager_id)),
    'project', jsonb_build_object('job_number', p.job_number, 'name', p.name, 'location', p.location, 'client_name', p.client_name),
    'subcontractor', jsonb_build_object('name', v.name, 'code', v.vendor_code, 'trade', v.trade, 'address', v.billing_address,
      'contact_name', v.contact_name, 'phone', v.phone, 'email', v.email),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('line_no', l.line_no, 'description', l.description,
                'quantity', l.quantity, 'unit', l.unit, 'unit_price', l.unit_price, 'line_total', l.line_total,
                'cost_code', c.code) order by l.line_no), '[]'::jsonb)
              from public.work_order_lines l left join public.cost_codes c on c.id = l.cost_code_id where l.wo_id = w.id))
  from public.work_orders w join public.projects p on p.id = w.project_id join public.vendors v on v.id = w.vendor_id
  where w.id = p_wo
$$;

-- ---------------------------------------------------------------------------
-- Sending for signature, with the compliance check
-- ---------------------------------------------------------------------------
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
  v_snapshot := public.work_order_document(wo.id) || jsonb_build_object('signer', jsonb_build_object('name', v_name, 'email', v_email));
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_exp := now() + make_interval(days => least(greatest(public.setting_int('work_order_link_days', 30), 1), 90));
  insert into public.work_order_signatures (wo_id, token_hash, signer_name, signer_email, snapshot, snapshot_sha256, sent_by, expires_at)
  values (wo.id, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_name, v_email, v_snapshot,
          encode(sha256(convert_to(v_snapshot::text, 'UTF8')), 'hex'), auth.uid(), v_exp);
  update public.work_orders set status = 'sent', sent_at = now(), sent_by = auth.uid(), updated_at = now(), version = version + 1
  where id = wo.id returning * into wo;
  insert into public.outbound_emails (to_email, to_name, subject, body, link_path, link_label, wo_id)
  values (v_email, v_name, format('Work order %s from %s to review and sign', wo.wo_number, v_company),
    format(E'%s sent you work order %s for %s.\nJob: %s %s%s\nTotal: $%s\n\nPlease review it and sign it online by %s. You can also decline it there and say why.\nThe link is just for you. Please don''t forward it.',
      v_company, wo.wo_number, wo.title, pr.job_number, pr.name, coalesce(', ' || pr.location, ''),
      to_char(wo.total, 'FM999,999,999,990.00'), to_char(v_exp at time zone public.company_tz(), 'FMMon FMDD, YYYY')),
    '/sign#' || v_token, 'Review and sign', wo.id);
  perform public.log_audit('send', 'work_order', wo.id, wo.project_id,
    format('Sent %s to %s <%s> for signature', wo.wo_number, v_name, v_email), jsonb_build_object('expires_at', v_exp, 'total', wo.total));
  perform public.check_budget_alerts(wo.project_id);
  perform public.send_emails_soon();
  return jsonb_build_object('sent', true, 'expires_at', v_exp, 'signer_email', v_email);
end $$;

create or replace function public.company_tz() returns text
language sql stable set search_path = public as $$
  select coalesce((select value #>> '{}' from public.app_settings where key = 'timezone'), 'UTC') $$;

-- Take a sent work order back to draft. The link stops working.
create or replace function public.recall_work_order(p_wo uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare wo public.work_orders;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into wo from public.work_orders where id = p_wo for update;
  if not found or not public.can_view_project(wo.project_id) then raise exception 'Work order not found'; end if;
  perform public.require_permission('wo.send', wo.project_id);
  if wo.status <> 'sent' then raise exception 'Only a work order waiting for signature can be recalled'; end if;
  if length(coalesce(trim(p_reason), '')) < 2 then raise exception 'Give a reason for recalling it'; end if;
  update public.work_order_signatures set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(),
    cancel_reason = left(trim(p_reason), 2000) where wo_id = wo.id and status = 'pending';
  update public.outbound_emails set status = 'cancelled', link_path = null where wo_id = wo.id and status in ('pending', 'sending');
  update public.work_orders set status = 'draft', updated_at = now(), version = version + 1 where id = wo.id;
  perform public.log_audit('recall', 'work_order', wo.id, wo.project_id, format('Recalled %s', wo.wo_number),
    jsonb_build_object('reason', trim(p_reason)));
end $$;

create or replace function public.void_work_order(p_wo uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare wo public.work_orders;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into wo from public.work_orders where id = p_wo for update;
  if not found or not public.can_view_project(wo.project_id) then raise exception 'Work order not found'; end if;
  perform public.require_permission('wo.send', wo.project_id);
  if wo.status in ('completed', 'voided') then raise exception 'A % work order can''t be voided', wo.status; end if;
  if length(coalesce(trim(p_reason), '')) < 2 then raise exception 'Give a reason for voiding it'; end if;
  update public.work_order_signatures set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(),
    cancel_reason = left(trim(p_reason), 2000) where wo_id = wo.id and status = 'pending';
  update public.outbound_emails set status = 'cancelled', link_path = null where wo_id = wo.id and status in ('pending', 'sending');
  update public.work_orders set status = 'voided', voided_at = now(), voided_by = auth.uid(), void_reason = left(trim(p_reason), 2000),
    updated_at = now(), version = version + 1 where id = wo.id;
  perform public.log_audit('void', 'work_order', wo.id, wo.project_id, format('Voided %s', wo.wo_number),
    jsonb_build_object('reason', trim(p_reason), 'was', wo.status));
end $$;

create or replace function public.complete_work_order(p_wo uuid) returns void
language plpgsql security definer set search_path = public as $$
declare wo public.work_orders;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into wo from public.work_orders where id = p_wo for update;
  if not found or not public.can_view_project(wo.project_id) then raise exception 'Work order not found'; end if;
  perform public.require_permission('wo.send', wo.project_id);
  if wo.status <> 'signed' then raise exception 'Only a signed work order can be marked complete'; end if;
  update public.work_orders set status = 'completed', completed_at = now(), completed_by = auth.uid(), updated_at = now(),
    version = version + 1 where id = wo.id;
  perform public.log_audit('complete', 'work_order', wo.id, wo.project_id, format('Marked %s complete', wo.wo_number));
end $$;

create or replace function public.work_order_actions(p_wo uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare wo public.work_orders;
begin
  select * into wo from public.work_orders where id = p_wo;
  if not found or not public.can_view_project(wo.project_id) then return '{}'::jsonb; end if;
  return jsonb_build_object(
    'edit', wo.status in ('draft', 'declined') and public.has_permission('wo.create', wo.project_id),
    'send', wo.status in ('draft', 'declined') and public.has_permission('wo.send', wo.project_id),
    'recall', wo.status = 'sent' and public.has_permission('wo.send', wo.project_id),
    'void', wo.status not in ('completed', 'voided') and public.has_permission('wo.send', wo.project_id),
    'complete', wo.status = 'signed' and public.has_permission('wo.send', wo.project_id));
end $$;

create or replace function public.save_work_order_terms(p_terms text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_permission('settings.manage');
  if length(coalesce(p_terms, '')) > 20000 then raise exception 'The terms are too long'; end if;
  update public.app_settings set value = to_jsonb(coalesce(trim(p_terms), '')) where key = 'work_order_terms';
  perform public.log_audit('update', 'app_setting', null, null, 'Changed work order terms',
    jsonb_build_object('terms_length', length(coalesce(trim(p_terms), ''))));
end $$;

-- ---------------------------------------------------------------------------
-- The signing page. Called by the work-order-sign Edge Function with the service key, with the
-- SHA-256 hash of the token in the link. Never callable by signed-in users or the public.
-- ---------------------------------------------------------------------------
create or replace function public.signing_state(s public.work_order_signatures) returns text
language sql stable set search_path = public as $$
  select case when s.status = 'pending' and s.expires_at < now() then 'expired' else s.status end $$;

create or replace function public.signing_view(p_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.work_order_signatures;
begin
  select * into s from public.work_order_signatures where token_hash = p_hash for update;
  if not found then raise exception 'This link isn''t valid. Ask the person who sent it for a new one.'; end if;
  if public.signing_state(s) = 'pending' then
    if s.viewed_at is null then
      insert into public.audit_logs (actor_id, action, entity_type, entity_id, project_id, summary, details)
      select null, 'view', 'work_order', w.id, w.project_id, format('%s opened %s', s.signer_name, w.wo_number), '{}'::jsonb
      from public.work_orders w where w.id = s.wo_id;
    end if;
    update public.work_order_signatures set viewed_at = coalesce(viewed_at, now()), view_count = view_count + 1 where id = s.id;
  end if;
  return jsonb_build_object('state', public.signing_state(s), 'document', s.snapshot, 'signer_name', s.signer_name,
    'signer_email', s.signer_email, 'sent_at', s.sent_at, 'expires_at', s.expires_at, 'signed_at', s.signed_at,
    'signed_name', s.signed_name, 'declined_at', s.declined_at, 'has_pdf', s.document_id is not null);
end $$;

create or replace function public.signing_sign(p_hash text, p_name text, p_signature text, p_ip text, p_user_agent text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.work_order_signatures;
  wo public.work_orders;
  v_name text := trim(coalesce(p_name, ''));
  u uuid;
begin
  select * into s from public.work_order_signatures where token_hash = p_hash for update;
  if not found then raise exception 'This link isn''t valid. Ask the person who sent it for a new one.'; end if;
  if public.signing_state(s) = 'signed' then raise exception 'This work order is already signed'; end if;
  if public.signing_state(s) = 'expired' then raise exception 'This link has expired. Ask the person who sent it for a new one.'; end if;
  if s.status <> 'pending' then raise exception 'This work order was withdrawn or declined and can''t be signed here'; end if;
  select * into wo from public.work_orders where id = s.wo_id for update;
  if wo.status <> 'sent' then raise exception 'This work order can''t be signed now'; end if;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'Type your full name'; end if;
  if p_signature is null or p_signature not like 'data:image/png;base64,%' or length(p_signature) > 400000 or length(p_signature) < 200 then
    raise exception 'Draw your signature';
  end if;
  update public.work_order_signatures set status = 'signed', signed_at = now(), signed_name = v_name, signature_png = p_signature,
    signer_ip = left(nullif(trim(p_ip), ''), 100), signer_user_agent = left(nullif(trim(p_user_agent), ''), 500),
    viewed_at = coalesce(viewed_at, now())
  where id = s.id returning * into s;
  update public.work_orders set status = 'signed', signed_at = s.signed_at, updated_at = now(), version = version + 1 where id = wo.id;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, project_id, summary, details)
  values (null, 'sign', 'work_order', wo.id, wo.project_id, format('%s signed %s as %s', s.signer_email, wo.wo_number, v_name),
    jsonb_build_object('signature_id', s.id, 'ip', s.signer_ip, 'user_agent', s.signer_user_agent, 'snapshot_sha256', s.snapshot_sha256));
  for u in select x from (select s.sent_by x union select project_manager_id from public.projects where id = wo.project_id) y where x is not null loop
    perform public.notify(u, 'wo_signed', format('%s signed %s', s.snapshot #>> '{subcontractor,name}', wo.wo_number),
      format('%s signed it on %s.', v_name, to_char(s.signed_at at time zone public.company_tz(), 'FMMon FMDD, YYYY at FMHH12:MI AM')),
      '/work-orders/' || wo.id, 'work_order', wo.id, 'wo_signed:' || s.id, true);
  end loop;
  perform public.send_emails_soon();
  return jsonb_build_object('signature_id', s.id, 'document', s.snapshot, 'snapshot_sha256', s.snapshot_sha256,
    'signer_name', s.signer_name, 'signer_email', s.signer_email, 'signed_name', s.signed_name, 'signed_at', s.signed_at,
    'sent_at', s.sent_at, 'viewed_at', s.viewed_at, 'ip', s.signer_ip, 'user_agent', s.signer_user_agent,
    'sent_by', (select coalesce(full_name, email) from public.profiles where id = s.sent_by), 'signature_png', s.signature_png);
end $$;

create or replace function public.signing_decline(p_hash text, p_reason text, p_ip text, p_user_agent text) returns void
language plpgsql security definer set search_path = public as $$
declare
  s public.work_order_signatures;
  wo public.work_orders;
  u uuid;
begin
  select * into s from public.work_order_signatures where token_hash = p_hash for update;
  if not found then raise exception 'This link isn''t valid. Ask the person who sent it for a new one.'; end if;
  if public.signing_state(s) <> 'pending' then raise exception 'This work order can''t be declined now'; end if;
  if length(coalesce(trim(p_reason), '')) < 2 then raise exception 'Say why you are declining'; end if;
  select * into wo from public.work_orders where id = s.wo_id for update;
  update public.work_order_signatures set status = 'declined', declined_at = now(), decline_reason = left(trim(p_reason), 2000),
    signer_ip = left(nullif(trim(p_ip), ''), 100), signer_user_agent = left(nullif(trim(p_user_agent), ''), 500)
  where id = s.id;
  update public.work_orders set status = 'declined', updated_at = now(), version = version + 1 where id = wo.id;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, project_id, summary, details)
  values (null, 'decline', 'work_order', wo.id, wo.project_id, format('%s declined %s', s.signer_email, wo.wo_number),
    jsonb_build_object('reason', trim(p_reason), 'ip', left(p_ip, 100)));
  for u in select x from (select s.sent_by x union select project_manager_id from public.projects where id = wo.project_id) y where x is not null loop
    perform public.notify(u, 'wo_declined', format('%s declined %s', s.snapshot #>> '{subcontractor,name}', wo.wo_number),
      left(trim(p_reason), 500), '/work-orders/' || wo.id, 'work_order', wo.id, 'wo_declined:' || s.id, true);
  end loop;
  perform public.send_emails_soon();
end $$;

-- The signed PDF's document row, made once per signature.
create or replace function public.begin_work_order_pdf(p_signature uuid, p_size bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.work_order_signatures;
  wo public.work_orders;
  d public.documents;
  v_id uuid := gen_random_uuid();
  v_path text;
begin
  select * into s from public.work_order_signatures where id = p_signature for update;
  if not found or s.status <> 'signed' then raise exception 'Only a signed work order gets a signed PDF'; end if;
  if s.document_id is not null then
    select * into d from public.documents where id = s.document_id;
    return jsonb_build_object('id', d.id, 'path', d.storage_path, 'status', d.status, 'existing', true);
  end if;
  select * into wo from public.work_orders where id = s.wo_id;
  v_path := wo.project_id || '/' || v_id || '/' || public.safe_file_name(wo.wo_number || '-signed', 'application/pdf');
  insert into public.documents (id, entity_type, entity_id, project_id, vendor_id, category, title, file_name,
    mime_type, size_bytes, storage_path, uploaded_by)
  values (v_id, 'work_order', wo.id, wo.project_id, wo.vendor_id, 'work_order_pdf', wo.wo_number || ' signed',
    wo.wo_number || '-signed.pdf', 'application/pdf', greatest(p_size, 1), v_path, s.sent_by);
  update public.work_order_signatures set document_id = v_id where id = s.id;
  return jsonb_build_object('id', v_id, 'path', v_path, 'status', 'pending', 'existing', false);
end $$;

-- Where the signed PDF is, for the signer's download link.
create or replace function public.signing_pdf(p_hash text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.work_order_signatures; d public.documents;
begin
  select * into s from public.work_order_signatures where token_hash = p_hash;
  if not found or s.status <> 'signed' then raise exception 'There is no signed copy for this link'; end if;
  select * into d from public.documents where id = s.document_id and status = 'active';
  if not found then return jsonb_build_object('signature_id', s.id, 'ready', false); end if;
  return jsonb_build_object('signature_id', s.id, 'ready', true, 'path', d.storage_path, 'file_name', d.file_name);
end $$;

-- After signing, email the signer a link to their signed copy (the same link they signed with).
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
  insert into public.outbound_emails (to_email, to_name, subject, body, link_path, link_label, wo_id)
  values (s.signer_email, s.signed_name, format('Signed copy of work order %s', wo.wo_number),
    format(E'Thank you. You signed work order %s for %s on %s.\nThe signed copy, with the signing record, is at the link below until %s. Please save a copy for your records.',
      wo.wo_number, wo.title, to_char(s.signed_at at time zone public.company_tz(), 'FMMon FMDD, YYYY'),
      to_char(s.expires_at at time zone public.company_tz(), 'FMMon FMDD, YYYY')),
    '/sign#' || p_token, 'Download the signed copy', wo.id);
  perform public.send_emails_soon();
end $$;

-- The data to draw the signed PDF again, if storing it failed the first time.
create or replace function public.signing_pdf_data(p_signature uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('signature_id', s.id, 'document', s.snapshot, 'snapshot_sha256', s.snapshot_sha256,
    'signer_name', s.signer_name, 'signer_email', s.signer_email, 'signed_name', s.signed_name, 'signed_at', s.signed_at,
    'sent_at', s.sent_at, 'viewed_at', s.viewed_at, 'ip', s.signer_ip, 'user_agent', s.signer_user_agent,
    'sent_by', (select coalesce(full_name, email) from public.profiles where id = s.sent_by), 'signature_png', s.signature_png)
  from public.work_order_signatures s where s.id = p_signature and s.status = 'signed'
$$;

-- ---------------------------------------------------------------------------
-- Daily: subcontractors on open work orders whose documents expired or went missing.
-- One alert per project, subcontractor and problem.
-- ---------------------------------------------------------------------------
create or replace function public.run_work_order_compliance() returns int
language plpgsql security definer set search_path = public as $$
declare
  x record; u uuid; n int := 0;
begin
  for x in
    select w.project_id, w.vendor_id, v.name vendor, pr.job_number, pr.name project,
           string_agg(distinct w.wo_number, ', ') wos,
           array_agg(distinct public.compliance_problem_text(i.label, i.status, i.expires_on)) problems,
           md5(string_agg(distinct i.kind || ':' || i.status || ':' || coalesce(i.expires_on::text, ''), ',')) sig
    from public.work_orders w
    join public.vendors v on v.id = w.vendor_id
    join public.projects pr on pr.id = w.project_id
    cross join lateral public.vendor_compliance_items(w.vendor_id) i
    where w.status in ('sent', 'signed') and i.status <> 'current'
    group by w.project_id, w.vendor_id, v.name, pr.job_number, pr.name
  loop
    for u in select public.work_order_alert_people(x.project_id) loop
      perform public.notify(u, 'wo_compliance', format('%s has no active documentation on job %s', x.vendor, x.job_number),
        format('%s. Open work orders: %s (%s). Get current documents before more work goes ahead.',
          array_to_string(x.problems, '. '), x.wos, x.project),
        '/vendors/' || x.vendor_id, 'vendor', x.vendor_id, format('wo_exp:%s:%s:%s', x.project_id, x.vendor_id, x.sig), true);
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('procurement-work-order-compliance', '5 17 * * *', 'select public.run_work_order_compliance(); select public.send_emails_soon()');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- What the app lists
-- ---------------------------------------------------------------------------
create view public.work_order_summary with (security_invoker = true) as
select w.id, w.wo_number, w.project_id, p.job_number, p.name as project_name, w.vendor_id, v.name as vendor_name, v.trade,
       w.status, w.title, w.total, w.start_date, w.completion_date, w.signer_name, w.signer_email,
       w.created_by, w.created_at, w.sent_at, w.signed_at, w.updated_at
from public.work_orders w
join public.projects p on p.id = w.project_id
join public.vendors v on v.id = w.vendor_id;

-- History for the work order page, like po_history.
create or replace function public.work_order_history(p_wo uuid)
returns table (created_at timestamptz, action text, summary text, actor_name text, details jsonb)
language sql stable security definer set search_path = public as $$
  select a.created_at, a.action, a.summary, coalesce(nullif(pr.full_name, ''), pr.email), a.details
  from public.audit_logs a
  left join public.profiles pr on pr.id = a.actor_id
  where a.entity_type = 'work_order' and a.entity_id = p_wo
    and exists (select 1 from public.work_orders w where w.id = p_wo and public.can_view_project(w.project_id))
  order by a.created_at, a.id
$$;

-- Project totals: committed now includes sent, signed and completed work orders, as the budget does.
create or replace view public.project_summary with (security_invoker = true) as
select p.id, p.job_number, p.name, p.client_name, p.location, p.status, p.contract_value, p.project_manager_id,
       count(s.id) filter (where s.status <> 'voided') as po_count,
       coalesce(sum(s.committed_amount), 0)
         + coalesce((select sum(w.total) from public.work_orders w where w.project_id = p.id and w.status in ('sent', 'signed', 'completed')), 0)
         as committed_amount,
       coalesce(sum(s.pending_amount), 0) as pending_amount,
       count(s.id) filter (where s.status = 'draft') as draft_count,
       count(s.id) filter (where s.status = 'under_review' or s.open_revision_status = 'under_review') as review_count,
       coalesce(sum(s.received_amount), 0) as received_amount,
       coalesce(sum(s.invoiced_amount), 0) as invoiced_amount,
       coalesce(sum(s.paid_amount), 0) as paid_amount,
       (select count(*) from public.work_orders w where w.project_id = p.id and w.status <> 'voided') as wo_count,
       coalesce((select sum(w.total) from public.work_orders w where w.project_id = p.id and w.status in ('sent', 'signed', 'completed')), 0)
         as wo_committed_amount
from public.projects p
left join public.po_summary s on s.project_id = p.id
group by p.id;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
alter table public.work_order_counters enable row level security;
alter table public.work_orders enable row level security;
alter table public.work_order_lines enable row level security;
alter table public.work_order_signatures enable row level security;
alter table public.outbound_emails enable row level security;

create policy work_orders_read on public.work_orders for select to authenticated using (public.can_view_project(project_id));
create policy work_order_lines_read on public.work_order_lines for select to authenticated
  using (exists (select 1 from public.work_orders w where w.id = wo_id and public.can_view_project(w.project_id)));
create policy work_order_signatures_read on public.work_order_signatures for select to authenticated
  using (exists (select 1 from public.work_orders w where w.id = wo_id and public.can_view_project(w.project_id)));

revoke all on public.work_order_counters, public.work_orders, public.work_order_lines, public.work_order_signatures,
  public.outbound_emails, public.work_order_summary from anon, authenticated;
grant select on public.work_orders, public.work_order_lines, public.work_order_summary to authenticated;
-- Never the token hash, the signature image or the snapshot: only the record of what happened.
grant select (id, wo_id, status, signer_name, signer_email, sent_by, sent_at, expires_at, viewed_at, view_count, signed_at,
  signed_name, signer_ip, declined_at, decline_reason, cancelled_at, cancelled_by, cancel_reason, document_id, snapshot_sha256)
  on public.work_order_signatures to authenticated;

revoke all on function public.set_vendor_subcontractor(uuid, boolean, text), public.vendor_compliance_items(uuid),
  public.vendor_compliance(uuid), public.compliance_problem_text(text, text, date), public.send_emails_soon(),
  public.claim_outbound_emails(int), public.finish_outbound_emails(uuid[], jsonb), public.work_order_alert_people(uuid),
  public.save_work_order(uuid, uuid, uuid, uuid, jsonb, jsonb, int), public.work_order_document(uuid),
  public.send_work_order(uuid, text, text), public.company_tz(), public.recall_work_order(uuid, text),
  public.void_work_order(uuid, text), public.complete_work_order(uuid), public.work_order_actions(uuid),
  public.save_work_order_terms(text), public.signing_state(public.work_order_signatures), public.signing_view(text),
  public.signing_sign(text, text, text, text, text), public.signing_decline(text, text, text, text),
  public.begin_work_order_pdf(uuid, bigint), public.signing_pdf(text), public.signing_pdf_data(uuid),
  public.signing_queue_copy(text), public.run_work_order_compliance(), public.work_order_history(uuid)
  from public, anon, authenticated;
grant execute on function public.set_vendor_subcontractor(uuid, boolean, text), public.vendor_compliance(uuid),
  public.save_work_order(uuid, uuid, uuid, uuid, jsonb, jsonb, int), public.send_work_order(uuid, text, text),
  public.recall_work_order(uuid, text), public.void_work_order(uuid, text), public.complete_work_order(uuid),
  public.work_order_actions(uuid), public.save_work_order_terms(text), public.work_order_history(uuid)
  to authenticated;
grant execute on function public.claim_outbound_emails(int), public.finish_outbound_emails(uuid[], jsonb),
  public.signing_view(text), public.signing_sign(text, text, text, text, text), public.signing_decline(text, text, text, text),
  public.begin_work_order_pdf(uuid, bigint), public.signing_pdf(text), public.signing_pdf_data(uuid),
  public.signing_queue_copy(text), public.complete_document(uuid, bigint, text), public.run_work_order_compliance()
  to service_role;
