-- MCA Procurement: reporting.
-- Read-only report functions over the same records the rest of the app uses, so every figure
-- adds up from rows a user can open: POs, receipts, invoices and payments. Each report covers
-- only projects where the caller has finance.view. Each call counts against a per-user limit.
-- Exporting a report to CSV needs report.export and is written to the audit log.
--
-- The four figures, as everywhere else:
--   committed  approved total of POs that are approved, issued, received or closed
--   received   value of goods received less returns (posted receipts)
--   invoiced   invoices less credit notes, on hold or approved
--   paid       payments applied to invoices less credits used (posted payments)

insert into public.app_settings (key, value, description) values
  ('report_calls_per_minute', '60'::jsonb, 'How many report requests one person can make in a minute')
on conflict (key) do nothing;

create table public.report_runs (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  report text not null,
  ran_at timestamptz not null default now()
);
create index report_runs_user on public.report_runs (user_id, ran_at);
alter table public.report_runs enable row level security; -- no policies: nobody reads it through the API

-- Every report starts here: signed in, active, has finance.view somewhere, and within the limit.
create or replace function public.report_guard(p_report text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_limit int := coalesce((select (value #>> '{}')::int from public.app_settings where key = 'report_calls_per_minute'), 60);
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  perform public.require_permission('finance.view');
  delete from public.report_runs where user_id = auth.uid() and ran_at < now() - interval '1 hour';
  if (select count(*) from public.report_runs where user_id = auth.uid() and ran_at > now() - interval '1 minute') >= v_limit then
    raise exception 'Too many report requests. Wait a minute and try again.' using errcode = '54000';
  end if;
  insert into public.report_runs (user_id, report) values (auth.uid(), p_report);
end $$;

-- Projects whose money the caller may see.
create or replace function public.report_projects_visible() returns setof uuid
language sql stable security definer set search_path = public as $$
  select p.id from public.projects p where public.can_view_project(p.id) and public.has_permission('finance.view', p.id)
$$;

create or replace function public.company_today() returns date
language sql stable set search_path = public as $$
  select (now() at time zone coalesce((select value #>> '{}' from public.app_settings where key = 'timezone'), 'UTC'))::date
$$;

create or replace function public.report_check_dates(p_from date, p_to date) returns void
language plpgsql immutable as $$
begin
  if p_from is not null and p_to is not null and p_from > p_to then raise exception 'The start date is after the end date'; end if;
  if p_from is not null and p_to is not null and p_to - p_from > 3660 then raise exception 'Pick a range of 10 years or less'; end if;
end $$;

-- ---------------------------------------------------------------------------
-- Projects
-- ---------------------------------------------------------------------------
create or replace function public.report_projects()
returns table (project_id uuid, job_number text, name text, status text, contract_value numeric, budget_amount numeric,
  budget_locked boolean, committed_amount numeric, pending_amount numeric, received_amount numeric, invoiced_amount numeric,
  paid_amount numeric, balance_amount numeric, retainage_held numeric, budget_remaining numeric, contract_uncommitted numeric, po_count bigint)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.report_guard('projects');
  return query
  select p.id, p.job_number, p.name, p.status::text, p.contract_value,
         b.budget, p.budget_locked_at is not null,
         s.committed_amount, s.pending_amount, s.received_amount, s.invoiced_amount, s.paid_amount,
         s.invoiced_amount - s.paid_amount,
         coalesce((select sum(ib.open_retainage) from public.invoice_balances ib where ib.project_id = p.id and ib.kind = 'invoice'), 0),
         case when b.budget is null then null else b.budget - s.committed_amount end,
         p.contract_value - s.committed_amount,
         s.po_count
  from public.projects p
  join public.project_summary s on s.id = p.id
  left join lateral (select nullif(sum(x.budget_amount), 0) budget from public.project_budget_position(p.id) x) b on true
  where p.id in (select public.report_projects_visible())
  order by p.job_number;
end $$;

-- ---------------------------------------------------------------------------
-- Vendors
-- ---------------------------------------------------------------------------
create or replace function public.report_vendors(p_project uuid default null)
returns table (vendor_id uuid, vendor_code text, vendor_name text, po_count bigint, committed_amount numeric, received_amount numeric,
  invoiced_amount numeric, on_hold_amount numeric, paid_amount numeric, balance_amount numeric, open_retainage numeric, credit_open numeric)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.report_guard('vendors');
  return query
  with s as (
    select * from public.po_summary x
    where x.project_id in (select public.report_projects_visible()) and (p_project is null or x.project_id = p_project)
      and x.status not in ('draft', 'under_review', 'rejected', 'voided')
  ), ib as (
    select b.vendor_id,
           sum(case when b.kind = 'invoice' then b.open_retainage else 0 end) ret,
           sum(case when b.kind = 'credit_note' then b.credit_open else 0 end) cr
    from public.invoice_balances b
    where b.project_id in (select public.report_projects_visible()) and (p_project is null or b.project_id = p_project)
      and public.invoice_counts(b.status)
    group by b.vendor_id
  )
  select v.id, v.vendor_code, v.name, count(s.id), coalesce(sum(s.committed_amount), 0), coalesce(sum(s.received_amount), 0),
         coalesce(sum(s.invoiced_amount), 0), coalesce(sum(s.on_hold_amount), 0), coalesce(sum(s.paid_amount), 0),
         coalesce(sum(s.invoiced_amount), 0) - coalesce(sum(s.paid_amount), 0),
         coalesce(max(ib.ret), 0), coalesce(max(ib.cr), 0)
  from public.vendors v
  join s on s.vendor_id = v.id
  left join ib on ib.vendor_id = v.id
  group by v.id, v.vendor_code, v.name
  order by coalesce(sum(s.committed_amount), 0) desc, v.name;
end $$;

-- ---------------------------------------------------------------------------
-- Cost codes: budget against the four figures, one project or all of them
-- ---------------------------------------------------------------------------
create or replace function public.report_cost_codes(p_project uuid default null)
returns table (cost_code_id uuid, code text, name text, budget_amount numeric, committed_amount numeric, pending_amount numeric,
  received_amount numeric, invoiced_amount numeric, unbudgeted_committed numeric, remaining_amount numeric, used_percent numeric)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.report_guard('cost_codes');
  if p_project is not null and p_project not in (select public.report_projects_visible()) then raise exception 'Project not found'; end if;
  -- Remaining and percent used count only projects that have a budget. Spending on a project
  -- with no budget at all is shown on its own, so it doesn't make a budgeted code look overspent.
  return query
  with x as (
    select pv.id pid, b.*, sum(b.budget_amount) over (partition by pv.id) project_budget
    from public.report_projects_visible() pv(id)
    cross join lateral public.project_budget_position(pv.id) b
    where p_project is null or pv.id = p_project
  )
  select c.id, c.code, c.name, sum(x.budget_amount), sum(x.committed_amount), sum(x.pending_amount),
         sum(x.received_amount), sum(x.invoiced_amount),
         coalesce(sum(x.committed_amount) filter (where x.project_budget = 0), 0),
         sum(x.budget_amount) - coalesce(sum(x.committed_amount) filter (where x.project_budget > 0), 0),
         case when sum(x.budget_amount) > 0
              then round(coalesce(sum(x.committed_amount) filter (where x.project_budget > 0), 0) / sum(x.budget_amount) * 100, 1) end
  from x join public.cost_codes c on c.id = x.cost_code_id
  group by c.id, c.code, c.name, c.sort_order
  having sum(x.budget_amount) <> 0 or sum(x.committed_amount) <> 0 or sum(x.pending_amount) <> 0 or sum(x.invoiced_amount) <> 0
  order by c.sort_order, c.code;
end $$;

-- ---------------------------------------------------------------------------
-- PO register
-- ---------------------------------------------------------------------------
create or replace function public.report_po_register(p_from date default null, p_to date default null, p_project uuid default null,
  p_vendor uuid default null, p_status text default null)
returns table (po_id uuid, po_number text, project_id uuid, job_number text, vendor_id uuid, vendor_name text, status text,
  po_date date, issued_on date, description text, requested_by text, revision_no int, committed_amount numeric, pending_amount numeric,
  received_amount numeric, invoiced_amount numeric, paid_amount numeric, balance_amount numeric)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.report_guard('po_register');
  perform public.report_check_dates(p_from, p_to);
  if p_status is not null and p_status not in ('draft', 'under_review', 'approved', 'issued', 'partially_received', 'received', 'closed', 'rejected', 'voided', 'open') then
    raise exception 'Unknown status %', p_status;
  end if;
  return query
  select s.id, s.po_number, s.project_id, s.job_number, s.vendor_id, s.vendor_name, s.status::text, r0.po_date,
         (po.issued_at at time zone coalesce((select value #>> '{}' from public.app_settings where key = 'timezone'), 'UTC'))::date,
         s.description, (select coalesce(pr.full_name, pr.email) from public.profiles pr where pr.id = s.requested_by),
         s.approved_revision_no, s.committed_amount, s.pending_amount, s.received_amount, s.invoiced_amount, s.paid_amount,
         s.invoiced_amount - s.paid_amount
  from public.po_summary s
  join public.purchase_orders po on po.id = s.id
  left join public.po_revisions r0 on r0.po_id = s.id and r0.revision_no = 0
  where s.project_id in (select public.report_projects_visible())
    and (p_project is null or s.project_id = p_project)
    and (p_vendor is null or s.vendor_id = p_vendor)
    and (p_status is null or (p_status = 'open' and s.status in ('approved', 'issued', 'partially_received', 'received'))
         or s.status::text = p_status)
    and (p_from is null or r0.po_date >= p_from) and (p_to is null or r0.po_date <= p_to)
  order by r0.po_date desc nulls last, s.po_number desc
  limit 5000;
end $$;

-- ---------------------------------------------------------------------------
-- Payables aging: every open invoice and credit, with days past due on the company's today
-- ---------------------------------------------------------------------------
create or replace function public.report_ap_aging()
returns table (invoice_id uuid, number text, kind text, vendor_ref text, vendor_id uuid, vendor_name text, po_id uuid, po_number text,
  job_number text, invoice_date date, due_date date, days_past_due int, bucket text, open_payable numeric, open_retainage numeric,
  credit_open numeric, on_hold boolean)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare v_today date := public.company_today();
begin
  perform public.report_guard('ap_aging');
  return query
  select i.id, i.number, i.kind::text, i.vendor_ref, i.vendor_id, v.name, i.po_id, po.po_number, p.job_number, i.invoice_date, i.due_date,
         case when i.kind = 'invoice' then greatest(v_today - i.due_date, 0) end,
         case when i.kind = 'credit_note' then 'credit'
              when i.due_date >= v_today then 'current'
              when v_today - i.due_date <= 30 then '1_30'
              when v_today - i.due_date <= 60 then '31_60'
              when v_today - i.due_date <= 90 then '61_90'
              else '90_plus' end,
         case when i.status = 'on_hold' then i.payable_amount else b.open_payable end,
         b.open_retainage, b.credit_open, i.status = 'on_hold'
  from public.vendor_invoices i
  join public.invoice_balances b on b.invoice_id = i.id
  join public.vendors v on v.id = i.vendor_id
  join public.purchase_orders po on po.id = i.po_id
  join public.projects p on p.id = i.project_id
  where i.project_id in (select public.report_projects_visible())
    and public.invoice_counts(i.status)
    and ((i.kind = 'invoice' and (b.open_payable > 0 or b.open_retainage > 0 or i.status = 'on_hold'))
         or (i.kind = 'credit_note' and b.credit_open > 0))
  order by v.name, i.due_date, i.number;
end $$;

-- ---------------------------------------------------------------------------
-- Payments register. A payment can cover POs on several projects: it is listed when the
-- caller can see at least one of them, with only the part applied to those projects.
-- ---------------------------------------------------------------------------
create or replace function public.report_payments(p_from date default null, p_to date default null, p_vendor uuid default null)
returns table (payment_id uuid, number text, paid_on date, vendor_id uuid, vendor_name text, method text, reference text, status text,
  amount numeric, applied_visible numeric, documents text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.report_guard('payments');
  perform public.report_check_dates(p_from, p_to);
  return query
  select m.id, m.number, m.paid_on, m.vendor_id, v.name, m.method::text, m.reference, m.status::text, m.amount,
         sum(case when i.kind = 'invoice' then pa.amount else -pa.amount end),
         string_agg(i.number || case when pa.portion = 'retainage' then ' (retainage)' else '' end, ', ' order by i.number)
  from public.payments m
  join public.vendors v on v.id = m.vendor_id
  join public.payment_applications pa on pa.payment_id = m.id
  join public.vendor_invoices i on i.id = pa.invoice_id
  where i.project_id in (select public.report_projects_visible())
    and (p_vendor is null or m.vendor_id = p_vendor)
    and (p_from is null or m.paid_on >= p_from) and (p_to is null or m.paid_on <= p_to)
  group by m.id, v.name
  order by m.paid_on desc, m.number desc
  limit 5000;
end $$;

-- ---------------------------------------------------------------------------
-- Monthly: how much each figure moved in each month, and where it stood at month end.
-- Commitment moves when a revision is approved (by the change in approved total) and when an
-- approved PO is voided. The running totals start from everything before p_from, so the last
-- month's "to date" figures match the other reports.
-- ---------------------------------------------------------------------------
create or replace function public.report_monthly(p_from date, p_to date, p_project uuid default null)
returns table (month date, committed_change numeric, received_change numeric, invoiced_change numeric, paid_change numeric,
  committed_to_date numeric, received_to_date numeric, invoiced_to_date numeric, paid_to_date numeric)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare v_tz text := coalesce((select value #>> '{}' from public.app_settings where key = 'timezone'), 'UTC');
begin
  perform public.report_guard('monthly');
  if p_from is null or p_to is null then raise exception 'Pick a date range'; end if;
  perform public.report_check_dates(p_from, p_to);
  if p_project is not null and p_project not in (select public.report_projects_visible()) then raise exception 'Project not found'; end if;
  return query
  with pr as (
    select x.id from public.report_projects_visible() x(id) where p_project is null or x.id = p_project
  ), ev as (
    -- approved revisions: the change from the revision before
    select (r.approved_at at time zone v_tz)::date d, 'c' k,
           r.grand_total - coalesce(lag(r.grand_total) over (partition by r.po_id order by r.revision_no), 0) amt
    from public.po_revisions r join public.purchase_orders po on po.id = r.po_id
    where po.project_id in (select id from pr) and r.status in ('approved', 'superseded') and r.approved_at is not null
    union all
    -- an approved PO voided later takes its commitment back
    select (po.voided_at at time zone v_tz)::date, 'c', -po.approved_total
    from public.purchase_orders po
    where po.project_id in (select id from pr) and po.status = 'voided' and po.approved_revision_no is not null
    union all
    select g.received_on, 'r', sum(case when g.kind = 'receipt' then gl.amount else -gl.amount end)
    from public.goods_receipts g join public.goods_receipt_lines gl on gl.receipt_id = g.id
    join public.purchase_orders po on po.id = g.po_id
    where po.project_id in (select id from pr) and g.status = 'posted'
    group by g.id, g.received_on
    union all
    select i.invoice_date, 'i', case when i.kind = 'invoice' then i.total else -i.total end
    from public.vendor_invoices i where i.project_id in (select id from pr) and public.invoice_counts(i.status)
    union all
    select m.paid_on, 'p', case when i.kind = 'invoice' then pa.amount else -pa.amount end
    from public.payments m join public.payment_applications pa on pa.payment_id = m.id
    join public.vendor_invoices i on i.id = pa.invoice_id
    where m.status = 'posted' and i.project_id in (select id from pr)
  ), months as (
    select generate_series(date_trunc('month', p_from)::date, date_trunc('month', p_to)::date, interval '1 month')::date m
  ), base as (
    select coalesce(sum(amt) filter (where k = 'c'), 0) c, coalesce(sum(amt) filter (where k = 'r'), 0) r,
           coalesce(sum(amt) filter (where k = 'i'), 0) i, coalesce(sum(amt) filter (where k = 'p'), 0) p
    from ev where d < date_trunc('month', p_from)::date
  ), per as (
    select mo.m,
           coalesce(sum(ev.amt) filter (where ev.k = 'c'), 0) c, coalesce(sum(ev.amt) filter (where ev.k = 'r'), 0) r,
           coalesce(sum(ev.amt) filter (where ev.k = 'i'), 0) i, coalesce(sum(ev.amt) filter (where ev.k = 'p'), 0) p
    from months mo left join ev on date_trunc('month', ev.d)::date = mo.m
    group by mo.m
  )
  select per.m, per.c, per.r, per.i, per.p,
         base.c + sum(per.c) over w, base.r + sum(per.r) over w, base.i + sum(per.i) over w, base.p + sum(per.p) over w
  from per cross join base
  window w as (order by per.m)
  order by per.m;
end $$;

-- ---------------------------------------------------------------------------
-- Export: the browser builds the CSV from the same rows. This records who exported what.
-- ---------------------------------------------------------------------------
create or replace function public.log_report_export(p_report text, p_filters jsonb, p_rows int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  perform public.require_permission('report.export');
  if p_report not in ('projects', 'vendors', 'cost_codes', 'po_register', 'ap_aging', 'payments', 'monthly') then
    raise exception 'Unknown report';
  end if;
  if p_filters is not null and (jsonb_typeof(p_filters) <> 'object' or length(p_filters::text) > 2000) then
    raise exception 'Filters are not valid';
  end if;
  perform public.log_audit('export', 'report', null, null, format('Exported the %s report (%s rows)', replace(p_report, '_', ' '), p_rows),
    jsonb_build_object('report', p_report, 'filters', coalesce(p_filters, '{}'::jsonb), 'rows', p_rows));
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on public.report_runs from anon, authenticated;

revoke all on function public.report_guard(text), public.report_projects_visible(),
  public.report_check_dates(date, date), public.report_projects(), public.report_vendors(uuid), public.report_cost_codes(uuid),
  public.report_po_register(date, date, uuid, uuid, text), public.report_ap_aging(), public.report_payments(date, date, uuid),
  public.report_monthly(date, date, uuid), public.log_report_export(text, jsonb, int)
  from public, anon, authenticated;
revoke all on function public.company_today() from public, anon;
grant execute on function public.report_projects(), public.report_vendors(uuid), public.report_cost_codes(uuid),
  public.report_po_register(date, date, uuid, uuid, text), public.report_ap_aging(), public.report_payments(date, date, uuid),
  public.report_monthly(date, date, uuid), public.log_report_export(text, jsonb, int), public.company_today()
  to authenticated;
