-- Tests for removing people: who may, what blocks it, what it takes away, and restoring.
-- Runs after test_11_user_invites on the same database.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

do $$ begin
  perform tests.eq(has_function_privilege('anon', 'public.remove_user(uuid, text)', 'execute'), false, 'the public can''t remove users');
  perform tests.eq(has_function_privilege('authenticated', 'public.user_blockers(uuid)', 'execute'), false, 'blockers are internal');
end $$;

select tests.as_user('pm@mca.test');
do $$ begin
  perform tests.expect_error(format('select public.remove_user(%L, %L)', tests.uid('new.hire@mca.test'), 'Left'), '%permission%');
end $$;
reset role;

select tests.as_user('admin@mca.test');
do $$
declare u uuid := tests.uid('new.hire@mca.test'); r jsonb;
begin
  perform tests.expect_error(format('select public.remove_user(%L, %L)', tests.uid('admin@mca.test'), 'Testing'), '%your own account%');
  perform tests.expect_error(format('select public.remove_user(%L, %L)', u, ''), '%reason%');
  -- Still the project manager on an open job: refused, and says which.
  perform tests.expect_error(format('select public.remove_user(%L, %L)', tests.uid('pm@mca.test'), 'Left'), '%project manager on%Pick another%');
  r := public.remove_user(u, 'Left the company');
  perform tests.eq((r ->> 'already')::boolean, false, 'removed');
  perform tests.eq((public.remove_user(u, 'again') ->> 'already')::boolean, true, 'removing again is harmless');
  perform tests.expect_error(format('select public.admin_set_user(%L, true)', u), '%Restore them first%');
end $$;
reset role;
do $$
declare u uuid := tests.uid('new.hire@mca.test');
begin
  perform tests.eq((select is_active from public.profiles where id = u), false, 'inactive');
  perform tests.eq((select removed_at is not null from public.profiles where id = u), true, 'marked removed');
  perform tests.eq((select remove_reason from public.profiles where id = u), 'Left the company', 'reason kept');
  perform tests.eq((select count(*)::int from public.user_roles where user_id = u), 0, 'roles taken away');
  perform tests.eq((select count(*)::int from public.project_members where user_id = u), 0, 'no project access');
  perform tests.eq((select count(*)::int from public.audit_logs where action = 'remove_user' and entity_id = u), 1, 'logged once');
end $$;

-- Restoring brings them back to the list, still off until someone edits them.
select tests.as_user('admin@mca.test');
do $$
declare u uuid := tests.uid('new.hire@mca.test');
begin
  perform public.restore_user(u);
  perform tests.eq((select removed_at from public.profiles where id = u), null, 'restored');
  perform tests.eq((select is_active from public.profiles where id = u), false, 'still inactive');
  perform public.admin_set_user(u, true);
  perform tests.eq((select is_active from public.profiles where id = u), true, 'can be switched on after restoring');
  perform tests.expect_error(format('select public.restore_user(%L)', u), '%User not found%');
end $$;
reset role;
