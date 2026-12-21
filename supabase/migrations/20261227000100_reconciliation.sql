-- MCA Procurement: reconciliation.
-- Compares commitment, receiving, invoices and payments on each PO and records what
-- doesn't line up as a reconciliation item. Items open and clear on their own as the
-- records change. An open item needs someone with reconcile.resolve to accept it with a
-- reason, and a PO can't be closed while it has open items. Nothing here edits a PO,
-- receipt, invoice or payment.
--
-- Checks, per PO:
--   billed_not_received  a line billed (invoices less credits) past what was received
--   billed_over_ordered  a line billed past the ordered quantity (a revision can cut it later)
--   over_committed       invoices less credits past the approved total
--   vendor_credit        paid past invoiced, so the vendor owes us (a credit note after payment)

insert into public.app_settings (key, value, description) values
  ('reconcile_tolerance_amount', '0'::jsonb, 'Differences up to this many dollars are not reconciliation items'),
  ('reconcile_tolerance_percent', '0'::jsonb, 'Differences up to this percent of the line or PO are not reconciliation items')
on conflict (key) do nothing;

create type public.recon_status as enum ('open', 'resolved', 'cleared');

create table public.reconciliation_items (
  id uuid primary key default gen_random_uuid(),
  po_id uuid not null references public.purchase_orders(id),
  project_id uuid not null references public.projects(id),
  vendor_id uuid not null references public.vendors(id),
  kind text not null check (kind in ('billed_not_received', 'billed_over_ordered', 'over_committed', 'vendor_credit')),
  line_key uuid,
  line_no int,
  amount numeric(14,2) not null check (amount > 0),
  message text not null,
  status public.recon_status not null default 'open',
  opened_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_by uuid references public.profiles(id),
  resolved_at timestamptz,
  resolution text check (resolution is null or length(resolution) <= 2000),
  cleared_at timestamptz
);
create unique index reconciliation_items_open on public.reconciliation_items
  (po_id, kind, coalesce(line_key, '00000000-0000-0000-0000-000000000000'::uuid)) where status = 'open';
create index reconciliation_items_status on public.reconciliation_items (status, project_id);

-- ---------------------------------------------------------------------------
-- The check
-- ---------------------------------------------------------------------------
-- What doesn't line up on a PO right now, after tolerance.
create or replace function public.po_mismatches(p_po uuid)
returns table (kind text, line_key uuid, line_no int, amount numeric, message text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_amt numeric := coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'reconcile_tolerance_amount'), 0);
  v_pct numeric := coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'reconcile_tolerance_percent'), 0);
  po public.purchase_orders;
  v_inv numeric;
  v_paid numeric;
begin
  select * into po from public.purchase_orders where id = p_po;
  if not found or po.status not in ('approved', 'issued', 'partially_received', 'received', 'closed') then return; end if;

  return query
  with l as (
    select pl.line_key, pl.line_no, pl.quantity, pl.line_total,
           coalesce((select sum(x.net_qty) from public.po_net_received(p_po) x where x.line_key = pl.line_key), 0) recv,
           coalesce((select sum(b.net_qty) from public.po_net_billed(p_po) b where b.line_key = pl.line_key), 0) billed
    from public.po_revisions r join public.po_lines pl on pl.revision_id = r.id
    where r.po_id = p_po and r.status = 'approved'
  ), d as (
    select 'billed_not_received'::text k, l.line_key, l.line_no, round((l.billed - l.recv) * l.line_total / l.quantity, 2) a,
           format('Line %s: %s billed, %s received', l.line_no, public.fmt_qty(l.billed), public.fmt_qty(l.recv)) m, l.line_total
    from l where l.billed > l.recv
    union all
    select 'billed_over_ordered', l.line_key, l.line_no, round((l.billed - l.quantity) * l.line_total / l.quantity, 2),
           format('Line %s: %s billed, %s ordered', l.line_no, public.fmt_qty(l.billed), public.fmt_qty(l.quantity)), l.line_total
    from l where l.billed > l.quantity
  )
  select d.k, d.line_key, d.line_no, d.a, d.m from d
  where d.a > greatest(v_amt, round(d.line_total * v_pct / 100, 2));

  select coalesce(sum(case when kind = 'invoice' then total else -total end), 0) into v_inv
  from public.vendor_invoices where po_id = p_po and public.invoice_counts(status);
  select coalesce(sum(case when i.kind = 'invoice' then pa.amount else -pa.amount end), 0) into v_paid
  from public.vendor_invoices i join public.payment_applications pa on pa.invoice_id = i.id
  join public.payments pm on pm.id = pa.payment_id and pm.status = 'posted'
  where i.po_id = p_po;

  if v_inv - po.approved_total > greatest(v_amt, round(po.approved_total * v_pct / 100, 2)) then
    return query select 'over_committed'::text, null::uuid, null::int, v_inv - po.approved_total,
      format('Invoiced $%s, approved total $%s', to_char(v_inv, 'FM999,999,999,990.00'), to_char(po.approved_total, 'FM999,999,999,990.00'));
  end if;
  if v_paid - v_inv > v_amt then
    return query select 'vendor_credit'::text, null::uuid, null::int, v_paid - v_inv,
      format('Paid $%s, invoiced $%s. The vendor owes $%s back or as credit', to_char(v_paid, 'FM999,999,999,990.00'),
             to_char(v_inv, 'FM999,999,999,990.00'), to_char(v_paid - v_inv, 'FM999,999,999,990.00'));
  end if;
end $$;

-- Bring a PO's items up to date: open new ones, update amounts, clear what has gone away.
-- An item accepted earlier stays accepted while the difference is no bigger than it was.
create or replace function public.reconcile_po(p_po uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  m record;
  v_open public.reconciliation_items;
  v_accepted numeric;
  v_keep uuid[] := '{}';
  v_id uuid;
  u uuid;
begin
  select * into po from public.purchase_orders where id = p_po;
  if not found then return; end if;
  for m in select * from public.po_mismatches(p_po) loop
    select * into v_open from public.reconciliation_items
    where po_id = p_po and kind = m.kind and line_key is not distinct from m.line_key and status = 'open';
    if found then
      if v_open.amount <> m.amount or v_open.message <> m.message then
        update public.reconciliation_items set amount = m.amount, message = m.message, updated_at = now() where id = v_open.id;
      end if;
      v_keep := v_keep || v_open.id;
      continue;
    end if;
    select max(amount) into v_accepted from public.reconciliation_items
    where po_id = p_po and kind = m.kind and line_key is not distinct from m.line_key and status = 'resolved';
    if v_accepted is not null and m.amount <= v_accepted then continue; end if;
    insert into public.reconciliation_items (po_id, project_id, vendor_id, kind, line_key, line_no, amount, message)
    values (p_po, po.project_id, po.vendor_id, m.kind, m.line_key, m.line_no, m.amount, m.message)
    returning id into v_id;
    v_keep := v_keep || v_id;
    for u in select x from public.permission_holders('reconcile.resolve', po.project_id) x loop
      perform public.notify(u, 'reconciliation', format('%s needs reconciling', po.po_number), m.message,
        '/reconciliation', 'reconciliation_item', v_id, 'recon:' || v_id, false);
    end loop;
  end loop;
  update public.reconciliation_items set status = 'cleared', cleared_at = now(), updated_at = now()
  where po_id = p_po and status = 'open' and not (id = any(v_keep));
end $$;

-- Run the check when the records it reads change. Deferred to the end of the transaction,
-- so a receipt or invoice is checked with all its lines in place.
create or replace function public.reconcile_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'purchase_orders' then
    perform public.reconcile_po(new.id);
  elsif tg_table_name in ('goods_receipts', 'vendor_invoices') then
    perform public.reconcile_po(new.po_id);
  elsif tg_table_name = 'payments' then
    perform public.reconcile_po(x.po_id) from (select distinct i.po_id from public.payment_applications pa
      join public.vendor_invoices i on i.id = pa.invoice_id where pa.payment_id = new.id) x;
  end if;
  return null;
end $$;
create constraint trigger goods_receipts_reconcile after insert or update on public.goods_receipts
  deferrable initially deferred for each row execute function public.reconcile_trigger();
create constraint trigger vendor_invoices_reconcile after insert or update on public.vendor_invoices
  deferrable initially deferred for each row execute function public.reconcile_trigger();
create constraint trigger payments_reconcile after insert or update on public.payments
  deferrable initially deferred for each row execute function public.reconcile_trigger();
create constraint trigger purchase_orders_reconcile after update of approved_total, approved_revision_no on public.purchase_orders
  deferrable initially deferred for each row execute function public.reconcile_trigger();

-- A PO can't be closed while it has open items.
create or replace function public.purchase_orders_close_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'closed' and old.status <> 'closed'
     and exists (select 1 from public.reconciliation_items where po_id = new.id and status = 'open') then
    raise exception 'Resolve the open reconciliation items on % first', new.po_number;
  end if;
  return new;
end $$;
create trigger purchase_orders_close_guard before update of status on public.purchase_orders
  for each row execute function public.purchase_orders_close_guard();

-- Existing POs get checked once now.
select public.reconcile_po(id) from public.purchase_orders;

-- ---------------------------------------------------------------------------
-- Write API
-- ---------------------------------------------------------------------------
create or replace function public.resolve_reconciliation_item(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  it public.reconciliation_items;
  po public.purchase_orders;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into it from public.reconciliation_items where id = p_id for update;
  if not found or not public.can_view_project(it.project_id) then raise exception 'Item not found'; end if;
  perform public.require_permission('reconcile.resolve', it.project_id);
  if it.status <> 'open' then raise exception 'This item is already %', it.status; end if;
  if length(coalesce(trim(p_reason), '')) < 2 then raise exception 'Give a reason for accepting the difference'; end if;
  if length(p_reason) > 2000 then raise exception 'The reason is too long'; end if;
  update public.reconciliation_items set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(),
    resolution = trim(p_reason), updated_at = now() where id = p_id;
  select * into po from public.purchase_orders where id = it.po_id;
  perform public.log_audit('reconcile_resolve', 'purchase_order', it.po_id, it.project_id,
    format('Accepted a difference on %s: %s', po.po_number, it.message),
    jsonb_build_object('item_id', p_id, 'kind', it.kind, 'amount', it.amount, 'reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------------
-- Read model
-- ---------------------------------------------------------------------------
-- The four figures per PO, what is received but not yet billed, what is still owed, and
-- whether the PO is ready to close.
create view public.po_reconciliation with (security_invoker = true) as
select s.id as po_id, s.po_number, s.project_id, s.job_number, s.vendor_id, s.vendor_name, s.status,
       s.committed_amount, s.received_amount, s.invoiced_amount, s.paid_amount, s.on_hold_amount,
       greatest(s.received_amount - coalesce(b.billed_lines, 0), 0) as unbilled_amount,
       s.invoiced_amount - s.paid_amount as open_amount,
       coalesce(o.open_items, 0) as open_items,
       s.status = 'received' and coalesce(o.open_items, 0) = 0 and s.on_hold_amount = 0
         and s.invoiced_amount = s.paid_amount and s.received_amount - coalesce(b.billed_lines, 0) <= 0 as ready_to_close
from public.po_summary s
left join lateral (
  select sum(case when i.kind = 'invoice' then il.line_total else -il.line_total end) billed_lines
  from public.vendor_invoices i join public.vendor_invoice_lines il on il.invoice_id = i.id
  where i.po_id = s.id and public.invoice_counts(i.status)) b on true
left join lateral (
  select count(*) open_items from public.reconciliation_items r where r.po_id = s.id and r.status = 'open') o on true
where s.status in ('approved', 'issued', 'partially_received', 'received', 'closed');

-- Per vendor: invoiced less paid must equal the open parts of each document, to the cent.
create view public.vendor_balances with (security_invoker = true) as
select v.id as vendor_id, v.name as vendor_name,
       coalesce(x.invoiced, 0) as invoiced_amount, coalesce(x.paid, 0) as paid_amount,
       coalesce(x.invoiced, 0) - coalesce(x.paid, 0) as balance,
       coalesce(x.open_parts, 0) as open_parts,
       coalesce(x.invoiced, 0) - coalesce(x.paid, 0) = coalesce(x.open_parts, 0) as balanced
from public.vendors v
join (
  select i.vendor_id,
         sum(case when i.kind = 'invoice' then i.total else -i.total end) invoiced,
         sum(case when i.kind = 'invoice' then b.paid_amount + b.retainage_released else -b.credit_used end) paid,
         sum(case when i.status = 'on_hold' then i.total
                  when i.kind = 'invoice' then b.open_payable + b.open_retainage
                  else -b.credit_open end) open_parts
  from public.vendor_invoices i join public.invoice_balances b on b.invoice_id = i.id
  where public.invoice_counts(i.status)
  group by i.vendor_id) x on x.vendor_id = v.id;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
alter table public.reconciliation_items enable row level security;
create policy reconciliation_items_read on public.reconciliation_items for select to authenticated
  using (public.can_view_project(project_id)
         and (public.has_permission('finance.view', project_id) or public.has_permission('reconcile.resolve', project_id)));

revoke all on public.reconciliation_items, public.po_reconciliation, public.vendor_balances from anon, authenticated;
grant select on public.reconciliation_items, public.po_reconciliation, public.vendor_balances to authenticated;

revoke all on function public.po_mismatches(uuid), public.reconcile_po(uuid), public.reconcile_trigger(),
  public.purchase_orders_close_guard(), public.resolve_reconciliation_item(uuid, text)
  from public, anon, authenticated;
grant execute on function public.resolve_reconciliation_item(uuid, text) to authenticated;
