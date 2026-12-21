-- MCA Procurement: vendor invoices and credit notes, matched against the PO and receiving.
-- An invoice is a separate record from the commitment, the receipt and the payment. It
-- never changes a PO's totals or receiving. Each invoice is matched when it is recorded:
-- quantity against received and ordered, price and tax against the PO line, freight and
-- charges against the PO, the running total against the approved total, and a check for
-- likely duplicates. A clean match is approved for payment. Anything else goes on hold
-- until someone with reconcile.resolve, other than the person who recorded it, releases
-- or rejects it.

insert into public.app_settings (key, value, description) values
  ('invoice_price_tolerance_percent', '0'::jsonb, 'How far over the PO unit price an invoice line may be, in percent, before it goes on hold'),
  ('invoice_total_tolerance_amount', '0'::jsonb, 'How far over the PO approved total invoices may run, in dollars, before an invoice goes on hold')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create type public.invoice_kind as enum ('invoice', 'credit_note');
create type public.invoice_status as enum ('on_hold', 'approved', 'rejected', 'voided');

create table public.vendor_invoices (
  id uuid primary key default gen_random_uuid(),
  po_id uuid not null references public.purchase_orders(id),
  project_id uuid not null references public.projects(id),
  vendor_id uuid not null references public.vendors(id),
  kind public.invoice_kind not null,
  seq int not null check (seq > 0),
  number text not null unique,                          -- e.g. MCA-24-117-0001-INV01, -CN01 for credit notes
  vendor_ref text not null check (length(trim(vendor_ref)) between 1 and 60),   -- the vendor's own number
  revision_id uuid not null references public.po_revisions(id),                -- approved revision matched against
  invoice_date date not null,
  received_on date not null,
  due_date date not null check (due_date >= invoice_date),
  subtotal numeric(14,2) not null default 0,
  discount_total numeric(14,2) not null default 0,
  tax_total numeric(14,2) not null default 0,
  freight numeric(14,2) not null default 0 check (freight >= 0),
  freight_cost_code_id uuid references public.cost_codes(id),
  additional_charges numeric(14,2) not null default 0 check (additional_charges >= 0),
  additional_cost_code_id uuid references public.cost_codes(id),
  total numeric(14,2) not null check (total > 0),       -- always positive; a credit note's kind gives the sign
  retainage_percent numeric(7,4) not null default 0 check (retainage_percent between 0 and 100),
  retainage_amount numeric(14,2) not null default 0 check (retainage_amount >= 0),
  payable_amount numeric(14,2) not null,                -- total less retainage
  notes text check (notes is null or length(notes) <= 2000),
  status public.invoice_status not null,
  exceptions jsonb not null default '[]'::jsonb,        -- match results when recorded: [{code, line_no, message}]
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  decision_reason text check (decision_reason is null or length(decision_reason) <= 2000),
  client_key uuid not null,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (po_id, kind, seq),
  unique (created_by, client_key),
  check (payable_amount = total - retainage_amount),
  check (kind = 'invoice' or retainage_percent = 0)
);
-- A vendor number can be reused only after the earlier document was rejected or voided.
create unique index vendor_invoices_vendor_ref on public.vendor_invoices (vendor_id, kind, upper(trim(vendor_ref)))
  where status in ('on_hold', 'approved');
create index vendor_invoices_po_idx on public.vendor_invoices (po_id);
create index vendor_invoices_project_idx on public.vendor_invoices (project_id, status);

create table public.vendor_invoice_lines (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.vendor_invoices(id) on delete cascade,
  line_key uuid not null,
  po_line_id uuid not null references public.po_lines(id),   -- the approved line at the time
  cost_code_id uuid not null references public.cost_codes(id),
  quantity numeric(14,4) not null check (quantity > 0),
  unit_price numeric(14,4) not null check (unit_price >= 0),
  discount_percent numeric(7,4) not null default 0 check (discount_percent between 0 and 100),
  tax_percent numeric(7,4) not null default 0 check (tax_percent between 0 and 100),
  gross_amount numeric(14,2) not null,
  discount_amount numeric(14,2) not null,
  net_amount numeric(14,2) not null,
  tax_amount numeric(14,2) not null,
  line_total numeric(14,2) not null,
  unique (invoice_id, line_key),
  check (net_amount = gross_amount - discount_amount and line_total = net_amount + tax_amount)
);
create index vendor_invoice_lines_key on public.vendor_invoice_lines (line_key);

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
-- Invoices count while on hold or approved; credit notes count once approved (they never go on hold).
create or replace function public.invoice_counts(p_status public.invoice_status) returns boolean
language sql immutable set search_path = public as $$
  select p_status in ('on_hold', 'approved')
$$;

-- Net billed per line key on a PO (invoices less credit notes), leaving out one document.
create or replace function public.po_net_billed(p_po uuid, p_exclude uuid default null)
returns table (line_key uuid, net_qty numeric, net_amount numeric)
language sql stable security definer set search_path = public as $$
  select il.line_key,
         sum(case when i.kind = 'invoice' then il.quantity else -il.quantity end),
         sum(case when i.kind = 'invoice' then il.line_total else -il.line_total end)
  from public.vendor_invoice_lines il
  join public.vendor_invoices i on i.id = il.invoice_id
  where i.po_id = p_po and public.invoice_counts(i.status) and i.id is distinct from p_exclude
  group by il.line_key
$$;

-- Net billed totals on a PO, leaving out one document.
create or replace function public.po_billed_totals(p_po uuid, p_exclude uuid default null)
returns table (total numeric, freight numeric, additional numeric)
language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when kind = 'invoice' then total else -total end), 0),
         coalesce(sum(case when kind = 'invoice' then freight else -freight end), 0),
         coalesce(sum(case when kind = 'invoice' then additional_charges else -additional_charges end), 0)
  from public.vendor_invoices
  where po_id = p_po and public.invoice_counts(status) and id is distinct from p_exclude
$$;

-- Active users who hold a permission on a project (company-wide role or membership).
create or replace function public.permission_holders(p_perm text, p_project uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct ur.user_id
  from public.user_roles ur
  join public.roles r on r.id = ur.role_id
  join public.role_permissions rp on rp.role_id = ur.role_id and rp.permission_key = p_perm
  join public.profiles pr on pr.id = ur.user_id and pr.is_active
  where r.company_wide
     or exists (select 1 from public.project_members m where m.project_id = p_project and m.user_id = ur.user_id)
     or exists (select 1 from public.projects p where p.id = p_project and p.project_manager_id = ur.user_id)
$$;

-- Due date from the vendor's terms: "Net 30" -> 30 days; anything else is due on the invoice date.
create or replace function public.due_from_terms(p_terms text, p_date date) returns date
language sql immutable set search_path = public as $$
  select p_date + coalesce((substring(coalesce(p_terms, '') from '(?i)net\s*(\d{1,3})'))::int, 0)
$$;

create or replace function public.parse_date(p_value jsonb, p_label text) returns date
language plpgsql immutable set search_path = public as $$
declare
  v text := trim(coalesce(p_value #>> '{}', ''));
begin
  if v = '' then return null; end if;
  if v !~ '^\d{4}-\d{2}-\d{2}$' then raise exception '% must be a date like 2026-12-31', p_label; end if;
  return v::date;
exception when datetime_field_overflow or invalid_datetime_format then
  raise exception '% must be a date like 2026-12-31', p_label;
end $$;

-- ---------------------------------------------------------------------------
-- Write API
-- ---------------------------------------------------------------------------
-- p_header: {vendor_ref, invoice_date, received_on, due_date, freight, additional_charges, retainage_percent, notes}
-- p_lines:  [{line_key, quantity, unit_price, discount_percent, tax_percent}]; prices and percentages default to the PO line.
create or replace function public.record_vendor_invoice(p_client_key uuid, p_po uuid, p_kind public.invoice_kind,
  p_header jsonb, p_lines jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  r public.po_revisions;
  v public.vendors;
  v_existing public.vendor_invoices;
  h jsonb := coalesce(p_header, '{}'::jsonb);
  v_today date := (now() at time zone coalesce((select value #>> '{}' from public.app_settings where key = 'timezone'), 'UTC'))::date;
  v_price_tol numeric := coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'invoice_price_tolerance_percent'), 0);
  v_total_tol numeric := coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'invoice_total_tolerance_amount'), 0);
  credit boolean := p_kind = 'credit_note';
  v_ref text := trim(coalesce(h ->> 'vendor_ref', ''));
  v_inv_date date;
  v_rcv_date date;
  v_due date;
  v_fr numeric;
  v_ad numeric;
  v_ret numeric;
  v_id uuid;
  v_seq int;
  v_no text;
  l jsonb;
  i int := 0;
  v_key uuid;
  pl public.po_lines;
  q numeric; pr numeric; dp numeric; tp numeric; g numeric; d numeric; n numeric; t numeric;
  v_used uuid[] := '{}';
  v_exc jsonb := '[]'::jsonb;
  v_billed numeric;
  v_recv numeric;
  v_sum record;
  v_prior record;
  v_dup text;
  v_status public.invoice_status;
  u uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  if p_client_key is null then raise exception 'client_key is required'; end if;
  select * into v_existing from public.vendor_invoices where created_by = auth.uid() and client_key = p_client_key;
  if found then
    return jsonb_build_object('id', v_existing.id, 'number', v_existing.number, 'status', v_existing.status,
                              'exceptions', v_existing.exceptions, 'created', false);
  end if;

  select * into po from public.purchase_orders where id = p_po for update;
  if not found or not public.can_view_project(po.project_id) then raise exception 'PO not found'; end if;
  perform public.require_permission('invoice.record', po.project_id);
  if po.status not in ('approved', 'issued', 'partially_received', 'received', 'closed') then
    raise exception 'Invoices can only be recorded on an approved PO';
  end if;
  select * into r from public.po_revisions where po_id = p_po and status = 'approved';
  if not found then raise exception 'This PO has no approved revision'; end if;
  select * into v from public.vendors where id = po.vendor_id;

  -- Header
  if v_ref = '' then raise exception 'Enter the vendor''s % number', case when credit then 'credit note' else 'invoice' end; end if;
  if length(v_ref) > 60 then raise exception 'The vendor number is too long'; end if;
  if exists (select 1 from public.vendor_invoices where vendor_id = po.vendor_id and kind = p_kind
             and upper(trim(vendor_ref)) = upper(v_ref) and status in ('on_hold', 'approved')) then
    raise exception '% already has % % on record', v.name, case when credit then 'credit note' else 'invoice' end, v_ref;
  end if;
  v_inv_date := public.parse_date(h -> 'invoice_date', 'Invoice date');
  if v_inv_date is null then raise exception 'Enter the % date', case when credit then 'credit note' else 'invoice' end; end if;
  if v_inv_date > v_today then raise exception 'The % date can''t be in the future', case when credit then 'credit note' else 'invoice' end; end if;
  v_rcv_date := coalesce(public.parse_date(h -> 'received_on', 'Received date'), v_today);
  if v_rcv_date > v_today then raise exception 'The received date can''t be in the future'; end if;
  v_due := coalesce(public.parse_date(h -> 'due_date', 'Due date'), public.due_from_terms(v.payment_terms, v_inv_date));
  if v_due < v_inv_date then raise exception 'The due date can''t be before the invoice date'; end if;
  v_fr := public.parse_decimal(h -> 'freight', 2, 'Freight', 0);
  v_ad := public.parse_decimal(h -> 'additional_charges', 2, 'Additional charges', 0);
  v_ret := case when credit then 0 else public.parse_decimal(h -> 'retainage_percent', 4, 'Retainage', 0) end;
  if v_ret > 100 then raise exception 'Retainage must be 100 percent or less'; end if;
  if length(coalesce(h ->> 'notes', '')) > 2000 then raise exception 'Notes are too long'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'Lines must be a list'; end if;
  if jsonb_array_length(p_lines) > 500 then raise exception 'At most 500 lines'; end if;
  if jsonb_array_length(p_lines) = 0 and v_fr = 0 and v_ad = 0 then
    raise exception 'Enter at least one line, freight or charge';
  end if;

  select coalesce(max(seq), 0) + 1 into v_seq from public.vendor_invoices where po_id = p_po and kind = p_kind;
  v_no := po.po_number || case when credit then '-CN' else '-INV' end || lpad(v_seq::text, 2, '0');
  -- Totals are filled in after the lines; the placeholder keeps the checks happy.
  insert into public.vendor_invoices (po_id, project_id, vendor_id, kind, seq, number, vendor_ref, revision_id,
    invoice_date, received_on, due_date, freight, freight_cost_code_id, additional_charges, additional_cost_code_id,
    total, retainage_percent, payable_amount, notes, status, client_key, created_by)
  values (p_po, po.project_id, po.vendor_id, p_kind, v_seq, v_no, v_ref, r.id, v_inv_date, v_rcv_date, v_due,
    v_fr, r.freight_cost_code_id, v_ad, r.additional_cost_code_id, 1, v_ret, 1, nullif(trim(h ->> 'notes'), ''),
    'approved', p_client_key, auth.uid())
  returning id into v_id;

  -- Lines
  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    v_key := case when (l ->> 'line_key') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (l ->> 'line_key')::uuid end;
    select * into pl from public.po_lines where revision_id = r.id and line_key = v_key;
    if not found then raise exception 'Row % isn''t a line on the approved PO', i; end if;
    if v_key = any(v_used) then raise exception 'PO line % appears twice', pl.line_no; end if;
    v_used := v_used || v_key;
    q  := public.parse_decimal(l -> 'quantity', 4, format('Line %s quantity', pl.line_no));
    pr := public.parse_decimal(l -> 'unit_price', 4, format('Line %s unit price', pl.line_no), pl.unit_price);
    dp := public.parse_decimal(l -> 'discount_percent', 4, format('Line %s discount', pl.line_no), pl.discount_percent);
    tp := public.parse_decimal(l -> 'tax_percent', 4, format('Line %s tax', pl.line_no), pl.tax_percent);
    if q <= 0 then raise exception 'Line % quantity must be more than zero', pl.line_no; end if;
    if dp > 100 or tp > 100 then raise exception 'Line % percentages must be 100 or less', pl.line_no; end if;
    g := round(q * pr, 2);
    d := round(g * dp / 100, 2);
    n := g - d;
    t := round(n * tp / 100, 2);
    insert into public.vendor_invoice_lines (invoice_id, line_key, po_line_id, cost_code_id, quantity, unit_price,
      discount_percent, tax_percent, gross_amount, discount_amount, net_amount, tax_amount, line_total)
    values (v_id, v_key, pl.id, pl.cost_code_id, q, pr, dp, tp, g, d, n, t, n + t);

    select coalesce(sum(b.net_qty), 0) into v_billed from public.po_net_billed(p_po, v_id) b where b.line_key = v_key;
    if credit then
      if q > v_billed then
        raise exception 'Line % credits % but only % has been billed', pl.line_no, public.fmt_qty(q), public.fmt_qty(v_billed);
      end if;
      continue;
    end if;

    select coalesce(sum(x.net_qty), 0) into v_recv from public.po_net_received(p_po) x where x.line_key = v_key;
    if v_billed + q > v_recv then
      v_exc := v_exc || jsonb_build_object('code', 'not_received', 'line_no', pl.line_no, 'message',
        format('Line %s bills %s, but %s received%s', pl.line_no, public.fmt_qty(q), public.fmt_qty(v_recv),
               case when v_billed > 0 then format(' and %s already billed', public.fmt_qty(v_billed)) else '' end));
    end if;
    if v_billed + q > pl.quantity then
      v_exc := v_exc || jsonb_build_object('code', 'over_ordered', 'line_no', pl.line_no, 'message',
        format('Line %s bills %s in all, more than the %s ordered', pl.line_no, public.fmt_qty(v_billed + q), public.fmt_qty(pl.quantity)));
    end if;
    -- Compare price after discount, per unit, so a smaller discount counts as a higher price.
    if n / q > (pl.net_amount / pl.quantity) * (1 + v_price_tol / 100) + 0.00005 then
      v_exc := v_exc || jsonb_build_object('code', 'price', 'line_no', pl.line_no, 'message',
        format('Line %s price is $%s each after discount, the PO has $%s', pl.line_no,
               to_char(round(n / q, 4), 'FM999,999,990.0099'), to_char(round(pl.net_amount / pl.quantity, 4), 'FM999,999,990.0099')));
    end if;
    if tp <> pl.tax_percent then
      v_exc := v_exc || jsonb_build_object('code', 'tax', 'line_no', pl.line_no, 'message',
        format('Line %s tax is %s%%, the PO has %s%%', pl.line_no, public.fmt_qty(tp), public.fmt_qty(pl.tax_percent)));
    end if;
  end loop;

  select coalesce(sum(gross_amount), 0) g, coalesce(sum(discount_amount), 0) d, coalesce(sum(tax_amount), 0) t,
         coalesce(sum(line_total), 0) lt
    into v_sum from public.vendor_invoice_lines where invoice_id = v_id;
  if v_sum.lt + v_fr + v_ad <= 0 then raise exception 'The total must be more than zero'; end if;
  update public.vendor_invoices set
    subtotal = v_sum.g, discount_total = v_sum.d, tax_total = v_sum.t, total = v_sum.lt + v_fr + v_ad,
    retainage_amount = round((v_sum.lt + v_fr + v_ad) * v_ret / 100, 2),
    payable_amount = (v_sum.lt + v_fr + v_ad) - round((v_sum.lt + v_fr + v_ad) * v_ret / 100, 2)
  where id = v_id;

  select * into v_prior from public.po_billed_totals(p_po, v_id);
  if credit then
    if v_fr > v_prior.freight then raise exception 'This credits more freight than has been billed'; end if;
    if v_ad > v_prior.additional then raise exception 'This credits more charges than have been billed'; end if;
    if v_sum.lt + v_fr + v_ad > v_prior.total then
      raise exception 'This credits $% but only $% has been billed on this PO',
        to_char(v_sum.lt + v_fr + v_ad, 'FM999,999,999,990.00'), to_char(v_prior.total, 'FM999,999,999,990.00');
    end if;
  else
    if v_fr > 0 and v_prior.freight + v_fr > r.freight then
      v_exc := v_exc || jsonb_build_object('code', 'freight', 'message',
        format('Freight billed comes to $%s, the PO has $%s', to_char(v_prior.freight + v_fr, 'FM999,999,990.00'), to_char(r.freight, 'FM999,999,990.00')));
    end if;
    if v_ad > 0 and v_prior.additional + v_ad > r.additional_charges then
      v_exc := v_exc || jsonb_build_object('code', 'charges', 'message',
        format('Other charges billed come to $%s, the PO has $%s', to_char(v_prior.additional + v_ad, 'FM999,999,990.00'), to_char(r.additional_charges, 'FM999,999,990.00')));
    end if;
    if v_prior.total + v_sum.lt + v_fr + v_ad > po.approved_total + v_total_tol then
      v_exc := v_exc || jsonb_build_object('code', 'over_total', 'message',
        format('Invoices on this PO come to $%s, the approved total is $%s',
               to_char(v_prior.total + v_sum.lt + v_fr + v_ad, 'FM999,999,999,990.00'), to_char(po.approved_total, 'FM999,999,999,990.00')));
    end if;
    select vi.number || ' (' || vi.vendor_ref || ')' into v_dup from public.vendor_invoices vi
    where vi.vendor_id = po.vendor_id and vi.kind = 'invoice' and vi.id <> v_id and public.invoice_counts(vi.status)
      and vi.invoice_date = v_inv_date and vi.total = v_sum.lt + v_fr + v_ad
    order by vi.created_at limit 1;
    if v_dup is not null then
      v_exc := v_exc || jsonb_build_object('code', 'duplicate', 'message',
        format('Same vendor, date and amount as %s', v_dup));
    end if;
  end if;

  v_status := case when jsonb_array_length(v_exc) > 0 then 'on_hold' else 'approved' end;
  update public.vendor_invoices set status = v_status, exceptions = v_exc where id = v_id;

  perform public.log_audit(case when credit then 'record_credit_note' else 'record_invoice' end, 'purchase_order', p_po,
    po.project_id, format('Recorded %s (%s) for $%s%s', v_no, v_ref, to_char(v_sum.lt + v_fr + v_ad, 'FM999,999,999,990.00'),
                          case when v_status = 'on_hold' then ', on hold' else '' end),
    jsonb_build_object('invoice_id', v_id, 'exceptions', v_exc));
  if v_status = 'on_hold' then
    for u in
      select x from public.permission_holders('reconcile.resolve', po.project_id) x
      union select po.project_manager_id where po.project_manager_id is not null
    loop
      if u <> auth.uid() then
        perform public.notify(u, 'invoice_hold', format('%s is on hold', v_no),
          (v_exc -> 0 ->> 'message') || case when jsonb_array_length(v_exc) > 1
            then format(' (and %s more)', jsonb_array_length(v_exc) - 1) else '' end,
          '/purchase-orders/' || p_po, 'vendor_invoice', v_id, 'invoice_hold:' || v_id, true);
      end if;
    end loop;
  end if;
  return jsonb_build_object('id', v_id, 'number', v_no, 'status', v_status, 'exceptions', v_exc, 'created', true);
end $$;

-- Release an invoice on hold for payment, or reject it back to the vendor.
create or replace function public.decide_vendor_invoice(p_id uuid, p_decision text, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  inv public.vendor_invoices;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into inv from public.vendor_invoices where id = p_id;
  if not found or not public.can_view_project(inv.project_id) then raise exception 'Invoice not found'; end if;
  perform 1 from public.purchase_orders where id = inv.po_id for update;
  select * into inv from public.vendor_invoices where id = p_id for update;
  if p_decision not in ('release', 'reject') then raise exception 'Decision must be release or reject'; end if;
  if p_decision = 'release' then
    perform public.require_permission('reconcile.resolve', inv.project_id);
    if inv.created_by = auth.uid() then
      raise exception 'Someone other than the person who recorded it has to release it';
    end if;
  elsif not (public.has_permission('reconcile.resolve', inv.project_id) or public.has_permission('invoice.record', inv.project_id)) then
    raise exception 'You do not have permission to do this (invoice.record).' using errcode = '42501';
  end if;
  if inv.status <> 'on_hold' then raise exception 'Only an invoice on hold can be released or rejected'; end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Give a reason for %', case when p_decision = 'release' then 'releasing it' else 'rejecting it' end;
  end if;
  if length(p_reason) > 2000 then raise exception 'The reason is too long'; end if;
  update public.vendor_invoices
  set status = case when p_decision = 'release' then 'approved' else 'rejected' end::public.invoice_status,
      decided_by = auth.uid(), decided_at = now(), decision_reason = trim(p_reason)
  where id = p_id;
  perform public.log_audit('invoice_' || p_decision, 'purchase_order', inv.po_id, inv.project_id,
    format('%s %s', case when p_decision = 'release' then 'Released' else 'Rejected' end, inv.number),
    jsonb_build_object('invoice_id', p_id, 'reason', trim(p_reason)));
  if inv.created_by <> auth.uid() then
    perform public.notify(inv.created_by, 'invoice_decided',
      format('%s %s', inv.number, case when p_decision = 'release' then 'released for payment' else 'rejected' end),
      trim(p_reason), '/purchase-orders/' || inv.po_id, 'vendor_invoice', p_id, null, false);
  end if;
end $$;

create or replace function public.void_vendor_invoice(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  inv public.vendor_invoices;
  bad record;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into inv from public.vendor_invoices where id = p_id;
  if not found or not public.can_view_project(inv.project_id) then raise exception 'Invoice not found'; end if;
  perform 1 from public.purchase_orders where id = inv.po_id for update;
  select * into inv from public.vendor_invoices where id = p_id for update;
  perform public.require_permission('invoice.record', inv.project_id);
  if inv.status not in ('on_hold', 'approved') then raise exception 'This document is already rejected or voided'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for voiding'; end if;
  if length(p_reason) > 2000 then raise exception 'The reason is too long'; end if;
  update public.vendor_invoices set status = 'voided', decided_by = auth.uid(), decided_at = now(),
    decision_reason = trim(p_reason) where id = p_id;
  -- Voiding an invoice must not leave credit notes larger than what is still billed.
  if inv.kind = 'invoice' then
    select 1 into bad from public.po_net_billed(inv.po_id) where net_qty < 0 or net_amount < 0 limit 1;
    if found or (select total < 0 or freight < 0 or additional < 0 from public.po_billed_totals(inv.po_id)) then
      raise exception 'Void the credit notes against this invoice first';
    end if;
  end if;
  perform public.log_audit('void_invoice', 'purchase_order', inv.po_id, inv.project_id, 'Voided ' || inv.number,
    jsonb_build_object('invoice_id', p_id, 'reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------------
-- Read model
-- ---------------------------------------------------------------------------
-- Ordered, received and billed per line of the approved revision.
create view public.po_invoicing with (security_invoker = true) as
select po.id as po_id, l.id as po_line_id, l.line_key, l.line_no, l.description, l.unit, l.cost_code_id,
       l.quantity as ordered_qty, l.unit_price, l.discount_percent, l.tax_percent, l.line_total,
       coalesce(rc.net_qty, 0) as received_qty,
       coalesce(sum(il.quantity) filter (where i.kind = 'invoice'), 0) as invoiced_qty,
       coalesce(sum(il.quantity) filter (where i.kind = 'credit_note'), 0) as credited_qty,
       coalesce(sum(il.quantity) filter (where i.kind = 'invoice'), 0)
         - coalesce(sum(il.quantity) filter (where i.kind = 'credit_note'), 0) as billed_qty,
       coalesce(sum(il.line_total) filter (where i.kind = 'invoice'), 0)
         - coalesce(sum(il.line_total) filter (where i.kind = 'credit_note'), 0) as billed_amount
from public.purchase_orders po
join public.po_revisions r on r.po_id = po.id and r.status = 'approved'
join public.po_lines l on l.revision_id = r.id
left join lateral (
  select sum(case when g.kind = 'receipt' then gl.quantity else -gl.quantity end) net_qty
  from public.goods_receipt_lines gl join public.goods_receipts g on g.id = gl.receipt_id
  where gl.line_key = l.line_key and g.po_id = po.id and g.status = 'posted') rc on true
left join public.vendor_invoice_lines il on il.line_key = l.line_key
left join public.vendor_invoices i on i.id = il.invoice_id and i.po_id = po.id and public.invoice_counts(i.status)
group by po.id, l.id, rc.net_qty;

-- po_summary gains invoiced_amount and on_hold_amount (columns appended).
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
       coalesce((select sum(i.total) from public.vendor_invoices i where i.po_id = po.id and i.status = 'on_hold'), 0) as on_hold_amount
from public.purchase_orders po
join public.projects p on p.id = po.project_id
join public.vendors v on v.id = po.vendor_id
left join public.po_revisions r0 on r0.po_id = po.id and r0.revision_no = 0
left join public.po_revisions appr on appr.po_id = po.id and appr.status = 'approved'
left join public.po_revisions open_r on open_r.po_id = po.id and open_r.status in ('draft', 'under_review', 'revision_requested');

-- Budget position gains invoiced by cost code. The return type changes, so drop and recreate.
drop function public.budget_summary(uuid);
drop function public.project_budget_position(uuid);
create function public.project_budget_position(p_project uuid)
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
    select a.cost_code_id, sum(a.amount) amt
    from pos cross join lateral public.revision_cost_allocation(pos.appr_rev) a
    where pos.committed group by a.cost_code_id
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

create function public.budget_summary(p_project uuid default null)
returns table (project_id uuid, cost_code_id uuid, code text, name text, original_amount numeric,
               adjustment_amount numeric, budget_amount numeric, committed_amount numeric, pending_amount numeric,
               received_amount numeric, remaining_amount numeric, used_percent numeric, invoiced_amount numeric)
language sql stable security definer set search_path = public as $$
  select p.id, b.cost_code_id, c.code, coalesce(c.name, 'No cost code'), b.original_amount, b.adjustment_amount,
         b.budget_amount, b.committed_amount, b.pending_amount, b.received_amount,
         b.budget_amount - b.committed_amount,
         case when b.budget_amount > 0 then round(b.committed_amount * 100 / b.budget_amount, 2) end,
         b.invoiced_amount
  from public.projects p
  cross join lateral public.project_budget_position(p.id) b
  left join public.cost_codes c on c.id = b.cost_code_id
  where (p_project is null or p.id = p_project)
    and public.can_view_project(p.id) and public.has_permission('finance.view', p.id)
  order by p.job_number, c.sort_order nulls last, c.code nulls last
$$;

-- po_actions gains invoice and credit.
create or replace function public.po_actions(p_po uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  po public.purchase_orders;
  v_open public.po_revisions;
  v_step uuid;
  v_has_net boolean;
  v_can_bill boolean;
begin
  select * into po from public.purchase_orders where id = p_po;
  if not found or not public.can_view_project(po.project_id) then return '{}'::jsonb; end if;
  select * into v_open from public.po_revisions where po_id = p_po and status in ('draft', 'under_review', 'revision_requested');
  if v_open.status = 'under_review' then
    select id into v_step from public.po_approval_steps
    where revision_id = v_open.id and round = v_open.approval_round and status = 'pending' order by level limit 1;
  end if;
  select exists (select 1 from public.po_net_received(p_po) where net_qty > 0) into v_has_net;
  v_can_bill := po.status in ('approved', 'issued', 'partially_received', 'received', 'closed')
                and public.has_permission('invoice.record', po.project_id);
  return jsonb_build_object(
    'edit', v_open.status in ('draft', 'revision_requested') and public.can_edit_po(p_po),
    'submit', v_open.status in ('draft', 'revision_requested') and public.can_edit_po(p_po)
              and public.has_permission('po.submit', po.project_id),
    'decide', v_step is not null and public.has_permission('po.approve', po.project_id)
              and public.can_decide_step(v_step, auth.uid()),
    'issue', po.status = 'approved' and public.has_permission('po.issue', po.project_id),
    'revise', po.status in ('approved', 'issued', 'partially_received', 'received') and v_open.id is null
              and public.has_permission('po.revise', po.project_id),
    'void', po.status not in ('voided', 'closed', 'partially_received', 'received')
            and not v_has_net and public.has_permission('po.void', po.project_id)
            and not exists (select 1 from public.vendor_invoices where po_id = p_po and public.invoice_counts(status)),
    'close', po.status in ('approved', 'issued', 'partially_received', 'received') and v_open.id is null
             and public.has_permission('po.close', po.project_id),
    'receive', po.status in ('approved', 'issued', 'partially_received') and public.has_permission('grn.create', po.project_id),
    'return', po.status in ('approved', 'issued', 'partially_received', 'received') and v_has_net
              and public.has_permission('grn.return', po.project_id),
    'invoice', v_can_bill,
    'credit', v_can_bill and (select total > 0 from public.po_billed_totals(p_po)),
    'resolve', public.has_permission('reconcile.resolve', po.project_id));
end $$;

-- A PO with invoices on it can't be voided.
create or replace function public.void_po_invoice_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'voided' and old.status <> 'voided'
     and exists (select 1 from public.vendor_invoices where po_id = new.id and public.invoice_counts(status)) then
    raise exception 'Void or credit the invoices on this PO first';
  end if;
  return new;
end $$;
create trigger purchase_orders_invoice_guard before update of status on public.purchase_orders
  for each row execute function public.void_po_invoice_guard();

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
-- Invoices are financial records: finance.view or invoice.record on the project.
alter table public.vendor_invoices enable row level security;
alter table public.vendor_invoice_lines enable row level security;
create policy vendor_invoices_read on public.vendor_invoices for select to authenticated
  using (public.can_view_project(project_id)
         and (public.has_permission('finance.view', project_id) or public.has_permission('invoice.record', project_id)));
create policy vendor_invoice_lines_read on public.vendor_invoice_lines for select to authenticated
  using (exists (select 1 from public.vendor_invoices i where i.id = invoice_id and public.can_view_project(i.project_id)
                 and (public.has_permission('finance.view', i.project_id) or public.has_permission('invoice.record', i.project_id))));

revoke all on public.vendor_invoices, public.vendor_invoice_lines, public.po_invoicing, public.po_summary
  from anon, authenticated;
grant select on public.vendor_invoices, public.vendor_invoice_lines, public.po_invoicing, public.po_summary to authenticated;

revoke all on function public.invoice_counts(public.invoice_status), public.po_net_billed(uuid, uuid),
  public.po_billed_totals(uuid, uuid), public.permission_holders(text, uuid), public.due_from_terms(text, date),
  public.parse_date(jsonb, text), public.void_po_invoice_guard(), public.project_budget_position(uuid),
  public.budget_summary(uuid), public.po_actions(uuid),
  public.record_vendor_invoice(uuid, uuid, public.invoice_kind, jsonb, jsonb),
  public.decide_vendor_invoice(uuid, text, text), public.void_vendor_invoice(uuid, text)
  from public, anon, authenticated;
-- invoice_counts is used inside views that run as the caller.
grant execute on function public.invoice_counts(public.invoice_status), public.budget_summary(uuid), public.po_actions(uuid),
  public.record_vendor_invoice(uuid, uuid, public.invoice_kind, jsonb, jsonb),
  public.decide_vendor_invoice(uuid, text, text), public.void_vendor_invoice(uuid, text)
  to authenticated;
