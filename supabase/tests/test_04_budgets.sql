-- Tests for project budgets. Runs after test_03 on the same database and reuses its
-- tests.po(), tests.key(), tests.rcv() and tests.open_lines() helpers.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function tests.cc(p_code text) returns uuid language sql as $$
  select id from public.cost_codes where code = p_code $$;
create or replace function tests.bproj() returns uuid language sql as $$
  select id from public.projects where job_number = '25-130' $$;
-- One figure from budget_summary for a cost code ('none' for no cost code).
create or replace function tests.b(p_code text, p_col text) returns numeric language plpgsql as $$
declare v numeric;
begin
  execute format('select %I from public.budget_summary(tests.bproj()) where coalesce(code, ''none'') = $1', p_col)
    into v using p_code;
  return v;
end $$;
create or replace function tests.alerts(p_code text) returns int language sql security definer as $$
  select count(*)::int from public.budget_alerts
  where project_id = tests.bproj() and cost_code_id is not distinct from tests.cc(p_code) $$;
create or replace function tests.adj(p_number text) returns uuid language sql security definer as $$
  select id from public.budget_adjustments where number = p_number $$;
-- Notifications are private to each user, so count them as the owner of the tests schema.
create or replace function tests.notes(p_email text, p_type text, p_title text default '%') returns int
language sql security definer as $$
  select count(*)::int from public.notifications
  where user_id = tests.uid(p_email) and type = p_type and title like p_title $$;
grant execute on all functions in schema tests to authenticated;

-- A fresh project so the figures start from zero. PM is pm@, coord@ is a member.
select tests.as_user('admin@mca.test');
do $$
declare p uuid;
begin
  p := public.save_project(null, '25-130', 'Budget Test Pool', 'Owner LLC', 'Kihei, Maui', 'active', 500000, tests.uid('pm@mca.test'));
  perform public.set_project_members(p, array[tests.uid('coord@mca.test')]);
end $$;
reset role;

-- Visibility: the coordinator has no finance.view, so sees no budget and can't edit it.
select tests.as_user('coord@mca.test');
do $$
begin
  perform tests.eq((select count(*)::int from public.budget_summary(tests.bproj())), 0, 'coordinator sees no budget rows');
  perform tests.eq(public.project_budget_info(tests.bproj()) is null, true, 'coordinator gets no budget info');
  perform tests.expect_error(format($q$select public.set_budget_lines(%L, '[]')$q$, tests.bproj()), '%permission%budget.edit%');
end $$;
reset role;

-- The PM drafts the budget.
select tests.as_user('pm@mca.test');
do $$
declare p uuid := tests.bproj();
begin
  perform tests.eq((public.project_budget_info(p) ->> 'can_draft')::boolean, true, 'PM can draft');
  perform tests.eq((public.project_budget_info(p) ->> 'can_lock')::boolean, false, 'PM can''t lock');
  perform tests.expect_error(format($q$select public.set_budget_lines(%L, %L)$q$, p,
    jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('08'), 'amount', '-5'))), '%number of zero or more%');
  perform tests.expect_error(format($q$select public.set_budget_lines(%L, %L)$q$, p,
    jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('08'), 'amount', '1.234'))), '%at most 2 decimal%');
  perform tests.expect_error(format($q$select public.set_budget_lines(%L, %L)$q$, p,
    jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('08'), 'amount', '1'),
                      jsonb_build_object('cost_code_id', tests.cc('08'), 'amount', '2'))), '%only once%');
  perform tests.expect_error(format($q$select public.set_budget_lines(%L, %L)$q$, p,
    jsonb_build_array(jsonb_build_object('cost_code_id', 'nope', 'amount', '2'))), '%needs a cost code%');
  -- First draft has three lines, the second drops 07: replace, not merge.
  perform public.set_budget_lines(p, jsonb_build_array(
    jsonb_build_object('cost_code_id', tests.cc('07'), 'amount', '999'),
    jsonb_build_object('cost_code_id', tests.cc('08'), 'amount', '1000'),
    jsonb_build_object('cost_code_id', tests.cc('09'), 'amount', '400')));
  perform public.set_budget_lines(p, jsonb_build_array(
    jsonb_build_object('cost_code_id', tests.cc('08'), 'amount', '1200.00'),
    jsonb_build_object('cost_code_id', tests.cc('09'), 'amount', '400')));
  perform tests.eq((select count(*)::int from public.budget_summary(p)), 2, 'two budget lines after replace');
  perform tests.eq(tests.b('08', 'budget_amount'), 1200.00, '08 budget');
  perform tests.eq(tests.b('09', 'remaining_amount'), 400.00, '09 remaining with nothing committed');
  perform tests.expect_error(format($q$select public.lock_budget(%L)$q$, p), '%permission%budget.edit%');
end $$;
reset role;

-- The VP locks it. After that the draft can't change.
select tests.as_user('vp@mca.test');
select public.lock_budget(tests.bproj());
do $$
begin
  perform tests.expect_error(format($q$select public.lock_budget(%L)$q$, tests.bproj()), '%already locked%');
  perform tests.eq((select count(*)::int from public.audit_logs where action = 'budget_lock' and project_id = tests.bproj()), 1,
    'lock is audited');
end $$;
reset role;
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.expect_error(format($q$select public.set_budget_lines(%L, '[]')$q$, tests.bproj()), '%locked%adjustment%');
  perform tests.eq(tests.notes('pm@mca.test', 'budget_locked'), 1, 'PM told about the lock');
end $$;
reset role;

-- A PO: 08 is 10 x $100, 09 is 5 x $100, $50 freight on 10 (no budget). $1,550 total.
select tests.as_user('coord@mca.test');
do $$
declare r jsonb;
begin
  r := public.create_po(gen_random_uuid(), tests.bproj(), (select id from public.vendors where is_active limit 1), null,
         jsonb_build_object('description', 'Budget test', 'freight', '50', 'freight_cost_code_id', tests.cc('10')),
         jsonb_build_array(
           jsonb_build_object('description','Pipe','quantity','10','unit','EA','unit_price','100','tax_percent','0','cost_code_id',tests.cc('08')),
           jsonb_build_object('description','Pump','quantity','5','unit','EA','unit_price','100','tax_percent','0','cost_code_id',tests.cc('09'))));
  perform set_config('tests.rpo', r ->> 'id', false);
  perform public.submit_po(tests.po());
  -- No finance.view, no impact rows.
  perform tests.eq((select count(*)::int from public.po_budget_impact(tests.po())), 0, 'coordinator sees no PO impact');
end $$;
reset role;

select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq(tests.b('08', 'pending_amount'), 1000.00, 'in review counts as pending');
  perform tests.eq(tests.b('08', 'committed_amount'), 0.00, 'in review is not committed');
  perform tests.eq(tests.b('10', 'pending_amount'), 50.00, 'freight pending on its cost code');
  perform tests.eq((select change_amount from public.po_budget_impact(tests.po()) where code = '08'), 1000.00, 'impact change');
  perform tests.eq((select remaining_after from public.po_budget_impact(tests.po()) where code = '09'), -100.00, 'impact shows 09 over');
  perform tests.eq((select budgeted from public.po_budget_impact(tests.po()) where code = '10'), false, '10 has no budget');
  perform tests.eq((select count(*)::int from public.budget_alerts where project_id = tests.bproj()), 0, 'no alerts before approval');
end $$;
select public.decide_po(tests.po(), 'approve');
do $$
begin
  perform tests.eq(tests.b('08', 'committed_amount'), 1000.00, '08 committed');
  perform tests.eq(tests.b('08', 'pending_amount'), 0.00, '08 no longer pending');
  perform tests.eq(tests.b('08', 'used_percent'), 83.33, '08 percent used');
  perform tests.eq(tests.b('09', 'remaining_amount'), -100.00, '09 over by 100');
  perform tests.eq(tests.b('10', 'budget_amount'), 0.00, '10 shows with no budget');
  -- 08 crossed 75; 09 crossed 75, 90 and 100; 10 is unbudgeted.
  perform tests.eq(tests.alerts('08'), 1, '08 alerts');
  perform tests.eq(tests.alerts('09'), 3, '09 alerts');
  perform tests.eq(tests.alerts('10'), 1, '10 unbudgeted alert');
  -- One notification per cost code, at the highest threshold reached.
  perform tests.eq(tests.notes('pm@mca.test', 'budget_alert'), 3, 'PM gets three alerts');
  perform tests.eq(tests.notes('pm@mca.test', 'budget_alert', '100% of budget used on 25-130'), 1, '09 alert is at 100');
  perform tests.eq(tests.notes('vp@mca.test', 'budget_alert'), 3, 'VP gets the alerts');
  perform tests.eq(tests.notes('coord@mca.test', 'budget_alert'), 0, 'coordinator gets none');
  perform tests.eq((select change_amount from public.po_budget_impact(tests.po()) where code = '08'), 0.00, 'no open change');
  perform tests.eq((select po_amount from public.po_budget_impact(tests.po()) where code = '08'), 1000.00, 'PO amount on 08');
end $$;
reset role;

-- Receiving feeds the received column.
select tests.as_user('coord@mca.test');
select tests.rcv('receipt', '[[1, "4"]]');
reset role;
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq(tests.b('08', 'received_amount'), 400.00, '08 received');
  perform tests.eq(tests.b('08', 'committed_amount'), 1000.00, 'receiving leaves commitment alone');
end $$;
reset role;

-- Adjustments.
select tests.as_user('coord@mca.test');
do $$
begin
  perform tests.expect_error(format($q$select public.request_budget_adjustment(gen_random_uuid(), %L, 'x', %L)$q$,
    tests.bproj(), jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('09'), 'amount', '1'))), '%permission%');
end $$;
reset role;
select tests.as_user('pm@mca.test');
do $$
declare k uuid := gen_random_uuid(); r jsonb; r2 jsonb;
begin
  perform tests.expect_error(format($q$select public.request_budget_adjustment(gen_random_uuid(), %L, '  ', %L)$q$,
    tests.bproj(), jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('09'), 'amount', '1'))), '%reason%');
  perform tests.expect_error(format($q$select public.request_budget_adjustment(gen_random_uuid(), %L, 'Reason', %L)$q$,
    tests.bproj(), jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('09'), 'amount', '0'))), '%can''t be zero%');
  perform tests.expect_error(format($q$select public.request_budget_adjustment(gen_random_uuid(), %L, 'Reason', %L)$q$,
    tests.bproj(), jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('09'), 'amount', '1.001'))), '%2 decimal%');
  perform tests.expect_error(format($q$select public.request_budget_adjustment(gen_random_uuid(), %L, 'Reason', '[]')$q$,
    tests.bproj()), '%at least one%');
  r := public.request_budget_adjustment(k, tests.bproj(), 'Pump upsized per RFI 12',
         jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('09'), 'amount', '300'),
                           jsonb_build_object('cost_code_id', tests.cc('08'), 'amount', '-100.50')));
  perform tests.eq(r ->> 'number', '25-130-BA01', 'adjustment number');
  r2 := public.request_budget_adjustment(k, tests.bproj(), 'again', '[]');
  perform tests.eq(r2 ->> 'id', r ->> 'id', 'same client key returns the same adjustment');
  perform tests.eq((r2 ->> 'created')::boolean, false, 'not created twice');
  perform tests.eq(tests.b('09', 'budget_amount'), 400.00, 'requested is not yet budget');
  perform tests.expect_error(format($q$select public.decide_budget_adjustment(%L, 'approve')$q$, tests.adj('25-130-BA01')),
    '%permission%budget.edit%');
  -- A second request the PM cancels.
  perform public.request_budget_adjustment(gen_random_uuid(), tests.bproj(), 'Not needed',
    jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('07'), 'amount', '10')));
  perform public.cancel_budget_adjustment(tests.adj('25-130-BA02'));
  perform tests.expect_error(format($q$select public.cancel_budget_adjustment(%L)$q$, tests.adj('25-130-BA02')),
    '%Only a requested%');
  perform tests.eq(tests.notes('vp@mca.test', 'budget_adjustment'), 2, 'VP asked to decide');
end $$;
reset role;

select tests.as_user('vp@mca.test');
do $$
begin
  perform tests.expect_error(format($q$select public.decide_budget_adjustment(%L, 'reject', '')$q$, tests.adj('25-130-BA01')),
    '%reason for rejecting%');
  perform tests.expect_error(format($q$select public.decide_budget_adjustment(%L, 'maybe')$q$, tests.adj('25-130-BA01')),
    '%approve or reject%');
  perform public.decide_budget_adjustment(tests.adj('25-130-BA01'), 'approve', 'OK');
  perform tests.expect_error(format($q$select public.decide_budget_adjustment(%L, 'approve')$q$, tests.adj('25-130-BA01')),
    '%already been decided%');
  perform tests.eq(tests.b('09', 'budget_amount'), 700.00, '09 budget after adjustment');
  perform tests.eq(tests.b('09', 'adjustment_amount'), 300.00, '09 adjustment column');
  perform tests.eq(tests.b('08', 'budget_amount'), 1099.50, '08 budget after adjustment');
  perform tests.eq(tests.b('08', 'original_amount'), 1200.00, '08 original kept');
  -- Cutting 08 to 1,099.50 puts its 1,000 committed at 90.95%: a new 90% alert.
  perform tests.eq(tests.alerts('08'), 2, 'budget cut crosses 90 on 08');
  -- The VP's own request: someone else must decide it.
  perform public.request_budget_adjustment(gen_random_uuid(), tests.bproj(), 'Cut plumbing',
    jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('08'), 'amount', '-2000')));
  perform tests.expect_error(format($q$select public.decide_budget_adjustment(%L, 'approve')$q$, tests.adj('25-130-BA03')),
    '%your own%');
end $$;
reset role;
select tests.as_user('pres@mca.test');
do $$
begin
  perform tests.expect_error(format($q$select public.decide_budget_adjustment(%L, 'approve')$q$, tests.adj('25-130-BA03')),
    '%08 budget below zero%');
  perform public.decide_budget_adjustment(tests.adj('25-130-BA03'), 'reject', 'Too deep');
  perform tests.eq(tests.b('08', 'budget_amount'), 1099.50, 'rejected adjustment changes nothing');
end $$;
reset role;
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq(tests.notes('pm@mca.test', 'budget_adjustment_decided'), 1, 'PM told of the decision');
  perform tests.eq(jsonb_array_length(public.project_budget_info(tests.bproj()) -> 'adjustments'), 3, 'three adjustments listed');
  perform tests.eq((public.project_budget_info(tests.bproj()) ->> 'can_request')::boolean, true, 'PM can request');
  perform tests.eq((public.project_budget_info(tests.bproj()) ->> 'can_decide')::boolean, false, 'PM can''t decide');
end $$;
reset role;

-- A change order: pending counts only the difference, then approval moves 08 past 100%.
select tests.as_user('pm@mca.test');
select public.start_po_revision(tests.po(), 'Two more lengths of pipe');
reset role;
select tests.as_user('coord@mca.test');
select public.save_po_draft(tests.po(), tests.open_version(), null, null, '{}', tests.open_lines(1, '12'));
select public.submit_po(tests.po());
reset role;
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq(tests.b('08', 'pending_amount'), 200.00, 'revision pending is the difference');
  perform tests.eq(tests.b('09', 'pending_amount'), 0.00, 'unchanged line adds nothing');
  perform tests.eq((select change_amount from public.po_budget_impact(tests.po()) where code = '08'), 200.00, 'impact of revision');
  perform tests.eq((select po_amount from public.po_budget_impact(tests.po()) where code = '08'), 1000.00, 'current PO amount');
end $$;
select public.decide_po(tests.po(), 'approve');
do $$
begin
  perform tests.eq(tests.b('08', 'committed_amount'), 1200.00, '08 committed after revision');
  perform tests.eq(tests.b('08', 'pending_amount'), 0.00, 'nothing pending after approval');
  perform tests.eq(tests.alerts('08'), 3, '08 now crossed 100 too');
  perform tests.eq(tests.notes('pm@mca.test', 'budget_alert'), 5, 'alerts for 08 at 90 then 100');
end $$;
reset role;

-- Reading the tables directly follows the same rule.
select tests.as_user('coord@mca.test');
do $$
begin
  perform tests.eq((select count(*)::int from public.budget_lines), 0, 'coordinator reads no budget lines');
  perform tests.eq((select count(*)::int from public.budget_adjustments), 0, 'coordinator reads no adjustments');
  perform tests.eq((select count(*)::int from public.budget_alerts), 0, 'coordinator reads no alerts');
end $$;
reset role;
select tests.as_user('acct@mca.test');
do $$
begin
  perform tests.eq((select count(*)::int from public.budget_lines where project_id = tests.bproj()), 2, 'accounting reads budget lines');
  perform tests.expect_error(format($q$select public.cancel_budget_adjustment(%L)$q$, tests.adj('25-130-BA01')), '%permission%');
end $$;
reset role;
select tests.as_user('outsider@mca.test');
do $$
begin
  perform tests.expect_error(format($q$select public.request_budget_adjustment(gen_random_uuid(), %L, 'x', %L)$q$,
    tests.bproj(), jsonb_build_array(jsonb_build_object('cost_code_id', tests.cc('09'), 'amount', '1'))), '%not found%');
  perform tests.expect_error('select public.check_budget_alerts(tests.bproj())', '%permission denied%');
  perform tests.expect_error('select * from public.project_budget_position(tests.bproj())', '%permission denied%');
end $$;
reset role;

select 'test_04_budgets passed' as result;
