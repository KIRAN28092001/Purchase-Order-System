-- Tests for the notification email queue. Runs after test_10 on the same database.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

do $$
begin
  perform tests.eq(has_function_privilege('authenticated', 'public.claim_notification_emails(int)', 'execute'), false, 'users can''t claim emails');
  perform tests.eq(has_function_privilege('service_role', 'public.claim_notification_emails(int)', 'execute'), true, 'the function claims as service_role');
  perform tests.eq(has_function_privilege('authenticated', 'public.finish_notification_emails(uuid[], jsonb)', 'execute'), false, 'users can''t mark emails sent');
  perform tests.eq(has_function_privilege('authenticated', 'public.kick_notification_emails()', 'execute'), false, 'users can''t trigger the sender');
  perform tests.eq(has_function_privilege('authenticated', 'public.set_notification_email(text, boolean)', 'execute'), true, 'users set their email choice');
end $$;

-- Start from an empty queue.
update public.notifications set email_status = 'skipped' where email_status in ('pending', 'sending');

-- A person turns budget emails off: still in the app, no email.
select tests.as_user('pm@mca.test');
do $$
begin
  perform public.set_notification_email('budgets', false);
  perform public.set_notification_email('approvals', true);
  perform tests.expect_error($q$select public.set_notification_email('lunch', false)$q$, '%Unknown notification type%');
  perform tests.expect_error($q$select public.notification_email_status()$q$, '%permission%settings.manage%');
end $$;
reset role;
do $$
begin
  perform public.notify(tests.uid('pm@mca.test'), 'budget_alert', 'Budget email off', null, '/projects', null, null, 'mail:1', true);
  perform tests.eq((select email_status from public.notifications where dedupe_key = 'mail:1'), 'skipped', 'email off, in the app only');
  perform public.notify(tests.uid('pm@mca.test'), 'po_approval_assigned', 'Approve this', 'Body', '/purchase-orders/x', null, null, 'mail:2', true);
  perform tests.eq((select email_status from public.notifications where dedupe_key = 'mail:2'), 'pending', 'approval email queued');
  perform public.notify(tests.uid('acct@mca.test'), 'invoice_hold', 'Hold', null, null, null, null, 'mail:3', true);
  perform public.notify(tests.uid('vp@mca.test'), 'invoice_hold', 'Hold', null, null, null, null, 'mail:4', false);
  perform tests.eq((select email_status from public.notifications where dedupe_key = 'mail:4'), 'skipped', 'no email asked for');
end $$;

-- Approvals can't be turned off in the app, even by writing the table.
do $$ begin
  perform tests.expect_error(format('insert into public.notification_prefs (user_id, category, in_app) values (%L, ''approvals'', false)',
    tests.uid('vp@mca.test')), '%notification_prefs_approvals_in_app%');
end $$;

-- Claim, send, fail and retry.
set role service_role;
do $$
declare
  c record; v_ids uuid[];
begin
  select array_agg(id) into v_ids from public.claim_notification_emails(10);
  perform tests.eq(coalesce(array_length(v_ids, 1), 0), 2, 'two emails claimed');
  perform tests.eq((select to_email from public.claim_notification_emails(10) limit 1), null, 'claimed ones aren''t claimed again');
  select * into c from public.notifications where dedupe_key = 'mail:2';
  perform tests.eq(c.email_status, 'sending', 'marked sending');
  perform public.finish_notification_emails(array[c.id], jsonb_build_array(jsonb_build_object('id',
    (select id from public.notifications where dedupe_key = 'mail:3'), 'error', 'Mailbox full')));
  perform tests.eq((select email_status from public.notifications where dedupe_key = 'mail:2'), 'sent', 'sent');
  perform tests.eq((select emailed_at is not null from public.notifications where dedupe_key = 'mail:2'), true, 'with the time');
  perform tests.eq((select email_status || ' ' || email_error from public.notifications where dedupe_key = 'mail:3'), 'pending Mailbox full', 'failure goes back to the queue');
  -- Two more failures and it stops.
  for i in 1..2 loop
    perform public.claim_notification_emails(10);
    perform public.finish_notification_emails('{}', jsonb_build_array(jsonb_build_object('id',
      (select id from public.notifications where dedupe_key = 'mail:3'), 'error', 'Mailbox full')));
  end loop;
  perform tests.eq((select email_status || ' ' || email_attempts from public.notifications where dedupe_key = 'mail:3'), 'failed 3', 'gives up after 3 tries');
  perform tests.eq((select count(*)::int from public.claim_notification_emails(10)), 0, 'nothing left');
end $$;
reset role;

-- Stuck in sending for 15 minutes: tried again. Older than 2 days: dropped. Inactive person: dropped.
do $$
begin
  perform public.notify(tests.uid('acct@mca.test'), 'invoice_hold', 'Stuck', null, null, null, null, 'mail:5', true);
  update public.notifications set email_status = 'sending', email_attempts = 1, email_claimed_at = now() - interval '20 minutes' where dedupe_key = 'mail:5';
  perform public.notify(tests.uid('acct@mca.test'), 'invoice_hold', 'Old', null, null, null, null, 'mail:6', true);
  update public.notifications set created_at = now() - interval '3 days' where dedupe_key = 'mail:6';
  perform public.notify(tests.uid('vp@mca.test'), 'invoice_hold', 'Left', null, null, null, null, 'mail:7', true);
  update public.profiles set is_active = false where email = 'vp@mca.test';
end $$;
set role service_role;
do $$
begin
  perform tests.eq((select string_agg(title, ',') from public.claim_notification_emails(10)), 'Stuck', 'stuck email retried, the rest dropped');
  perform tests.eq((select app_url from public.claim_notification_emails(1) union all select 'x' limit 1), 'x', 'nothing else queued');
end $$;
reset role;
do $$
begin
  perform tests.eq((select email_status || ': ' || email_error from public.notifications where dedupe_key = 'mail:6'), 'skipped: Not sent: older than 2 days', 'old dropped');
  perform tests.eq((select email_status || ': ' || email_error from public.notifications where dedupe_key = 'mail:7'), 'skipped: Not sent: user inactive', 'inactive dropped');
end $$;
update public.profiles set is_active = true where email = 'vp@mca.test';

-- The admin's status view.
select tests.as_user('admin@mca.test');
do $$
declare s jsonb := public.notification_email_status();
begin
  perform tests.eq((s ->> 'enabled')::boolean, true, 'email on');
  perform tests.eq((s ->> 'sent_24h')::int, 1, 'one sent today');
  perform tests.eq((s ->> 'failed_7d')::int, 1, 'one failed this week');
end $$;
reset role;
