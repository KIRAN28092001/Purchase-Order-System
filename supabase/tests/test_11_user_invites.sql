-- Tests for inviting people: who may invite, the invite record, the account Auth makes
-- staying inactive until approved, sending again, accepting, approving and cancelling.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

do $$ begin
  perform tests.eq(has_function_privilege('authenticated', 'public.finish_user_invite(uuid, text)', 'execute'), false, 'only the function records a sent invite');
  perform tests.eq(has_function_privilege('anon', 'public.begin_user_invite(text, text, text[], text, uuid)', 'execute'), false, 'the public can''t invite');
  perform tests.eq(has_table_privilege('authenticated', 'public.user_invites', 'select'), false, 'invites are read through admin_invites');
end $$;

-- Only someone who manages users can invite.
select tests.as_user('pm@mca.test');
do $$ begin
  perform tests.expect_error($q$select public.begin_user_invite('new.hire@mca.test', 'New Hire', array['project_manager'])$q$, '%permission%');
  perform tests.expect_error($q$select public.admin_invites()$q$, '%permission%');
end $$;
reset role;

select tests.as_user('admin@mca.test');
do $$
declare r jsonb;
begin
  perform tests.expect_error($q$select public.begin_user_invite('not-an-email', 'New Hire', array['project_manager'])$q$, '%valid email%');
  perform tests.expect_error($q$select public.begin_user_invite('new.hire@mca.test', 'N', array['project_manager'])$q$, '%their name%');
  perform tests.expect_error($q$select public.begin_user_invite('new.hire@mca.test', 'New Hire', array[]::text[])$q$, '%at least one role%');
  perform tests.expect_error($q$select public.begin_user_invite('new.hire@mca.test', 'New Hire', array['king'])$q$, '%Unknown role%');
  perform tests.expect_error($q$select public.begin_user_invite('pm@mca.test', 'Pat', array['accounting'])$q$, '%already has an account%');
  r := public.begin_user_invite(' New.Hire@MCA.test ', 'New Hire', array['project_manager', 'project_coordinator'], 'Project engineer',
    (select id from public.departments where name = 'Project Management'));
  perform tests.eq(r ->> 'email', 'new.hire@mca.test', 'address cleaned up');
  perform tests.eq((r ->> 'again')::boolean, false, 'first invite');
end $$;
reset role;

-- The Edge Function then asks Auth to send it, and Auth makes the account.
set role service_role;
do $$ begin perform public.finish_user_invite((select id from public.user_invites where email = 'new.hire@mca.test'), null); end $$;
reset role;
insert into auth.users (email, raw_user_meta_data) values ('new.hire@mca.test', '{"full_name":"New Hire"}');
do $$
declare u uuid := (select id from auth.users where email = 'new.hire@mca.test');
begin
  perform tests.eq((select is_active from public.profiles where id = u), false, 'starts inactive');
  perform tests.eq((select job_title from public.profiles where id = u), 'Project engineer', 'job title from the invite');
  perform tests.eq((select count(*)::int from public.user_roles where user_id = u), 0, 'no roles until approved');
  perform tests.eq((select user_id from public.user_invites where email = 'new.hire@mca.test'), u, 'invite linked to the account');
  perform tests.eq((select count(*)::int from public.audit_logs where action = 'invite'), 2, 'invite logged');
end $$;

-- Not accepted yet: shown as waiting, and sending again updates the roles.
select tests.as_user('admin@mca.test');
do $$
declare r jsonb; u uuid := tests.uid('new.hire@mca.test');
begin
  perform tests.eq((select accepted from public.admin_invites() where email = 'new.hire@mca.test'), false, 'waiting');
  perform tests.eq((select send_count from public.admin_invites() where email = 'new.hire@mca.test'), 1, 'sent once');
  perform tests.expect_error(format('select public.approve_user_invite(%L, array[%L])', (select id from public.admin_invites() where email = 'new.hire@mca.test'), 'viewer'), '%hasn''t accepted%');
  r := public.begin_user_invite('new.hire@mca.test', 'New Hire', array['procurement_manager']);
  perform tests.eq((r ->> 'again')::boolean, true, 'sent again');
  perform tests.eq((select roles from public.admin_invites() where email = 'new.hire@mca.test'), array['procurement_manager'], 'invite roles updated');
  perform tests.eq((select is_active from public.profiles where id = u), false, 'still inactive');
  perform tests.eq((select count(*)::int from public.admin_invites() where email = 'new.hire@mca.test'), 1, 'still one invite');
end $$;
reset role;

-- Accepted: they wait for approval, and the approvers are told once.
update auth.users set email_confirmed_at = now(), last_sign_in_at = now() where email = 'new.hire@mca.test';
select tests.as_user('new.hire@mca.test');
do $$ begin
  perform tests.eq(public.request_approval(), true, 'asks for approval');
  perform tests.eq(public.request_approval(), true, 'asking again is fine');
  perform tests.expect_error($q$select public.approve_user_invite((select id from public.user_invites limit 1), array['administrator'])$q$, '%permission%');
end $$;
reset role;
do $$ begin
  perform tests.eq((select count(*)::int from public.notifications where type = 'user_approval' and user_id = tests.uid('admin@mca.test')), 1, 'admin told once');
  perform tests.eq((select count(*)::int from public.notifications where type = 'user_approval' and user_id = tests.uid('pm@mca.test')), 0, 'PM isn''t an approver');
end $$;
select tests.as_user('admin@mca.test');
do $$
declare i uuid := (select id from public.admin_invites() where email = 'new.hire@mca.test'); u uuid := tests.uid('new.hire@mca.test');
begin
  perform tests.eq((select accepted from public.admin_invites() where id = i), true, 'accepted');
  perform tests.expect_error($q$select public.begin_user_invite('new.hire@mca.test', 'New Hire', array['accounting'])$q$, '%already has an account%');
  perform tests.expect_error(format('select public.approve_user_invite(%L, %L)', i, '{}'), '%at least one role%');
  perform public.approve_user_invite(i, array['project_manager', 'project_coordinator']);
  perform tests.eq((select is_active from public.profiles where id = u), true, 'active once approved');
  perform tests.eq((select string_agg(role_id, ',' order by role_id) from public.user_roles where user_id = u), 'project_coordinator,project_manager', 'with the approved roles');
  perform tests.eq((select granted_by from public.user_roles where user_id = u limit 1), tests.uid('admin@mca.test'), 'granted by the approver');
  perform tests.eq((select count(*)::int from public.admin_invites() where id = i), 0, 'no longer listed');
  perform tests.expect_error(format('select public.approve_user_invite(%L, array[%L])', i, 'viewer'), '%Invite not found%');
end $$;
reset role;
do $$ begin
  perform tests.eq((select count(*)::int from public.notifications where type = 'user_approved' and user_id = tests.uid('new.hire@mca.test')), 1, 'they are told');
end $$;

-- Cancel an invite nobody accepted: the account Auth made is switched off.
select tests.as_user('admin@mca.test');
do $$ begin perform public.begin_user_invite('temp.help@mca.test', 'Temp Help', array['accounting']); end $$;
reset role;
insert into auth.users (email) values ('temp.help@mca.test');
select tests.as_user('admin@mca.test');
do $$
declare u uuid := tests.uid('temp.help@mca.test');
begin
  perform tests.eq((select is_active from public.profiles where id = u), false, 'temp starts inactive');
  perform public.cancel_user_invite((select id from public.admin_invites() where email = 'temp.help@mca.test'));
  perform tests.eq((select is_active from public.profiles where id = u), false, 'switched off');
  perform tests.eq((select count(*)::int from public.user_roles where user_id = u), 0, 'roles removed');
  perform tests.eq((select count(*)::int from public.admin_invites() where email = 'temp.help@mca.test'), 0, 'no longer listed');
  -- Invited again later: the same account gets a new invite, still waiting for approval.
  perform public.begin_user_invite('temp.help@mca.test', 'Temp Help', array['project_coordinator']);
  perform tests.eq((select user_id from public.admin_invites() where email = 'temp.help@mca.test'), u, 'linked to the same account');
  perform tests.eq((select is_active from public.profiles where id = u), false, 'still off until approved');
end $$;
reset role;

-- Anyone signing up without an invite still starts inactive with no role.
insert into auth.users (email) values ('walk.in@mca.test');
do $$ begin
  perform tests.eq((select is_active from public.profiles where email = 'walk.in@mca.test'), false, 'uninvited starts inactive');
  perform tests.eq((select count(*)::int from public.user_roles where user_id = tests.uid('walk.in@mca.test')), 0, 'uninvited has no role');
end $$;
