-- Tests for the web app read helpers. Runs after test_01 on the same database.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

-- Revision PO 'k' for the PM: a draft by the coordinator awaiting PM approval.
select tests.as_user('coord@mca.test');
do $$
declare r jsonb;
begin
  r := public.create_po(gen_random_uuid(), (select id from public.projects where job_number='25-112'),
         (select id from public.vendors limit 1), null, '{"description":"Queue test"}',
         jsonb_build_array(jsonb_build_object('description','x','quantity','1','unit','EA','unit_price','50',
           'cost_code_id',(select id from public.cost_codes where code='08'))));
  perform set_config('tests.q', r ->> 'id', false);
  perform tests.eq((public.po_actions((r ->> 'id')::uuid) ->> 'edit')::boolean, true, 'coordinator can edit own draft');
  perform tests.eq((public.po_actions((r ->> 'id')::uuid) ->> 'decide')::boolean, false, 'draft not decidable');
  perform public.submit_po((r ->> 'id')::uuid);
  perform tests.eq((public.po_actions((r ->> 'id')::uuid) ->> 'edit')::boolean, false, 'no edit under review');
  perform tests.eq((public.my_access() -> 'permissions') ? 'po.create', true, 'my_access lists permissions');
  perform tests.eq((public.my_access() ->> 'company_wide')::boolean, false, 'coordinator is project-scoped');
  perform tests.eq((select count(*)::int from public.po_history((r ->> 'id')::uuid)), 2, 'history readable by requester');
end $$;
reset role;

select tests.as_user('pm@mca.test');
do $$ begin
  perform tests.eq((select count(*)::int from public.my_approval_queue() q where q = current_setting('tests.q')::uuid), 1, 'in PM queue');
  perform tests.eq((public.po_actions(current_setting('tests.q')::uuid) ->> 'decide')::boolean, true, 'PM can decide');
  perform tests.eq((select committed_amount from public.project_summary where job_number = '25-112') > 0, true, 'project summary');
end $$;
reset role;

select tests.as_user('proc@mca.test');
do $$ begin
  perform tests.eq((select count(*)::int from public.my_approval_queue() q where q = current_setting('tests.q')::uuid), 0, 'not in Procurement queue');
end $$;
reset role;

select tests.as_user('outsider@mca.test');
do $$ begin
  perform tests.eq(public.po_actions(current_setting('tests.q')::uuid), '{}'::jsonb, 'outsider gets no actions');
  perform tests.eq((select count(*)::int from public.po_history(current_setting('tests.q')::uuid)), 0, 'outsider sees no history');
  perform tests.eq((select count(*)::int from public.project_summary), 0, 'outsider sees no project totals');
end $$;
reset role;
select 'test_02_app_support passed' as result;
