-- MCA Procurement: project budgets by cost code.
-- A budget is drafted per project and cost code, then locked as the baseline. After the
-- lock it only changes through approved budget adjustments. Committed, pending and
-- received amounts come from the PO and receiving records; nothing here changes them.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
alter table public.projects
  add column budget_locked_at timestamptz,
  add column budget_locked_by uuid references public.profiles(id);

create table public.budget_lines (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id),
  cost_code_id uuid not null references public.cost_codes(id),
  amount numeric(14,2) not null check (amount >= 0),
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  unique (project_id, cost_code_id)
);

create type public.budget_adjustment_status as enum ('requested', 'approved', 'rejected', 'cancelled');

create table public.budget_adjustments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id),
  seq int not null check (seq > 0),
  number text not null unique,                           -- e.g. 24-117-BA01
  reason text not null check (length(trim(reason)) between 2 and 2000),
  status public.budget_adjustment_status not null default 'requested',
  requested_by uuid not null references public.profiles(id),
  requested_at timestamptz not null default now(),
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  decision_comment text check (decision_comment is null or length(decision_comment) <= 2000),
  client_key uuid not null,
  unique (project_id, seq),
  unique (requested_by, client_key)
);
create index budget_adjustments_project_idx on public.budget_adjustments (project_id, status);

create table public.budget_adjustment_lines (
  id uuid primary key default gen_random_uuid(),
  adjustment_id uuid not null references public.budget_adjustments(id) on delete cascade,
  cost_code_id uuid not null references public.cost_codes(id),
  amount numeric(14,2) not null check (amount <> 0),     -- positive adds budget, negative moves it out
  unique (adjustment_id, cost_code_id)
);

-- One row per alert raised, so each threshold alerts once per cost code.
-- threshold 0 means spending on a cost code with no budget. cost_code_id null is freight
-- or other charges with no cost code.
create table public.budget_alerts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id),
  cost_code_id uuid references public.cost_codes(id),
  threshold int not null check (threshold >= 0),
  used_percent numeric(9,2),
  raised_at timestamptz not null default now(),
  unique nulls not distinct (project_id, cost_code_id, threshold)
);

-- ---------------------------------------------------------------------------
-- Internal helpers (not callable by users)
-- ---------------------------------------------------------------------------
-- Money one revision puts on each cost code: lines, freight and other charges.
create or replace function public.revision_cost_allocation(p_revision uuid)
returns table (cost_code_id uuid, amount numeric)
language sql stable security definer set search_path = public as $$
  select cc, sum(amt)
  from (select l.cost_code_id as cc, l.line_total as amt from public.po_lines l where l.revision_id = p_revision
        union all
        select r.freight_cost_code_id, r.freight from public.po_revisions r where r.id = p_revision and r.freight <> 0
        union all
        select r.additional_cost_code_id, r.additional_charges from public.po_revisions r
        where r.id = p_revision and r.additional_charges <> 0) x
  group by cc
$$;

-- Budget position per cost code for one project. No permission check: callers check.
create or replace function public.project_budget_position(p_project uuid)
returns table (cost_code_id uuid, original_amount numeric, adjustment_amount numeric, budget_amount numeric,
               committed_amount numeric, pending_amount numeric, received_amount numeric)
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
  -- A revision in review counts only its difference from what is already committed.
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
  orig as (select cost_code_id, amount amt from public.budget_lines where project_id = p_project),
  adj as (
    select al.cost_code_id, sum(al.amount) amt
    from public.budget_adjustments a join public.budget_adjustment_lines al on al.adjustment_id = a.id
    where a.project_id = p_project and a.status = 'approved' group by al.cost_code_id
  ),
  codes as (
    select cost_code_id from orig union select cost_code_id from adj union select cost_code_id from committed
    union select cost_code_id from pending union select cost_code_id from received
  )
  select c.cost_code_id,
         coalesce(o.amt, 0), coalesce(a.amt, 0), coalesce(o.amt, 0) + coalesce(a.amt, 0),
         coalesce(cm.amt, 0), coalesce(pe.amt, 0), coalesce(rc.amt, 0)
  from codes c
  left join orig o on o.cost_code_id is not distinct from c.cost_code_id
  left join adj a on a.cost_code_id is not distinct from c.cost_code_id
  left join committed cm on cm.cost_code_id is not distinct from c.cost_code_id
  left join pending pe on pe.cost_code_id is not distinct from c.cost_code_id
  left join received rc on rc.cost_code_id is not distinct from c.cost_code_id
  where coalesce(o.amt, 0) <> 0 or coalesce(a.amt, 0) <> 0 or coalesce(cm.amt, 0) <> 0
     or coalesce(pe.amt, 0) <> 0 or coalesce(rc.amt, 0) <> 0
     or o.cost_code_id is not null
$$;

-- PM of the project (with finance.view) or a budget.edit holder may draft the budget.
create or replace function public.can_draft_budget(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_permission('budget.edit', p_project)
      or (public.has_permission('finance.view', p_project)
          and exists (select 1 from public.projects where id = p_project and project_manager_id = auth.uid()))
$$;

-- Users who hear about budget events on a project: the PM and active budget.edit holders
-- through a company-wide role or membership of the project.
create or replace function public.budget_recipients(p_project uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select project_manager_id from public.projects where id = p_project and project_manager_id is not null
  union
  select ur.user_id
  from public.user_roles ur
  join public.roles r on r.id = ur.role_id
  join public.role_permissions rp on rp.role_id = ur.role_id and rp.permission_key = 'budget.edit'
  join public.profiles pr on pr.id = ur.user_id and pr.is_active
  where r.company_wide
     or exists (select 1 from public.project_members m where m.project_id = p_project and m.user_id = ur.user_id)
$$;

create or replace function public.parse_signed_money(p_value jsonb, p_label text) returns numeric
language plpgsql immutable set search_path = public as $$
declare
  v_text text := trim(coalesce(p_value #>> '{}', ''));
begin
  if v_text = '' then raise exception '% is required', p_label; end if;
  if v_text !~ '^-?\d{1,12}(\.\d{1,2})?$' then
    raise exception '% must be an amount with at most 2 decimal places', p_label;
  end if;
  return v_text::numeric;
end $$;

-- Raise threshold alerts the first time a cost code crosses each one. Only once the
-- budget is locked, so a project still being budgeted does not alert.
create or replace function public.check_budget_alerts(p_project uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  pr public.projects;
  b record;
  t int;
  v_thresholds int[];
  v_new int[];
  v_top int;
  v_pct numeric;
  v_label text;
  v_title text;
  v_body text;
  u uuid;
begin
  select * into pr from public.projects where id = p_project;
  if not found or pr.budget_locked_at is null then return; end if;
  select coalesce(array_agg(x::int order by x::int), '{75,90,100}')
    into v_thresholds
  from jsonb_array_elements_text(coalesce((select value from public.app_settings where key = 'budget_alert_thresholds'),
                                          '[75, 90, 100]'::jsonb)) x
  where x ~ '^\d{1,3}$' and x::int > 0;

  for b in select * from public.project_budget_position(p_project) where committed_amount > 0 loop
    v_new := '{}';
    if b.budget_amount <= 0 then
      insert into public.budget_alerts (project_id, cost_code_id, threshold, used_percent)
      values (p_project, b.cost_code_id, 0, null)
      on conflict do nothing;
      if found then v_new := array[0]; end if;
      v_pct := null;
    else
      v_pct := round(b.committed_amount * 100 / b.budget_amount, 2);
      foreach t in array v_thresholds loop
        if v_pct >= t then
          insert into public.budget_alerts (project_id, cost_code_id, threshold, used_percent)
          values (p_project, b.cost_code_id, t, v_pct)
          on conflict do nothing;
          if found then v_new := v_new || t; end if;
        end if;
      end loop;
    end if;
    if cardinality(v_new) = 0 then continue; end if;

    -- One notification per crossing, for the highest threshold just reached.
    v_top := (select max(x) from unnest(v_new) x);
    select coalesce(c.code || ' ' || c.name, 'Charges with no cost code') into v_label
    from (select 1) one left join public.cost_codes c on c.id = b.cost_code_id;
    if v_top = 0 then
      v_title := format('Unbudgeted spending on %s', pr.job_number);
      v_body := format('%s has $%s committed and no budget.', v_label, to_char(b.committed_amount, 'FM999,999,999,990.00'));
    else
      v_title := format('%s%% of budget used on %s', v_top, pr.job_number);
      v_body := format('%s: $%s committed of $%s (%s%%).', v_label, to_char(b.committed_amount, 'FM999,999,999,990.00'),
                       to_char(b.budget_amount, 'FM999,999,999,990.00'), v_pct);
    end if;
    for u in select * from public.budget_recipients(p_project) loop
      perform public.notify(u, 'budget_alert', v_title, v_body, '/projects/' || p_project, 'project', p_project,
        format('budget:%s:%s:%s', p_project, coalesce(b.cost_code_id::text, 'none'), v_top), true);
    end loop;
    perform public.log_audit('budget_alert', 'project', p_project, p_project, v_title,
      jsonb_build_object('cost_code_id', b.cost_code_id, 'thresholds', to_jsonb(v_new),
                         'committed', b.committed_amount, 'budget', b.budget_amount));
  end loop;
end $$;

-- A PO's commitment changes when a revision is approved.
create or replace function public.purchase_orders_budget_check() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('approved', 'issued', 'partially_received', 'received', 'closed')
     and (new.approved_revision_no is distinct from old.approved_revision_no
          or new.approved_total is distinct from old.approved_total) then
    perform public.check_budget_alerts(new.project_id);
  end if;
  return null;
end $$;
create trigger purchase_orders_budget_check after update on public.purchase_orders
  for each row execute function public.purchase_orders_budget_check();

-- ---------------------------------------------------------------------------
-- Read API
-- ---------------------------------------------------------------------------
-- Budget by cost code for one project, or for every project the user may see with
-- finance.view when p_project is null.
create or replace function public.budget_summary(p_project uuid default null)
returns table (project_id uuid, cost_code_id uuid, code text, name text, original_amount numeric,
               adjustment_amount numeric, budget_amount numeric, committed_amount numeric, pending_amount numeric,
               received_amount numeric, remaining_amount numeric, used_percent numeric)
language sql stable security definer set search_path = public as $$
  select p.id, b.cost_code_id, c.code, coalesce(c.name, 'No cost code'), b.original_amount, b.adjustment_amount,
         b.budget_amount, b.committed_amount, b.pending_amount, b.received_amount,
         b.budget_amount - b.committed_amount,
         case when b.budget_amount > 0 then round(b.committed_amount * 100 / b.budget_amount, 2) end
  from public.projects p
  cross join lateral public.project_budget_position(p.id) b
  left join public.cost_codes c on c.id = b.cost_code_id
  where (p_project is null or p.id = p_project)
    and public.can_view_project(p.id) and public.has_permission('finance.view', p.id)
  order by p.job_number, c.sort_order nulls last, c.code nulls last
$$;

-- What a PO does to its project's budget. po_amount is what this PO has committed now;
-- change_amount is what its open revision would add (the whole amount for a new PO).
create or replace function public.po_budget_impact(p_po uuid)
returns table (cost_code_id uuid, code text, name text, po_amount numeric, change_amount numeric,
               budget_amount numeric, committed_amount numeric, pending_amount numeric,
               remaining_now numeric, remaining_after numeric, budgeted boolean)
language plpgsql stable security definer set search_path = public as $$
declare
  po public.purchase_orders;
  v_appr uuid;
  v_open uuid;
  v_committed boolean;
begin
  select * into po from public.purchase_orders where id = p_po;
  if not found or not public.can_view_project(po.project_id)
     or not public.has_permission('finance.view', po.project_id) then
    return;
  end if;
  v_committed := po.status in ('approved', 'issued', 'partially_received', 'received', 'closed');
  select id into v_appr from public.po_revisions where po_id = p_po and status = 'approved';
  if po.status <> 'voided' then
    select id into v_open from public.po_revisions
    where po_id = p_po and status in ('draft', 'under_review', 'revision_requested');
  end if;
  return query
  with mine as (
    select a.cost_code_id cc, a.amount now_amt, 0::numeric new_amt
    from public.revision_cost_allocation(v_appr) a where v_committed
    union all
    select a.cost_code_id, 0, a.amount from public.revision_cost_allocation(v_open) a where v_open is not null
  ),
  per as (
    select cc, sum(now_amt) now_amt,
           case when v_open is null then 0 else sum(new_amt) - sum(now_amt) end change
    from mine group by cc
  )
  select per.cc, c.code, coalesce(c.name, 'No cost code'), per.now_amt, per.change,
         coalesce(b.budget_amount, 0), coalesce(b.committed_amount, 0), coalesce(b.pending_amount, 0),
         coalesce(b.budget_amount, 0) - coalesce(b.committed_amount, 0),
         coalesce(b.budget_amount, 0) - coalesce(b.committed_amount, 0) - per.change,
         coalesce(b.budget_amount, 0) > 0
  from per
  left join public.project_budget_position(po.project_id) b on b.cost_code_id is not distinct from per.cc
  left join public.cost_codes c on c.id = per.cc
  order by c.sort_order nulls last, c.code nulls last;
end $$;

-- Budget state and what the user may do on a project.
create or replace function public.project_budget_info(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  pr public.projects;
begin
  select * into pr from public.projects where id = p_project;
  if not found or not public.can_view_project(p_project) or not public.has_permission('finance.view', p_project) then
    return null;
  end if;
  return jsonb_build_object(
    'locked_at', pr.budget_locked_at,
    'locked_by', (select full_name from public.profiles where id = pr.budget_locked_by),
    'can_draft', pr.budget_locked_at is null and public.can_draft_budget(p_project),
    'can_lock', pr.budget_locked_at is null and public.has_permission('budget.edit', p_project)
                and exists (select 1 from public.budget_lines where project_id = p_project),
    'can_request', pr.budget_locked_at is not null and public.can_draft_budget(p_project),
    'can_decide', pr.budget_locked_at is not null and public.has_permission('budget.edit', p_project),
    'adjustments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'number', a.number, 'reason', a.reason, 'status', a.status,
        'requested_by', a.requested_by, 'requested_by_name', rq.full_name, 'requested_at', a.requested_at,
        'decided_by_name', dc.full_name, 'decided_at', a.decided_at, 'decision_comment', a.decision_comment,
        'total', (select sum(amount) from public.budget_adjustment_lines where adjustment_id = a.id),
        'lines', (select jsonb_agg(jsonb_build_object('cost_code_id', l.cost_code_id, 'code', c.code,
                                                      'name', c.name, 'amount', l.amount) order by c.sort_order, c.code)
                  from public.budget_adjustment_lines l join public.cost_codes c on c.id = l.cost_code_id
                  where l.adjustment_id = a.id),
        'mine', a.requested_by = auth.uid()) order by a.seq desc)
      from public.budget_adjustments a
      left join public.profiles rq on rq.id = a.requested_by
      left join public.profiles dc on dc.id = a.decided_by
      where a.project_id = p_project), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- Write API
-- ---------------------------------------------------------------------------
-- Replace the draft budget. p_lines: [{cost_code_id, amount}]. Cost codes left out are removed.
create or replace function public.set_budget_lines(p_project uuid, p_lines jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  pr public.projects;
  l jsonb;
  i int := 0;
  v_cc uuid;
  v_amt numeric;
  v_seen uuid[] := '{}';
  v_total numeric := 0;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into pr from public.projects where id = p_project for update;
  if not found or not public.can_view_project(p_project) then raise exception 'Project not found'; end if;
  if not public.can_draft_budget(p_project) then
    raise exception 'You do not have permission to do this (budget.edit).' using errcode = '42501';
  end if;
  if pr.budget_locked_at is not null then
    raise exception 'The budget is locked. Request a budget adjustment instead.';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'Budget lines must be a list'; end if;
  if jsonb_array_length(p_lines) > 500 then raise exception 'A budget can have at most 500 lines'; end if;

  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    v_cc := case when (l ->> 'cost_code_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (l ->> 'cost_code_id')::uuid end;
    if v_cc is null or not exists (select 1 from public.cost_codes where id = v_cc) then
      raise exception 'Line % needs a cost code', i;
    end if;
    if v_cc = any(v_seen) then raise exception 'Each cost code can appear only once'; end if;
    v_seen := v_seen || v_cc;
    v_amt := public.parse_decimal(l -> 'amount', 2, format('Line %s amount', i));
    if v_amt > 999999999999.99 then raise exception 'Line % amount is too large', i; end if;
    v_total := v_total + v_amt;
    insert into public.budget_lines (project_id, cost_code_id, amount, updated_by, updated_at)
    values (p_project, v_cc, v_amt, auth.uid(), now())
    on conflict (project_id, cost_code_id) do update
      set amount = excluded.amount, updated_by = excluded.updated_by, updated_at = now()
      where budget_lines.amount is distinct from excluded.amount;
  end loop;
  delete from public.budget_lines where project_id = p_project and not (cost_code_id = any(v_seen));

  perform public.log_audit('budget_draft', 'project', p_project, p_project,
    format('Saved draft budget for %s', pr.job_number),
    jsonb_build_object('lines', cardinality(v_seen), 'total', v_total));
end $$;

create or replace function public.lock_budget(p_project uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  pr public.projects;
  v_total numeric;
  u uuid;
begin
  select * into pr from public.projects where id = p_project for update;
  if not found then raise exception 'Project not found'; end if;
  perform public.require_permission('budget.edit', p_project);
  if pr.budget_locked_at is not null then raise exception 'The budget is already locked'; end if;
  select sum(amount) into v_total from public.budget_lines where project_id = p_project;
  if v_total is null then raise exception 'Add at least one budget line before locking'; end if;
  update public.projects set budget_locked_at = now(), budget_locked_by = auth.uid() where id = p_project;
  perform public.log_audit('budget_lock', 'project', p_project, p_project,
    format('Locked the budget for %s at $%s', pr.job_number, to_char(v_total, 'FM999,999,999,990.00')),
    jsonb_build_object('total', v_total));
  for u in select * from public.budget_recipients(p_project) loop
    if u <> auth.uid() then
      perform public.notify(u, 'budget_locked', format('Budget locked on %s', pr.job_number),
        format('The baseline is $%s. Changes now go through budget adjustments.', to_char(v_total, 'FM999,999,999,990.00')),
        '/projects/' || p_project, 'project', p_project, null, false);
    end if;
  end loop;
  perform public.check_budget_alerts(p_project);
end $$;

-- p_lines: [{cost_code_id, amount}] with signed amounts.
create or replace function public.request_budget_adjustment(p_client_key uuid, p_project uuid, p_reason text,
  p_lines jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pr public.projects;
  v_existing public.budget_adjustments;
  v_seq int;
  v_no text;
  v_id uuid;
  l jsonb;
  i int := 0;
  v_cc uuid;
  v_amt numeric;
  v_seen uuid[] := '{}';
  v_total numeric := 0;
  u uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  if p_client_key is null then raise exception 'client_key is required'; end if;
  select * into v_existing from public.budget_adjustments where requested_by = auth.uid() and client_key = p_client_key;
  if found then return jsonb_build_object('id', v_existing.id, 'number', v_existing.number, 'created', false); end if;

  select * into pr from public.projects where id = p_project for update;
  if not found or not public.can_view_project(p_project) then raise exception 'Project not found'; end if;
  if not public.can_draft_budget(p_project) then
    raise exception 'You do not have permission to do this (budget.edit).' using errcode = '42501';
  end if;
  if pr.budget_locked_at is null then raise exception 'Lock the budget before requesting adjustments'; end if;
  if length(coalesce(trim(p_reason), '')) < 2 then raise exception 'Give a reason for the adjustment'; end if;
  if length(trim(p_reason)) > 2000 then raise exception 'The reason is too long'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Enter an amount on at least one cost code';
  end if;
  if jsonb_array_length(p_lines) > 200 then raise exception 'An adjustment can have at most 200 lines'; end if;

  select coalesce(max(seq), 0) + 1 into v_seq from public.budget_adjustments where project_id = p_project;
  v_no := pr.job_number || '-BA' || lpad(v_seq::text, 2, '0');
  insert into public.budget_adjustments (project_id, seq, number, reason, requested_by, client_key)
  values (p_project, v_seq, v_no, trim(p_reason), auth.uid(), p_client_key)
  returning id into v_id;

  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    v_cc := case when (l ->> 'cost_code_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (l ->> 'cost_code_id')::uuid end;
    if v_cc is null or not exists (select 1 from public.cost_codes where id = v_cc) then
      raise exception 'Line % needs a cost code', i;
    end if;
    if v_cc = any(v_seen) then raise exception 'Each cost code can appear only once'; end if;
    v_seen := v_seen || v_cc;
    v_amt := public.parse_signed_money(l -> 'amount', format('Line %s amount', i));
    if v_amt = 0 then raise exception 'Line % amount can''t be zero', i; end if;
    v_total := v_total + v_amt;
    insert into public.budget_adjustment_lines (adjustment_id, cost_code_id, amount) values (v_id, v_cc, v_amt);
  end loop;

  perform public.log_audit('budget_adjustment_request', 'project', p_project, p_project,
    format('Requested %s (%s$%s)', v_no, case when v_total < 0 then '-' else '' end,
           to_char(abs(v_total), 'FM999,999,999,990.00')),
    jsonb_build_object('adjustment_id', v_id, 'total', v_total, 'reason', trim(p_reason)));
  for u in
    select ur.user_id from public.budget_recipients(p_project) ur(user_id)
    where ur.user_id <> auth.uid()
      and exists (select 1 from public.user_roles x join public.roles r on r.id = x.role_id
                  join public.role_permissions rp on rp.role_id = x.role_id and rp.permission_key = 'budget.edit'
                  where x.user_id = ur.user_id)
  loop
    perform public.notify(u, 'budget_adjustment', format('%s needs a decision', v_no),
      trim(p_reason), '/projects/' || p_project, 'budget_adjustment', v_id, 'budget_adj:' || v_id, true);
  end loop;
  return jsonb_build_object('id', v_id, 'number', v_no, 'created', true);
end $$;

create or replace function public.decide_budget_adjustment(p_id uuid, p_decision text, p_comment text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.budget_adjustments;
  pr public.projects;
  bad record;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into a from public.budget_adjustments where id = p_id;
  if not found then raise exception 'Adjustment not found'; end if;
  -- Lock the project first so two decisions on one project run one after the other.
  select * into pr from public.projects where id = a.project_id for update;
  select * into a from public.budget_adjustments where id = p_id for update;
  perform public.require_permission('budget.edit', a.project_id);
  if p_decision not in ('approve', 'reject') then raise exception 'Decision must be approve or reject'; end if;
  if a.status <> 'requested' then raise exception 'This adjustment has already been decided'; end if;
  if a.requested_by = auth.uid() then raise exception 'You can''t decide your own adjustment'; end if;
  if p_decision = 'reject' and coalesce(trim(p_comment), '') = '' then
    raise exception 'Give a reason for rejecting';
  end if;
  if length(coalesce(p_comment, '')) > 2000 then raise exception 'The comment is too long'; end if;

  if p_decision = 'approve' then
    select c.code, b.budget_amount + l.amount as after into bad
    from public.budget_adjustment_lines l
    join public.cost_codes c on c.id = l.cost_code_id
    left join public.project_budget_position(a.project_id) b on b.cost_code_id = l.cost_code_id
    where l.adjustment_id = p_id and coalesce(b.budget_amount, 0) + l.amount < 0
    limit 1;
    if found then
      raise exception 'This would take the % budget below zero', bad.code;
    end if;
  end if;

  update public.budget_adjustments
  set status = case when p_decision = 'approve' then 'approved' else 'rejected' end::public.budget_adjustment_status,
      decided_by = auth.uid(), decided_at = now(), decision_comment = nullif(trim(p_comment), '')
  where id = p_id;
  perform public.log_audit('budget_adjustment_' || p_decision, 'project', a.project_id, a.project_id,
    format('%s %s', case when p_decision = 'approve' then 'Approved' else 'Rejected' end, a.number),
    jsonb_build_object('adjustment_id', p_id, 'comment', nullif(trim(p_comment), '')));
  perform public.notify(a.requested_by, 'budget_adjustment_decided',
    format('%s %s', a.number, case when p_decision = 'approve' then 'approved' else 'rejected' end),
    nullif(trim(p_comment), ''), '/projects/' || a.project_id, 'budget_adjustment', p_id, null, true);
  if p_decision = 'approve' then perform public.check_budget_alerts(a.project_id); end if;
end $$;

create or replace function public.cancel_budget_adjustment(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.budget_adjustments;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into a from public.budget_adjustments where id = p_id for update;
  if not found or not public.can_view_project(a.project_id) then raise exception 'Adjustment not found'; end if;
  if a.requested_by <> auth.uid() and not public.has_permission('budget.edit', a.project_id) then
    raise exception 'You do not have permission to do this (budget.edit).' using errcode = '42501';
  end if;
  if a.status <> 'requested' then raise exception 'Only a requested adjustment can be cancelled'; end if;
  update public.budget_adjustments set status = 'cancelled', decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform public.log_audit('budget_adjustment_cancel', 'project', a.project_id, a.project_id,
    'Cancelled ' || a.number, jsonb_build_object('adjustment_id', p_id));
end $$;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
alter table public.budget_lines enable row level security;
alter table public.budget_adjustments enable row level security;
alter table public.budget_adjustment_lines enable row level security;
alter table public.budget_alerts enable row level security;
create policy budget_lines_read on public.budget_lines for select to authenticated
  using (public.can_view_project(project_id) and public.has_permission('finance.view', project_id));
create policy budget_adjustments_read on public.budget_adjustments for select to authenticated
  using (public.can_view_project(project_id) and public.has_permission('finance.view', project_id));
create policy budget_adjustment_lines_read on public.budget_adjustment_lines for select to authenticated
  using (exists (select 1 from public.budget_adjustments a where a.id = adjustment_id
                 and public.can_view_project(a.project_id) and public.has_permission('finance.view', a.project_id)));
create policy budget_alerts_read on public.budget_alerts for select to authenticated
  using (public.can_view_project(project_id) and public.has_permission('finance.view', project_id));

revoke all on public.budget_lines, public.budget_adjustments, public.budget_adjustment_lines, public.budget_alerts
  from anon, authenticated;
grant select on public.budget_lines, public.budget_adjustments, public.budget_adjustment_lines, public.budget_alerts
  to authenticated;

revoke all on function public.revision_cost_allocation(uuid), public.project_budget_position(uuid),
  public.can_draft_budget(uuid), public.budget_recipients(uuid), public.parse_signed_money(jsonb, text),
  public.check_budget_alerts(uuid), public.purchase_orders_budget_check(),
  public.budget_summary(uuid), public.po_budget_impact(uuid), public.project_budget_info(uuid),
  public.set_budget_lines(uuid, jsonb), public.lock_budget(uuid),
  public.request_budget_adjustment(uuid, uuid, text, jsonb), public.decide_budget_adjustment(uuid, text, text),
  public.cancel_budget_adjustment(uuid)
  from public, anon, authenticated;
grant execute on function public.budget_summary(uuid), public.po_budget_impact(uuid), public.project_budget_info(uuid),
  public.set_budget_lines(uuid, jsonb), public.lock_budget(uuid),
  public.request_budget_adjustment(uuid, uuid, text, jsonb), public.decide_budget_adjustment(uuid, text, text),
  public.cancel_budget_adjustment(uuid)
  to authenticated;
