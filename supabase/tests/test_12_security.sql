-- Security rules checked on the whole database, so a later migration can't quietly break them.
-- Runs last.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

do $$
declare v text;
begin
  select string_agg(relname, ', ') into v from pg_class
  where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') and not relrowsecurity;
  perform tests.eq(v, null, 'every table has row level security');

  select string_agg(table_name || ' ' || privilege_type, ', ') into v from information_schema.role_table_grants
  where grantee = 'anon' and table_schema = 'public';
  perform tests.eq(v, null, 'anon has no table privileges');

  select string_agg(table_name || ' ' || privilege_type, ', ') into v from information_schema.role_table_grants
  where grantee = 'authenticated' and table_schema = 'public' and privilege_type <> 'SELECT';
  perform tests.eq(v, null, 'signed-in users can only read tables; writes go through functions');

  select string_agg(p.proname, ', ') into v from pg_proc p
  where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute');
  perform tests.eq(v, null, 'anon can run no function');

  select string_agg(p.proname, ', ') into v from pg_proc p
  where p.pronamespace = 'public'::regnamespace and (p.prosecdef or p.prokind = 'f')
    and not coalesce(p.proconfig::text[] && array['search_path=public'], false)
    and p.prolang <> (select oid from pg_language where lanname = 'c');
  perform tests.eq(v, null, 'every function pins its search path');

  select string_agg(relname, ', ') into v from pg_class
  where relnamespace = 'public'::regnamespace and relkind = 'v' and not coalesce(reloptions::text[] @> array['security_invoker=true'], false);
  perform tests.eq(v, null, 'every view runs as the caller');

  select string_agg(tablename || '.' || policyname, ', ') into v from pg_policies
  where schemaname = 'public' and (qual = 'true' or with_check = 'true' or not (roles <@ array['authenticated']::name[]));
  perform tests.eq(v, null, 'no policy is open to everyone');

  select string_agg(tgname, ', ') into v from pg_trigger
  where tgrelid = 'public.audit_logs'::regclass and not tgisinternal;
  perform tests.eq(v is not null and v like '%audit_logs_no_update%' and v like '%audit_logs_no_truncate%', true, 'audit log can''t be changed');
end $$;

-- Who can do what. A change here must be deliberate: update this list in the same change.
do $$
begin
  perform tests.eq((select string_agg(role_id || ':' || ps, E'\n' order by role_id) from (
      select role_id, string_agg(permission_key, ',' order by permission_key) ps from public.role_permissions group by role_id) x),
    $m$accounting:audit.view,finance.view,invoice.record,payment.record,po.close,reconcile.resolve,report.export,vendor.manage
administrator:audit.view,budget.edit,finance.view,grn.create,grn.return,invoice.record,numbering.configure,payment.record,po.approve,po.close,po.create,po.edit,po.issue,po.revise,po.submit,po.void,project.manage,reconcile.resolve,report.export,settings.manage,users.manage,vendor.manage,wo.create,wo.send
approver:finance.view,po.approve
junior_estimator:po.create,po.edit,po.submit
lead_estimator:finance.view,po.create,po.edit,po.submit
president:audit.view,budget.edit,finance.view,po.approve,po.void,report.export
procurement_manager:audit.view,finance.view,grn.create,grn.return,numbering.configure,po.approve,po.close,po.create,po.edit,po.issue,po.revise,po.submit,po.void,report.export,vendor.manage,wo.create,wo.send
project_coordinator:grn.create,grn.return,po.create,po.edit,po.submit,wo.create
project_manager:finance.view,grn.create,grn.return,po.approve,po.create,po.edit,po.issue,po.revise,po.submit,po.void,report.export,wo.create,wo.send
senior_management:audit.view,finance.view,po.approve,report.export
vice_president:audit.view,budget.edit,finance.view,po.approve,po.void,report.export$m$, 'role permission matrix');
end $$;

-- An account that isn't active sees nothing, not even role names.
insert into auth.users (email, raw_user_meta_data) values ('waiting@mca.test', '{"full_name":"Wes Waiting"}');
select tests.as_user('waiting@mca.test');
do $$
declare t text; n int;
begin
  for t in select relname from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'v')
           and has_table_privilege('authenticated', oid, 'select') and relname <> 'profiles' loop
    execute format('select count(*) from public.%I', t) into n;
    perform tests.eq(n, 0, 'inactive user reads nothing from ' || t);
  end loop;
  perform tests.eq((select count(*)::int from public.profiles), 1, 'inactive user sees only their own profile');
end $$;
reset role;

-- Reasons are capped.
do $$ begin
  perform tests.expect_error(format('update public.purchase_orders set void_reason = %L where po_number = %L', repeat('x', 2001), 'MCA-25-112-0002'),
    '%purchase_orders_void_reason_len%');
end $$;
