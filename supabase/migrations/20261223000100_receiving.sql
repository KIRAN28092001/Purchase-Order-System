-- MCA Procurement: goods received and returns to vendor.
-- Receiving is a separate record from the PO commitment, the vendor invoice and the
-- payment. It never changes a PO's totals. It records quantities against the lines of
-- the approved revision and moves the PO to partially received or received.

-- ---------------------------------------------------------------------------
-- Stable line identity across revisions
-- ---------------------------------------------------------------------------
-- Line numbers can change between revisions, so receipts point at line_key, which a
-- revision carries over from the line it was copied from.
alter table public.po_lines add column line_key uuid;
update public.po_lines l set line_key = k.key
from (select r.po_id, pl.line_no, gen_random_uuid() as key
      from public.po_lines pl join public.po_revisions r on r.id = pl.revision_id
      group by r.po_id, pl.line_no) k, public.po_revisions r
where r.id = l.revision_id and k.po_id = r.po_id and k.line_no = l.line_no;
alter table public.po_lines alter column line_key set default gen_random_uuid(),
  alter column line_key set not null;
alter table public.po_lines add constraint po_lines_revision_line_key unique (revision_id, line_key);
create index po_lines_line_key on public.po_lines (line_key);

insert into public.app_settings (key, value, description) values
  ('over_receipt_tolerance_percent', '0'::jsonb, 'How far over the ordered quantity a line may be received, in percent')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create type public.receipt_kind as enum ('receipt', 'return');

create table public.goods_receipts (
  id uuid primary key default gen_random_uuid(),
  po_id uuid not null references public.purchase_orders(id),
  kind public.receipt_kind not null,
  seq int not null check (seq > 0),
  grn_number text not null unique,                       -- e.g. MCA-24-117-0001-R01, -RT01 for returns
  revision_id uuid not null references public.po_revisions(id),  -- approved revision received against
  received_on date not null,
  delivery_ref text check (delivery_ref is null or length(delivery_ref) <= 80),  -- packing slip, delivery ticket
  notes text check (notes is null or length(notes) <= 2000),
  reason text check (reason is null or length(reason) <= 2000),                  -- required for returns
  status text not null default 'posted' check (status in ('posted', 'voided')),
  voided_at timestamptz,
  voided_by uuid references public.profiles(id),
  void_reason text check (void_reason is null or length(void_reason) <= 2000),
  client_key uuid not null,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (created_by, client_key),
  unique (po_id, kind, seq),
  check (kind = 'receipt' or reason is not null),
  check ((status = 'voided') = (voided_at is not null))
);
create index goods_receipts_po on public.goods_receipts (po_id);

create table public.goods_receipt_lines (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null references public.goods_receipts(id) on delete cascade,
  line_key uuid not null,
  po_line_id uuid not null references public.po_lines(id),  -- the approved line at the time
  quantity numeric(14,4) not null check (quantity > 0),
  amount numeric(14,2) not null check (amount >= 0),         -- quantity's share of the line total
  condition_note text check (condition_note is null or length(condition_note) <= 500),
  unique (receipt_id, line_key)
);
create index goods_receipt_lines_key on public.goods_receipt_lines (line_key);

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
-- Quantity as short text for messages: 10.0000 -> 10, 2.5000 -> 2.5
create or replace function public.fmt_qty(p numeric) returns text
language sql immutable set search_path = public as $$
  select regexp_replace(to_char(coalesce(p, 0), 'FM999999999990.0000'), '\.?0+$', '')
$$;

-- Net quantity received per line key on a PO (posted receipts less posted returns).
create or replace function public.po_net_received(p_po uuid)
returns table (line_key uuid, net_qty numeric, net_amount numeric)
language sql stable security definer set search_path = public as $$
  select gl.line_key,
         sum(case when g.kind = 'receipt' then gl.quantity else -gl.quantity end),
         sum(case when g.kind = 'receipt' then gl.amount else -gl.amount end)
  from public.goods_receipt_lines gl
  join public.goods_receipts g on g.id = gl.receipt_id
  where g.po_id = p_po and g.status = 'posted'
  group by gl.line_key
$$;

-- Set a PO's status from what has been received against its approved revision.
create or replace function public.refresh_po_receipt_status(p_po uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  v_all boolean;
  v_any boolean;
  v_new public.po_status;
begin
  select * into po from public.purchase_orders where id = p_po;
  if po.status not in ('approved', 'issued', 'partially_received', 'received') then return; end if;
  select coalesce(bool_and(coalesce(n.net_qty, 0) >= l.quantity), false), coalesce(bool_or(coalesce(n.net_qty, 0) > 0), false)
  into v_all, v_any
  from public.po_revisions r
  join public.po_lines l on l.revision_id = r.id
  left join public.po_net_received(p_po) n on n.line_key = l.line_key
  where r.po_id = p_po and r.status = 'approved';
  v_new := case when v_all then 'received' when v_any then 'partially_received'
                when po.issued_at is not null then 'issued' else 'approved' end;
  if v_new <> po.status then
    update public.purchase_orders set status = v_new where id = p_po;
  end if;
end $$;

-- A revision may not order less of a line than has already been received, or drop it.
create or replace function public.check_lines_cover_received(p_revision uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_po uuid;
  bad record;
begin
  select po_id into v_po from public.po_revisions where id = p_revision;
  select n.net_qty, l.quantity, l.line_no, pl.description into bad
  from public.po_net_received(v_po) n
  left join public.po_lines l on l.revision_id = p_revision and l.line_key = n.line_key
  left join lateral (select description from public.po_lines x where x.line_key = n.line_key order by x.id limit 1) pl on true
  where n.net_qty > 0 and (l.id is null or l.quantity < n.net_qty)
  limit 1;
  if found then
    if bad.line_no is null then
      raise exception '"%" has goods received against it, so it can''t be removed', bad.description;
    end if;
    raise exception 'Line % quantity can''t be less than the % already received', bad.line_no, public.fmt_qty(bad.net_qty);
  end if;
end $$;

-- Check again when a revision is approved, since goods may arrive while it is in review,
-- then update the receiving status against the new quantities.
create or replace function public.po_revisions_receipt_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    perform public.check_lines_cover_received(new.id);
  end if;
  return new;
end $$;
create trigger po_revisions_receipt_guard before update of status on public.po_revisions
  for each row execute function public.po_revisions_receipt_guard();

create or replace function public.po_revisions_receipt_refresh() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' and new.revision_no > 0 then
    perform public.refresh_po_receipt_status(new.po_id);
  end if;
  return null;
end $$;
create trigger po_revisions_receipt_refresh after update of status on public.po_revisions
  for each row execute function public.po_revisions_receipt_refresh();

-- ---------------------------------------------------------------------------
-- PO lines now keep their line_key (same as before, plus line_key and the receipt check)
-- ---------------------------------------------------------------------------
create or replace function public.write_po_lines(p_revision uuid, p_lines jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  l jsonb;
  i int := 0;
  q numeric; pr numeric; dp numeric; tp numeric;
  g numeric; d numeric; n numeric; t numeric;
  v_cc uuid;
  v_key uuid;
  v_po uuid;
  v_known uuid[];
  v_used uuid[] := '{}';
  v_default_tax numeric := coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'default_tax_percent'), 0);
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'A PO needs at least one line item';
  end if;
  if jsonb_array_length(p_lines) > 500 then raise exception 'A PO can have at most 500 lines'; end if;
  select po_id into v_po from public.po_revisions where id = p_revision;
  -- Keys a line may carry: those already used on this PO. Anything else gets a new key.
  select coalesce(array_agg(distinct pl.line_key), '{}') into v_known
  from public.po_lines pl join public.po_revisions r on r.id = pl.revision_id where r.po_id = v_po;
  delete from public.po_lines where revision_id = p_revision;
  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    q  := public.parse_decimal(l -> 'quantity', 4, format('Line %s quantity', i));
    pr := public.parse_decimal(l -> 'unit_price', 4, format('Line %s unit price', i));
    dp := public.parse_decimal(l -> 'discount_percent', 4, format('Line %s discount', i), 0);
    tp := public.parse_decimal(l -> 'tax_percent', 4, format('Line %s tax', i), v_default_tax);
    if q <= 0 then raise exception 'Line % quantity must be more than zero', i; end if;
    if dp > 100 or tp > 100 then raise exception 'Line % percentages must be 100 or less', i; end if;
    v_cc := nullif(l ->> 'cost_code_id', '')::uuid;
    if v_cc is null or not exists (select 1 from public.cost_codes where id = v_cc and is_active) then
      raise exception 'Line % needs an active cost code', i;
    end if;
    v_key := case when (l ->> 'line_key') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (l ->> 'line_key')::uuid end;
    if v_key is null or not (v_key = any(v_known)) or v_key = any(v_used) then v_key := gen_random_uuid(); end if;
    v_used := v_used || v_key;
    g := round(q * pr, 2);
    d := round(g * dp / 100, 2);
    n := g - d;
    t := round(n * tp / 100, 2);
    insert into public.po_lines (revision_id, line_no, line_key, item_code, description, quantity, unit, unit_price,
      discount_percent, tax_percent, cost_code_id, gross_amount, discount_amount, net_amount, tax_amount, line_total)
    values (p_revision, i, v_key, nullif(trim(l ->> 'item_code'), ''), trim(coalesce(l ->> 'description', '')), q,
      upper(coalesce(nullif(trim(l ->> 'unit'), ''), 'EA')), pr, dp, tp, v_cc, g, d, n, t, n + t);
  end loop;
  perform public.check_lines_cover_received(p_revision);
  update public.po_revisions r set
    subtotal = s.g, discount_total = s.d, tax_total = s.t,
    grand_total = s.g - s.d + s.t + r.freight + r.additional_charges
  from (select coalesce(sum(gross_amount), 0) g, coalesce(sum(discount_amount), 0) d, coalesce(sum(tax_amount), 0) t
        from public.po_lines where revision_id = p_revision) s
  where r.id = p_revision;
end $$;

-- Same as before, plus copying line_key.
create or replace function public.start_po_revision(p_po uuid, p_change_reason text) returns int
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  cur public.po_revisions;
  v_new uuid;
  v_no int;
begin
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'PO not found'; end if;
  perform public.require_permission('po.revise', po.project_id);
  if po.status not in ('approved', 'issued', 'partially_received', 'received') then
    raise exception 'Only approved or issued POs can be revised';
  end if;
  if coalesce(trim(p_change_reason), '') = '' then raise exception 'Give a reason for the revision'; end if;
  if exists (select 1 from public.po_revisions where po_id = p_po and status in ('draft', 'under_review', 'revision_requested')) then
    raise exception 'This PO already has a revision in progress';
  end if;
  select * into cur from public.po_revisions where po_id = p_po and status = 'approved';
  select max(revision_no) + 1 into v_no from public.po_revisions where po_id = p_po;
  insert into public.po_revisions (po_id, revision_no, description, po_date, required_date, payment_terms,
    delivery_instructions, ship_to, vendor_contact_name, vendor_phone, vendor_email, request_date, request_reason,
    change_reason, freight, freight_cost_code_id, additional_charges, additional_charges_note, additional_cost_code_id,
    subtotal, discount_total, tax_total, grand_total, created_by)
  select po_id, v_no, description, current_date, required_date, payment_terms, delivery_instructions, ship_to,
    vendor_contact_name, vendor_phone, vendor_email, request_date, request_reason, trim(p_change_reason), freight,
    freight_cost_code_id, additional_charges, additional_charges_note, additional_cost_code_id,
    subtotal, discount_total, tax_total, grand_total, auth.uid()
  from public.po_revisions where id = cur.id
  returning id into v_new;
  insert into public.po_lines (revision_id, line_no, line_key, item_code, description, quantity, unit, unit_price,
    discount_percent, tax_percent, cost_code_id, gross_amount, discount_amount, net_amount, tax_amount, line_total)
  select v_new, line_no, line_key, item_code, description, quantity, unit, unit_price, discount_percent, tax_percent,
    cost_code_id, gross_amount, discount_amount, net_amount, tax_amount, line_total
  from public.po_lines where revision_id = cur.id;
  perform public.log_audit('revise', 'purchase_order', p_po, po.project_id,
    format('Started revision %s of %s', v_no, po.po_number), jsonb_build_object('reason', trim(p_change_reason)));
  return v_no;
end $$;

-- ---------------------------------------------------------------------------
-- API
-- ---------------------------------------------------------------------------
-- Record a delivery (kind 'receipt') or a return to the vendor (kind 'return').
-- p_lines: [{line_key, quantity, condition_note}], only lines with a quantity.
create or replace function public.record_goods_receipt(p_client_key uuid, p_po uuid, p_kind public.receipt_kind,
  p_received_on date, p_delivery_ref text, p_notes text, p_reason text, p_lines jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  r public.po_revisions;
  v_existing public.goods_receipts;
  v_today date := (now() at time zone coalesce((select value #>> '{}' from public.app_settings where key = 'timezone'), 'UTC'))::date;
  v_tol numeric := coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'over_receipt_tolerance_percent'), 0);
  v_seq int;
  v_no text;
  v_id uuid;
  l jsonb;
  i int := 0;
  v_key uuid;
  v_qty numeric;
  v_line public.po_lines;
  v_net numeric;
  v_used uuid[] := '{}';
begin
  if p_client_key is null then raise exception 'client_key is required'; end if;
  select * into v_existing from public.goods_receipts where created_by = auth.uid() and client_key = p_client_key;
  if found then return jsonb_build_object('id', v_existing.id, 'grn_number', v_existing.grn_number, 'created', false); end if;

  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'PO not found'; end if;
  perform public.require_permission(case when p_kind = 'return' then 'grn.return' else 'grn.create' end, po.project_id);
  if p_kind = 'receipt' and po.status not in ('approved', 'issued', 'partially_received') then
    raise exception 'Goods can only be received on an approved or issued PO that is not fully received';
  end if;
  if p_kind = 'return' and po.status not in ('approved', 'issued', 'partially_received', 'received') then
    raise exception 'Returns can only be recorded on an open PO';
  end if;
  if p_received_on is null then raise exception 'Enter the date'; end if;
  if p_received_on > v_today then raise exception 'The date can''t be in the future'; end if;
  if p_received_on < po.created_at::date then raise exception 'The date can''t be before the PO was created'; end if;
  if p_kind = 'return' and coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for the return'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Enter a quantity on at least one line';
  end if;

  select * into r from public.po_revisions where po_id = p_po and status = 'approved';
  if not found then raise exception 'This PO has no approved revision'; end if;

  select coalesce(max(seq), 0) + 1 into v_seq from public.goods_receipts where po_id = p_po and kind = p_kind;
  v_no := po.po_number || case when p_kind = 'return' then '-RT' else '-R' end || lpad(v_seq::text, 2, '0');
  insert into public.goods_receipts (po_id, kind, seq, grn_number, revision_id, received_on, delivery_ref, notes, reason,
    client_key, created_by)
  values (p_po, p_kind, v_seq, v_no, r.id, p_received_on, nullif(trim(p_delivery_ref), ''), nullif(trim(p_notes), ''),
    nullif(trim(p_reason), ''), p_client_key, auth.uid())
  returning id into v_id;

  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    v_key := case when (l ->> 'line_key') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (l ->> 'line_key')::uuid end;
    select * into v_line from public.po_lines where revision_id = r.id and line_key = v_key;
    if not found then raise exception 'Entry % is not a line on the approved PO. Reload and try again.', i; end if;
    if v_key = any(v_used) then raise exception 'Line % is listed twice', v_line.line_no; end if;
    v_used := v_used || v_key;
    v_qty := public.parse_decimal(l -> 'quantity', 4, format('Line %s quantity', v_line.line_no));
    if v_qty <= 0 then raise exception 'Line % quantity must be more than zero', v_line.line_no; end if;
    select coalesce(sum(case when g.kind = 'receipt' then gl.quantity else -gl.quantity end), 0) into v_net
    from public.goods_receipt_lines gl join public.goods_receipts g on g.id = gl.receipt_id
    where g.po_id = p_po and g.status = 'posted' and gl.line_key = v_key and g.id <> v_id;
    if p_kind = 'receipt' and v_net + v_qty > v_line.quantity * (1 + v_tol / 100) then
      raise exception 'Line % would be over-received: % ordered, % already received', v_line.line_no,
        public.fmt_qty(v_line.quantity),
        public.fmt_qty(v_net);
    end if;
    if p_kind = 'return' and v_qty > v_net then
      raise exception 'Line % can''t return more than the % received', v_line.line_no,
        public.fmt_qty(v_net);
    end if;
    insert into public.goods_receipt_lines (receipt_id, line_key, po_line_id, quantity, amount, condition_note)
    values (v_id, v_key, v_line.id, v_qty, round(v_qty * v_line.line_total / v_line.quantity, 2),
      nullif(trim(l ->> 'condition_note'), ''));
  end loop;

  perform public.refresh_po_receipt_status(p_po);
  perform public.log_audit(case when p_kind = 'return' then 'return' else 'receive' end, 'purchase_order', p_po, po.project_id,
    format('%s %s', case when p_kind = 'return' then 'Recorded return' else 'Received goods' end, v_no),
    jsonb_build_object('receipt_id', v_id, 'lines', i, 'received_on', p_received_on, 'delivery_ref', nullif(trim(p_delivery_ref), ''),
      'reason', nullif(trim(p_reason), '')));
  if po.requested_by <> auth.uid() then
    perform public.notify(po.requested_by, 'po_' || p_kind::text,
      format('%s: %s', v_no, case when p_kind = 'return' then 'goods returned to vendor' else 'goods received' end),
      null, '/purchase-orders/' || po.id, 'purchase_order', po.id, 'grn:' || v_id, false);
  end if;
  return jsonb_build_object('id', v_id, 'grn_number', v_no, 'created', true);
end $$;

-- Void a receipt or return entered in error. The record stays, marked voided.
create or replace function public.void_goods_receipt(p_receipt uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  g public.goods_receipts;
  po public.purchase_orders;
  bad record;
begin
  select * into g from public.goods_receipts where id = p_receipt;
  if not found then raise exception 'Receipt not found'; end if;
  select * into po from public.purchase_orders where id = g.po_id for update;
  select * into g from public.goods_receipts where id = p_receipt for update;
  perform public.require_permission(case when g.kind = 'return' then 'grn.return' else 'grn.create' end, po.project_id);
  if g.created_by <> auth.uid() and not public.is_company_wide() and po.project_manager_id is distinct from auth.uid() then
    raise exception 'Only the person who recorded it, the project manager or a company-wide role can void it' using errcode = '42501';
  end if;
  if g.status <> 'posted' then raise exception 'This is already voided'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for voiding'; end if;
  if po.status in ('closed', 'voided') then raise exception 'The PO is %, so its receipts can''t change', po.status; end if;
  update public.goods_receipts set status = 'voided', voided_at = now(), voided_by = auth.uid(), void_reason = trim(p_reason)
  where id = p_receipt;
  -- Voiding a receipt must not leave more returned than received.
  select n.line_key into bad from public.po_net_received(g.po_id) n where n.net_qty < 0 limit 1;
  if found then raise exception 'Void the returns recorded against these goods first'; end if;
  perform public.refresh_po_receipt_status(g.po_id);
  perform public.log_audit('void_receipt', 'purchase_order', g.po_id, po.project_id, 'Voided ' || g.grn_number,
    jsonb_build_object('receipt_id', g.id, 'reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------------
-- Read model
-- ---------------------------------------------------------------------------
-- Ordered against received, per line of the approved revision.
create view public.po_receiving with (security_invoker = true) as
select po.id as po_id, l.id as po_line_id, l.line_key, l.line_no, l.item_code, l.description, l.unit,
       l.quantity as ordered_qty, l.line_total,
       coalesce(sum(gl.quantity) filter (where g.kind = 'receipt'), 0) as received_qty,
       coalesce(sum(gl.quantity) filter (where g.kind = 'return'), 0) as returned_qty,
       coalesce(sum(gl.quantity) filter (where g.kind = 'receipt'), 0)
         - coalesce(sum(gl.quantity) filter (where g.kind = 'return'), 0) as net_qty,
       greatest(l.quantity - coalesce(sum(gl.quantity) filter (where g.kind = 'receipt'), 0)
         + coalesce(sum(gl.quantity) filter (where g.kind = 'return'), 0), 0) as remaining_qty,
       coalesce(sum(gl.amount) filter (where g.kind = 'receipt'), 0)
         - coalesce(sum(gl.amount) filter (where g.kind = 'return'), 0) as received_amount
from public.purchase_orders po
join public.po_revisions r on r.po_id = po.id and r.status = 'approved'
join public.po_lines l on l.revision_id = r.id
left join public.goods_receipt_lines gl on gl.line_key = l.line_key
left join public.goods_receipts g on g.id = gl.receipt_id and g.po_id = po.id and g.status = 'posted'
group by po.id, l.id;

-- po_summary gains received_amount (columns appended, so dependent views keep working).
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
                 where g.po_id = po.id and g.status = 'posted'), 0) as received_amount
from public.purchase_orders po
join public.projects p on p.id = po.project_id
join public.vendors v on v.id = po.vendor_id
left join public.po_revisions r0 on r0.po_id = po.id and r0.revision_no = 0
left join public.po_revisions appr on appr.po_id = po.id and appr.status = 'approved'
left join public.po_revisions open_r on open_r.po_id = po.id and open_r.status in ('draft', 'under_review', 'revision_requested');

-- po_actions gains receive and return.
create or replace function public.po_actions(p_po uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  po public.purchase_orders;
  v_open public.po_revisions;
  v_step uuid;
  v_has_net boolean;
begin
  select * into po from public.purchase_orders where id = p_po;
  if not found or not public.can_view_project(po.project_id) then return '{}'::jsonb; end if;
  select * into v_open from public.po_revisions where po_id = p_po and status in ('draft', 'under_review', 'revision_requested');
  if v_open.status = 'under_review' then
    select id into v_step from public.po_approval_steps
    where revision_id = v_open.id and round = v_open.approval_round and status = 'pending' order by level limit 1;
  end if;
  select exists (select 1 from public.po_net_received(p_po) where net_qty > 0) into v_has_net;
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
            and not v_has_net and public.has_permission('po.void', po.project_id),
    'close', po.status in ('approved', 'issued', 'partially_received', 'received') and v_open.id is null
             and public.has_permission('po.close', po.project_id),
    'receive', po.status in ('approved', 'issued', 'partially_received') and public.has_permission('grn.create', po.project_id),
    'return', po.status in ('approved', 'issued', 'partially_received', 'received') and v_has_net
              and public.has_permission('grn.return', po.project_id));
end $$;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
alter table public.goods_receipts enable row level security;
alter table public.goods_receipt_lines enable row level security;
create policy goods_receipts_read on public.goods_receipts for select to authenticated
  using (exists (select 1 from public.purchase_orders po where po.id = po_id and public.can_view_project(po.project_id)));
create policy goods_receipt_lines_read on public.goods_receipt_lines for select to authenticated
  using (exists (select 1 from public.goods_receipts g join public.purchase_orders po on po.id = g.po_id
                 where g.id = receipt_id and public.can_view_project(po.project_id)));

revoke all on public.goods_receipts, public.goods_receipt_lines, public.po_receiving, public.po_summary from anon, authenticated;
grant select on public.goods_receipts, public.goods_receipt_lines, public.po_receiving, public.po_summary to authenticated;

revoke all on function public.fmt_qty(numeric), public.po_net_received(uuid), public.refresh_po_receipt_status(uuid),
  public.check_lines_cover_received(uuid), public.po_revisions_receipt_guard(), public.po_revisions_receipt_refresh(),
  public.write_po_lines(uuid, jsonb), public.start_po_revision(uuid, text),
  public.record_goods_receipt(uuid, uuid, public.receipt_kind, date, text, text, text, jsonb),
  public.void_goods_receipt(uuid, text), public.po_actions(uuid)
  from public, anon, authenticated;
grant execute on function public.start_po_revision(uuid, text),
  public.record_goods_receipt(uuid, uuid, public.receipt_kind, date, text, text, text, jsonb),
  public.void_goods_receipt(uuid, text), public.po_actions(uuid)
  to authenticated;
