-- Tests for reporting. Runs after test_08 on the same database.
-- Projects: 25-112 and 25-130 (pm and coord are members), 25-118 (proc2 only).
\set ON_ERROR_STOP 1
set client_min_messages = warning;

-- An approver: finance.view on 25-130, but no report.export.
insert into auth.users (email, raw_user_meta_data) values ('appr@mca.test', '{"full_name":"Avery Approver"}');
update public.profiles set is_active = true where email = 'appr@mca.test';
insert into public.user_roles (user_id, role_id) select id, 'approver' from public.profiles where email = 'appr@mca.test';
insert into public.project_members (project_id, user_id)
select p.id, u.id from public.projects p, public.profiles u where p.job_number = '25-130' and u.email = 'appr@mca.test';

-- What po_summary says, for checking the reports add up. Superuser, so no filtering.
create or replace function tests.summary(p_col text, p_jobs text[]) returns numeric language plpgsql security definer as $$
declare v numeric;
begin
  execute format('select coalesce(sum(%I), 0) from public.po_summary where job_number = any($1)', p_col) into v using p_jobs;
  return v;
end $$;
create or replace function tests.proj(p_job text) returns uuid language sql security definer as $$
  select id from public.projects where job_number = p_job $$;
grant execute on all functions in schema tests to authenticated;

do $$
begin
  perform tests.eq(has_function_privilege('anon', 'public.report_projects()', 'execute'), false, 'anon can''t run reports');
  perform tests.eq(has_function_privilege('authenticated', 'public.report_guard(text)', 'execute'), false, 'guard is internal');
  perform tests.eq(has_function_privilege('authenticated', 'public.report_projects_visible()', 'execute'), false, 'visibility helper is internal');
  perform tests.eq(has_table_privilege('authenticated', 'public.report_runs', 'select'), false, 'run log is private');
end $$;

-- No finance.view, no reports.
select tests.as_user('coord@mca.test');
do $$
begin
  perform tests.expect_error('select * from public.report_projects()', '%permission%finance.view%');
  perform tests.expect_error('select * from public.report_ap_aging()', '%permission%finance.view%');
end $$;
reset role;

-- The PM sees the two projects they are on, and the figures match po_summary.
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq((select string_agg(job_number, ',' order by job_number) from public.report_projects()), '25-112,25-130', 'PM sees their projects');
  perform tests.eq((select sum(committed_amount) from public.report_projects()), tests.summary('committed_amount', '{25-112,25-130}'), 'committed matches');
  perform tests.eq((select sum(received_amount) from public.report_projects()), tests.summary('received_amount', '{25-112,25-130}'), 'received matches');
  perform tests.eq((select sum(invoiced_amount) from public.report_projects()), tests.summary('invoiced_amount', '{25-112,25-130}'), 'invoiced matches');
  perform tests.eq((select sum(paid_amount) from public.report_projects()), tests.summary('paid_amount', '{25-112,25-130}'), 'paid matches');
  perform tests.eq((select sum(committed_amount) from public.report_vendors()), (select sum(committed_amount) from public.report_projects()), 'vendors add up to projects');
  perform tests.eq((select sum(paid_amount) from public.report_vendors()), (select sum(paid_amount) from public.report_projects()), 'vendor paid adds up');
  perform tests.eq((select sum(committed_amount) from public.report_cost_codes()), (select sum(committed_amount) from public.report_projects()), 'cost codes add up to projects');
  perform tests.eq((select sum(committed_amount) from public.report_po_register()), (select sum(committed_amount) from public.report_projects()), 'register adds up');
  perform tests.eq((select count(*)::int from public.report_po_register() where job_number = '25-118'), 0, 'no other projects in the register');
end $$;
reset role;

-- The monthly running totals end where the project report is.
select tests.as_user('acct@mca.test');
do $$
declare m record;
begin
  select * into m from public.report_monthly(public.company_today() - 400, public.company_today()) order by month desc limit 1;
  perform tests.eq(m.committed_to_date, (select sum(committed_amount) from public.report_projects()), 'monthly committed to date');
  perform tests.eq(m.received_to_date, (select sum(received_amount) from public.report_projects()), 'monthly received to date');
  perform tests.eq(m.invoiced_to_date, (select sum(invoiced_amount) from public.report_projects()), 'monthly invoiced to date');
  perform tests.eq(m.paid_to_date, (select sum(paid_amount) from public.report_projects()), 'monthly paid to date');
  perform tests.eq((select count(*)::int from public.report_monthly('2026-01-15', '2026-12-31')), 12, 'one row per month');
  -- Starting later keeps the earlier activity in the running total.
  perform tests.eq((select committed_to_date from public.report_monthly(public.company_today(), public.company_today())),
    m.committed_to_date, 'running total includes what came before');
  perform tests.expect_error('select * from public.report_monthly(''2026-12-01'', ''2026-01-01'')', '%start date is after%');
  perform tests.expect_error('select * from public.report_monthly(null, ''2026-01-01'')', '%Pick a date range%');
  perform tests.expect_error('select * from public.report_po_register(p_status => ''lost'')', '%Unknown status%');
  perform tests.eq((select count(*)::int from public.report_po_register(p_status => 'closed')), 1, 'status filter');
  perform tests.eq((select count(*)::int from public.report_po_register(p_from => public.company_today() + 1)), 0, 'date filter');

  -- Aging and the vendor balance agree: invoiced less paid is what is open.
  perform tests.eq((select sum(open_payable) + sum(open_retainage) - sum(credit_open) from public.report_ap_aging()),
    (select sum(balance_amount) from public.report_vendors()), 'aging matches vendor balances');
  perform tests.eq((select bucket from public.report_ap_aging() where number = 'MCA-25-130-0001-INV05'), 'current', 'not yet due is current');
  perform tests.eq((select on_hold from public.report_ap_aging() where number = 'MCA-25-130-0001-INV05'), true, 'on hold flagged');
  perform tests.eq((select bucket from public.report_ap_aging() where number = 'MCA-25-130-0001-CN03'), 'credit', 'credit listed');
  perform tests.eq((select sum(amount) from public.report_payments() where status = 'posted'), 460.00, 'payments register total');
  perform tests.eq((select documents from public.report_payments() where number = 'PAY-2026-0003'), 'MCA-25-130-0001-INV01 (retainage)', 'payment shows what it paid');
end $$;
reset role;

-- Buckets follow the due date.
begin;
update public.vendor_invoices set invoice_date = public.company_today() - 75, due_date = public.company_today() - 45 where number = 'MCA-25-130-0001-INV05';
update public.vendor_invoices set invoice_date = public.company_today() - 150, due_date = public.company_today() - 120 where number = 'MCA-25-130-0001-INV06';
select tests.as_user('acct@mca.test');
do $$
begin
  perform tests.eq((select bucket || ' ' || days_past_due from public.report_ap_aging() where number = 'MCA-25-130-0001-INV05'), '31_60 45', '45 days past due');
  perform tests.eq((select bucket from public.report_ap_aging() where number = 'MCA-25-130-0001-INV06'), '90_plus', '120 days past due');
end $$;
rollback;

-- Cost codes: spending on a project with no budget is kept apart.
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq((select unbudgeted_committed from public.report_cost_codes() where code = '09'),
    (select committed_amount from public.report_cost_codes(tests.proj('25-112')) where code = '09'),
    '25-112 has no budget, so its spend is unbudgeted');
  perform tests.eq((select remaining_amount from public.report_cost_codes() where code = '09'),
    (select remaining_amount from public.report_cost_codes(tests.proj('25-130')) where code = '09'),
    'remaining comes from budgeted projects only');
  perform tests.expect_error(format('select * from public.report_cost_codes(%L)', tests.proj('25-118')), '%Project not found%');
end $$;
reset role;

-- An approver sees 25-130 only and can't export.
select tests.as_user('appr@mca.test');
do $$
begin
  perform tests.eq((select string_agg(job_number, ',') from public.report_projects()), '25-130', 'approver sees their project');
  perform tests.eq((select count(*)::int from public.report_vendors(gen_random_uuid())), 0, 'unknown project filter gives nothing');
  perform tests.expect_error($q$select public.log_report_export('projects', '{}', 1)$q$, '%permission%report.export%');
end $$;
reset role;

-- Export is audited.
select tests.as_user('acct@mca.test');
do $$
begin
  perform tests.expect_error($q$select public.log_report_export('everything', '{}', 1)$q$, '%Unknown report%');
  perform tests.expect_error($q$select public.log_report_export('projects', '[1]', 1)$q$, '%not valid%');
  perform public.log_report_export('ap_aging', '{"vendor":"all"}', 3);
end $$;
reset role;
do $$
begin
  perform tests.eq((select summary from public.audit_logs where action = 'export' order by id desc limit 1), 'Exported the ap aging report (3 rows)', 'export audited');
  perform tests.eq((select actor_id from public.audit_logs where action = 'export' order by id desc limit 1), tests.uid('acct@mca.test'), 'with who');
end $$;

-- The rate limit.
update public.app_settings set value = '3'::jsonb where key = 'report_calls_per_minute';
delete from public.report_runs;
select tests.as_user('acct@mca.test');
do $$
begin
  perform count(*) from public.report_projects();
  perform count(*) from public.report_vendors();
  perform count(*) from public.report_ap_aging();
  perform tests.expect_error('select * from public.report_projects()', '%Too many report requests%');
end $$;
reset role;
select tests.as_user('pm@mca.test');
do $$ begin perform count(*) from public.report_projects(); end $$; -- a different person isn't affected
reset role;
update public.app_settings set value = '60'::jsonb where key = 'report_calls_per_minute';
