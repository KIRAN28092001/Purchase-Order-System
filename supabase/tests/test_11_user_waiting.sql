-- People who signed in without an invite wait for approval like invited people do.
-- Runs after test_11_user_invites (which makes walk.in@mca.test) and test_11_user_removal.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

do $$ begin
  perform tests.eq(has_function_privilege('anon', 'public.approve_user(uuid, text[])', 'execute'), false, 'the public can''t approve');
  perform tests.eq(has_function_privilege('authenticated', 'public.is_waiting_user(uuid)', 'execute'), false, 'the check is internal');
end $$;

-- Not waiting until they've signed in or confirmed their email.
select tests.as_user('admin@mca.test');
do $$ begin
  perform tests.eq((select count(*)::int from public.waiting_users() where email = 'walk.in@mca.test'), 0, 'not listed before signing in');
end $$;
reset role;
update auth.users set last_sign_in_at = now() where email = 'walk.in@mca.test';

-- They ask from the waiting screen: only people who manage users are told, once.
select tests.as_user('walk.in@mca.test');
do $$ begin
  perform tests.eq(public.request_approval(), true, 'asked');
  perform public.request_approval();
end $$;
reset role;
do $$ begin
  perform tests.eq((select count(*)::int from public.notifications n where n.type = 'user_approval' and n.entity_id = tests.uid('walk.in@mca.test')
    and n.user_id = tests.uid('admin@mca.test')), 1, 'admin told once');
  perform tests.eq((select count(*)::int from public.notifications n where n.type = 'user_approval' and n.entity_id = tests.uid('walk.in@mca.test')
    and n.user_id = tests.uid('pm@mca.test')), 0, 'PM not told');
end $$;

-- Listed for the admin, not for others.
select tests.as_user('pm@mca.test');
do $$ begin perform tests.expect_error('select * from public.waiting_users()', '%permission%'); end $$;
reset role;
select tests.as_user('admin@mca.test');
do $$
declare u uuid := tests.uid('walk.in@mca.test');
begin
  perform tests.eq((select count(*)::int from public.waiting_users() where id = u), 1, 'listed');
  -- Someone active, removed or invited isn't waiting.
  perform tests.expect_error(format('select public.approve_user(%L, array[''viewer''])', tests.uid('pm@mca.test')), '%isn''t waiting%');
  perform tests.expect_error(format('select public.approve_user(%L, array[]::text[])', u), '%at least one role%');
  perform public.approve_user(u, array['viewer']);
  perform tests.eq((select is_active from public.profiles where id = u), true, 'active');
  perform tests.eq((select array_agg(role_id)::text from public.user_roles where user_id = u), '{viewer}', 'given the role');
  perform tests.eq((select count(*)::int from public.waiting_users() where id = u), 0, 'no longer listed');
  perform tests.expect_error(format('select public.approve_user(%L, array[''viewer''])', u), '%isn''t waiting%');
end $$;
reset role;
do $$ begin
  perform tests.eq((select count(*)::int from public.notifications where type = 'user_approved' and user_id = tests.uid('walk.in@mca.test')), 1, 'they''re told');
  perform tests.eq((select count(*)::int from public.audit_logs where action = 'approve_user' and entity_id = tests.uid('walk.in@mca.test')), 1, 'logged');
end $$;

-- Once approved, the waiting screen doesn't call anyone.
select tests.as_user('walk.in@mca.test');
do $$ begin perform tests.eq(public.request_approval(), false, 'nothing to ask'); end $$;
reset role;
