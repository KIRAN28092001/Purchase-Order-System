-- MCA Procurement: payments to vendors.
-- A payment is a separate record from the commitment, the receipt and the invoice. One
-- payment goes to one vendor and is applied to that vendor's approved invoices: to the
-- payable part, to retainage being released, or as an open credit note taken off the
-- amount paid. Paid status is worked out from the applications; nothing on the invoice
-- or the PO is edited.

insert into public.app_settings (key, value, description) values
  ('payment_separation_of_duties', 'true'::jsonb, 'The person who recorded an invoice can''t record its payment')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create type public.payment_method as enum ('check', 'ach', 'wire', 'card', 'other');
create type public.payment_status as enum ('posted', 'voided');
create type public.application_portion as enum ('payable', 'retainage');

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references public.vendors(id),
  year int not null,
  seq int not null check (seq > 0),
  number text not null unique,                           -- e.g. PAY-2026-0001
  paid_on date not null,
  method public.payment_method not null,
  reference text check (reference is null or length(reference) <= 60),   -- check number, ACH trace
  amount numeric(14,2) not null check (amount > 0),      -- cash paid: invoices applied less credits used
  notes text check (notes is null or length(notes) <= 2000),
  status public.payment_status not null default 'posted',
  voided_by uuid references public.profiles(id),
  voided_at timestamptz,
  void_reason text check (void_reason is null or length(void_reason) <= 2000),
  client_key uuid not null,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (year, seq),
  unique (created_by, client_key)
);
create index payments_vendor_idx on public.payments (vendor_id, paid_on desc);

create table public.payment_applications (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments(id) on delete cascade,
  invoice_id uuid not null references public.vendor_invoices(id),
  portion public.application_portion not null default 'payable',
  amount numeric(14,2) not null check (amount > 0),
  unique (payment_id, invoice_id, portion)
);
create index payment_applications_invoice_idx on public.payment_applications (invoice_id);

-- ---------------------------------------------------------------------------
-- Balances
-- ---------------------------------------------------------------------------
-- Per invoice or credit note: what has been settled through posted payments and what is open.
-- For a credit note, credit_used is what payments have taken off, credit_open is what is left.
create view public.invoice_balances with (security_invoker = true) as
select i.id as invoice_id, i.po_id, i.project_id, i.vendor_id, i.kind, i.status,
       coalesce(a.payable, 0) as paid_amount,
       coalesce(a.retainage, 0) as retainage_released,
       case when i.kind = 'invoice' and i.status = 'approved' then i.payable_amount - coalesce(a.payable, 0) else 0 end as open_payable,
       case when i.kind = 'invoice' and i.status = 'approved' then i.retainage_amount - coalesce(a.retainage, 0) else 0 end as open_retainage,
       case when i.kind = 'credit_note' then coalesce(a.payable, 0) else 0 end as credit_used,
       case when i.kind = 'credit_note' and i.status = 'approved' then i.total - coalesce(a.payable, 0) else 0 end as credit_open,
       case when i.kind = 'credit_note' then null
            when coalesce(a.payable, 0) + coalesce(a.retainage, 0) = 0 then 'unpaid'
            when coalesce(a.payable, 0) + coalesce(a.retainage, 0) >= i.total then 'paid'
            else 'part_paid' end as payment_state
from public.vendor_invoices i
left join (
  select pa.invoice_id,
         sum(pa.amount) filter (where pa.portion = 'payable') payable,
         sum(pa.amount) filter (where pa.portion = 'retainage') retainage
  from public.payment_applications pa join public.payments p on p.id = pa.payment_id
  where p.status = 'posted' group by pa.invoice_id) a on a.invoice_id = i.id;

-- Internal: settled so far on one document, leaving out one payment.
create or replace function public.invoice_settled(p_invoice uuid, p_portion public.application_portion)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(pa.amount), 0)
  from public.payment_applications pa join public.payments p on p.id = pa.payment_id
  where pa.invoice_id = p_invoice and pa.portion = p_portion and p.status = 'posted'
$$;

-- ---------------------------------------------------------------------------
-- Write API
-- ---------------------------------------------------------------------------
-- p_payment: {paid_on, method, reference, notes, amount}
-- p_lines:   [{invoice_id, portion ('payable' or 'retainage'), amount}]. A credit note line is taken off.
-- amount must equal the invoice lines less the credit lines, so the cash figure is checked twice.
create or replace function public.record_payment(p_client_key uuid, p_vendor uuid, p_payment jsonb, p_lines jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  h jsonb := coalesce(p_payment, '{}'::jsonb);
  v public.vendors;
  v_existing public.payments;
  v_today date := (now() at time zone coalesce((select value #>> '{}' from public.app_settings where key = 'timezone'), 'UTC'))::date;
  v_sod boolean := coalesce((select (value #>> '{}')::boolean from public.app_settings where key = 'payment_separation_of_duties'), true);
  v_paid_on date;
  v_method public.payment_method;
  v_ref text := nullif(trim(coalesce(h ->> 'reference', '')), '');
  v_amount numeric;
  v_net numeric := 0;
  v_id uuid;
  v_year int;
  v_seq int;
  v_no text;
  l jsonb;
  i int := 0;
  v_inv uuid;
  inv public.vendor_invoices;
  v_portion public.application_portion;
  v_amt numeric;
  v_open numeric;
  v_seen text[] := '{}';
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  if p_client_key is null then raise exception 'client_key is required'; end if;
  select * into v_existing from public.payments where created_by = auth.uid() and client_key = p_client_key;
  if found then return jsonb_build_object('id', v_existing.id, 'number', v_existing.number, 'created', false); end if;
  if not public.has_permission('payment.record') then
    raise exception 'You do not have permission to do this (payment.record).' using errcode = '42501';
  end if;
  select * into v from public.vendors where id = p_vendor for update;   -- one payment per vendor at a time
  if not found then raise exception 'Vendor not found'; end if;

  v_paid_on := public.parse_date(h -> 'paid_on', 'Payment date');
  if v_paid_on is null then raise exception 'Enter the payment date'; end if;
  if v_paid_on > v_today then raise exception 'The payment date can''t be in the future'; end if;
  if coalesce(h ->> 'method', '') not in ('check', 'ach', 'wire', 'card', 'other') then
    raise exception 'Choose how it was paid';
  end if;
  v_method := (h ->> 'method')::public.payment_method;
  if v_method in ('check', 'ach', 'wire') and v_ref is null then
    raise exception 'Enter the % ', case v_method when 'check' then 'check number' else 'payment reference' end;
  end if;
  if length(coalesce(v_ref, '')) > 60 then raise exception 'The reference is too long'; end if;
  if length(coalesce(h ->> 'notes', '')) > 2000 then raise exception 'Notes are too long'; end if;
  v_amount := public.parse_decimal(h -> 'amount', 2, 'Amount');
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Apply the payment to at least one invoice';
  end if;
  if jsonb_array_length(p_lines) > 500 then raise exception 'At most 500 lines'; end if;

  -- Numbers run per year with no gaps; the lock keeps two payments from taking the same one.
  v_year := extract(year from v_today)::int;
  perform pg_advisory_xact_lock(hashtext('payments:' || v_year));
  select coalesce(max(seq), 0) + 1 into v_seq from public.payments where year = v_year;
  v_no := format('PAY-%s-%s', v_year, lpad(v_seq::text, 4, '0'));
  insert into public.payments (vendor_id, year, seq, number, paid_on, method, reference, amount, notes, client_key, created_by)
  values (p_vendor, v_year, v_seq, v_no, v_paid_on, v_method, v_ref, greatest(v_amount, 0.01),
          nullif(trim(h ->> 'notes'), ''), p_client_key, auth.uid())
  returning id into v_id;

  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    v_inv := case when (l ->> 'invoice_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (l ->> 'invoice_id')::uuid end;
    select * into inv from public.vendor_invoices where id = v_inv for update;
    if not found or not public.can_view_project(inv.project_id) then raise exception 'Line %: invoice not found', i; end if;
    perform public.require_permission('payment.record', inv.project_id);
    if inv.vendor_id <> p_vendor then raise exception '% is from a different vendor', inv.number; end if;
    if inv.status <> 'approved' then
      raise exception '% is %, so it can''t be paid', inv.number, replace(inv.status::text, '_', ' ');
    end if;
    if coalesce(l ->> 'portion', 'payable') not in ('payable', 'retainage') then raise exception 'Line %: portion must be payable or retainage', i; end if;
    v_portion := coalesce(l ->> 'portion', 'payable')::public.application_portion;
    if inv.kind = 'credit_note' and v_portion = 'retainage' then raise exception '% is a credit note and has no retainage', inv.number; end if;
    if (inv.id::text || v_portion::text) = any(v_seen) then raise exception '% appears twice', inv.number; end if;
    v_seen := v_seen || (inv.id::text || v_portion::text);
    v_amt := public.parse_decimal(l -> 'amount', 2, format('%s amount', inv.number));
    if v_amt <= 0 then raise exception '% amount must be more than zero', inv.number; end if;
    if v_sod and inv.kind = 'invoice' and inv.created_by = auth.uid() then
      raise exception 'You recorded % yourself, so someone else has to pay it', inv.number;
    end if;
    v_open := case when inv.kind = 'credit_note' then inv.total
                   when v_portion = 'retainage' then inv.retainage_amount else inv.payable_amount end
              - public.invoice_settled(inv.id, v_portion);
    if v_amt > v_open then
      raise exception '% has $% open%, less than $%', inv.number, to_char(v_open, 'FM999,999,999,990.00'),
        case when v_portion = 'retainage' then ' in retainage' when inv.kind = 'credit_note' then ' to use' else '' end,
        to_char(v_amt, 'FM999,999,999,990.00');
    end if;
    insert into public.payment_applications (payment_id, invoice_id, portion, amount) values (v_id, inv.id, v_portion, v_amt);
    v_net := v_net + case when inv.kind = 'credit_note' then -v_amt else v_amt end;
  end loop;

  if v_net <= 0 then raise exception 'Credits can''t be more than the invoices they are used against'; end if;
  if v_net <> v_amount then
    raise exception 'The amount is $%, but the invoices less credits come to $%',
      to_char(v_amount, 'FM999,999,999,990.00'), to_char(v_net, 'FM999,999,999,990.00');
  end if;
  update public.payments set amount = v_net where id = v_id;

  perform public.log_audit('record_payment', 'vendor', p_vendor, null,
    format('Recorded %s to %s for $%s', v_no, v.name, to_char(v_net, 'FM999,999,999,990.00')),
    jsonb_build_object('payment_id', v_id, 'method', v_method, 'reference', v_ref));
  -- Each PO touched gets an entry in its own history too.
  for l in
    select jsonb_build_object('po', vi.po_id, 'project', vi.project_id,
             'numbers', string_agg(vi.number || case when pa.portion = 'retainage' then ' retainage' else '' end, ', ' order by vi.number))
    from public.payment_applications pa join public.vendor_invoices vi on vi.id = pa.invoice_id
    where pa.payment_id = v_id group by vi.po_id, vi.project_id
  loop
    perform public.log_audit('payment', 'purchase_order', (l ->> 'po')::uuid, (l ->> 'project')::uuid,
      format('%s applied to %s', v_no, l ->> 'numbers'), jsonb_build_object('payment_id', v_id));
  end loop;
  return jsonb_build_object('id', v_id, 'number', v_no, 'amount', v_net, 'created', true);
end $$;

create or replace function public.void_payment(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  pm public.payments;
  bad text;
  r record;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into pm from public.payments where id = p_id for update;
  if not found then raise exception 'Payment not found'; end if;
  select vi.number into bad from public.payment_applications pa join public.vendor_invoices vi on vi.id = pa.invoice_id
  where pa.payment_id = p_id and not public.has_permission('payment.record', vi.project_id) limit 1;
  if bad is not null or not public.has_permission('payment.record') then
    raise exception 'You do not have permission to do this (payment.record).' using errcode = '42501';
  end if;
  if pm.status = 'voided' then raise exception 'This payment is already voided'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for voiding'; end if;
  if length(p_reason) > 2000 then raise exception 'The reason is too long'; end if;
  update public.payments set status = 'voided', voided_by = auth.uid(), voided_at = now(), void_reason = trim(p_reason)
  where id = p_id;
  perform public.log_audit('void_payment', 'vendor', pm.vendor_id, null, 'Voided ' || pm.number,
    jsonb_build_object('payment_id', p_id, 'reason', trim(p_reason)));
  for r in select distinct vi.po_id, vi.project_id from public.payment_applications pa
           join public.vendor_invoices vi on vi.id = pa.invoice_id where pa.payment_id = p_id loop
    perform public.log_audit('void_payment', 'purchase_order', r.po_id, r.project_id, 'Voided ' || pm.number,
      jsonb_build_object('payment_id', p_id, 'reason', trim(p_reason)));
  end loop;
end $$;

-- A paid invoice, or a credit note that has been used, can't be voided or rejected.
-- Void the payment first.
create or replace function public.vendor_invoices_payment_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('voided', 'rejected') and old.status not in ('voided', 'rejected')
     and exists (select 1 from public.payment_applications pa join public.payments p on p.id = pa.payment_id
                 where pa.invoice_id = new.id and p.status = 'posted') then
    raise exception '% has payments applied. Void the payment first.', new.number;
  end if;
  return new;
end $$;
create trigger vendor_invoices_payment_guard before update of status on public.vendor_invoices
  for each row execute function public.vendor_invoices_payment_guard();

-- ---------------------------------------------------------------------------
-- Read model
-- ---------------------------------------------------------------------------
-- What can be paid to each vendor right now: approved invoices with money open, and open credits.
create view public.payables with (security_invoker = true) as
select i.id as invoice_id, i.number, i.kind, i.vendor_ref, i.vendor_id, v.name as vendor_name, i.po_id, po.po_number,
       i.project_id, p.job_number, i.invoice_date, i.due_date, i.total, i.payable_amount, i.retainage_amount,
       b.paid_amount, b.retainage_released, b.open_payable, b.open_retainage, b.credit_open, i.created_by
from public.vendor_invoices i
join public.invoice_balances b on b.invoice_id = i.id
join public.vendors v on v.id = i.vendor_id
join public.purchase_orders po on po.id = i.po_id
join public.projects p on p.id = i.project_id
where i.status = 'approved' and (b.open_payable > 0 or b.open_retainage > 0 or b.credit_open > 0);

-- po_summary gains paid_amount: invoice applications less credit notes used (columns appended).
create or replace view public.po_summary with (security_invoker = true) as
select po.id, po.po_number, po.project_id, p.job_number, po.vendor_id, v.name as vendor_name,
       po.status, po.requested_by, po.project_manager_id, po.created_at,
       coalesce(po.original_total, r0.grand_total) as original_amount,
       case when po.approved_revision_no is not null then po.approved_total else open_r.grand_total end as current_amount,
       po.approved_revision_no,
       case when po.status in ('approved', 'issued', 'partially_received', 'received', 'closed')
            then po.approved_total else 0 end as committed_amount,
       case when open_r.status = 'under_review' then open_r.grand_total else 0 end as pending_amount,
       open_r.revision_no as open_revision_no, open_r.status as open_revision_status,
       coalesce(open_r.description, appr.description) as description,
       coalesce((select sum(case when g.kind = 'receipt' then gl.amount else -gl.amount end)
                 from public.goods_receipts g join public.goods_receipt_lines gl on gl.receipt_id = g.id
                 where g.po_id = po.id and g.status = 'posted'), 0) as received_amount,
       coalesce((select sum(case when i.kind = 'invoice' then i.total else -i.total end)
                 from public.vendor_invoices i where i.po_id = po.id and public.invoice_counts(i.status)), 0) as invoiced_amount,
       coalesce((select sum(i.total) from public.vendor_invoices i where i.po_id = po.id and i.status = 'on_hold'), 0) as on_hold_amount,
       coalesce((select sum(case when i.kind = 'invoice' then pa.amount else -pa.amount end)
                 from public.vendor_invoices i
                 join public.payment_applications pa on pa.invoice_id = i.id
                 join public.payments pm on pm.id = pa.payment_id and pm.status = 'posted'
                 where i.po_id = po.id), 0) as paid_amount
from public.purchase_orders po
join public.projects p on p.id = po.project_id
join public.vendors v on v.id = po.vendor_id
left join public.po_revisions r0 on r0.po_id = po.id and r0.revision_no = 0
left join public.po_revisions appr on appr.po_id = po.id and appr.status = 'approved'
left join public.po_revisions open_r on open_r.po_id = po.id and open_r.status in ('draft', 'under_review', 'revision_requested');

-- Project and vendor totals gain received, invoiced and paid (columns appended).
create or replace view public.project_summary with (security_invoker = true) as
select p.id, p.job_number, p.name, p.client_name, p.location, p.status, p.contract_value, p.project_manager_id,
       count(s.id) filter (where s.status <> 'voided') as po_count,
       coalesce(sum(s.committed_amount), 0) as committed_amount,
       coalesce(sum(s.pending_amount), 0) as pending_amount,
       count(s.id) filter (where s.status = 'draft') as draft_count,
       count(s.id) filter (where s.status = 'under_review' or s.open_revision_status = 'under_review') as review_count,
       coalesce(sum(s.received_amount), 0) as received_amount,
       coalesce(sum(s.invoiced_amount), 0) as invoiced_amount,
       coalesce(sum(s.paid_amount), 0) as paid_amount
from public.projects p
left join public.po_summary s on s.project_id = p.id
group by p.id;

create or replace view public.vendor_summary with (security_invoker = true) as
select v.id, v.vendor_code, v.name, v.category, v.contact_name, v.phone, v.email, v.payment_terms, v.is_active,
       count(s.id) filter (where s.status <> 'voided') as po_count,
       coalesce(sum(s.committed_amount), 0) as committed_amount,
       coalesce(sum(s.pending_amount), 0) as pending_amount,
       count(distinct s.project_id) as project_count,
       coalesce(sum(s.received_amount), 0) as received_amount,
       coalesce(sum(s.invoiced_amount), 0) as invoiced_amount,
       coalesce(sum(s.paid_amount), 0) as paid_amount
from public.vendors v
left join public.po_summary s on s.vendor_id = v.id
group by v.id;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
-- A payment is visible to payment.record holders, and to anyone who can see an invoice it pays.
alter table public.payments enable row level security;
alter table public.payment_applications enable row level security;
create policy payments_read on public.payments for select to authenticated
  using (public.has_permission('payment.record')
         or exists (select 1 from public.payment_applications pa join public.vendor_invoices i on i.id = pa.invoice_id
                    where pa.payment_id = payments.id and public.can_view_project(i.project_id)
                      and public.has_permission('finance.view', i.project_id)));
create policy payment_applications_read on public.payment_applications for select to authenticated
  using (exists (select 1 from public.vendor_invoices i where i.id = invoice_id and public.can_view_project(i.project_id)
                 and (public.has_permission('finance.view', i.project_id) or public.has_permission('payment.record', i.project_id))));

revoke all on public.payments, public.payment_applications, public.invoice_balances, public.payables,
  public.po_summary, public.project_summary, public.vendor_summary from anon, authenticated;
grant select on public.payments, public.payment_applications, public.invoice_balances, public.payables,
  public.po_summary, public.project_summary, public.vendor_summary to authenticated;

revoke all on function public.invoice_settled(uuid, public.application_portion),
  public.vendor_invoices_payment_guard(), public.record_payment(uuid, uuid, jsonb, jsonb), public.void_payment(uuid, text)
  from public, anon, authenticated;
grant execute on function public.record_payment(uuid, uuid, jsonb, jsonb), public.void_payment(uuid, text) to authenticated;
