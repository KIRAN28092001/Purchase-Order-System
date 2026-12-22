-- Tests for notification settings and the daily reminders. Runs after test_09 on the same database.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function tests.note_count(p_email text, p_type text) returns int language sql security definer as $$
  select count(*)::int from public.notifications where user_id = tests.uid(p_email) and type = p_type $$;
grant execute on all functions in schema tests to authenticated;

do $$
begin
  perform tests.eq(has_function_privilege('authenticated', 'public.run_notification_reminders()', 'execute'), false, 'users can''t run the reminder job');
  perform tests.eq(has_function_privilege('service_role', 'public.run_notification_reminders()', 'execute'), true, 'the job runs as service_role');
  perform tests.eq(has_function_privilege('authenticated', 'public.notify(uuid, text, text, text, text, text, uuid, text, boolean)', 'execute'), false, 'notify stays internal');
  perform tests.eq(has_function_privilege('anon', 'public.set_notification_pref(text, boolean)', 'execute'), false, 'anon can''t change settings');
  perform tests.eq(has_table_privilege('authenticated', 'public.notification_prefs', 'insert'), false, 'settings change only through the function');
  perform tests.eq(public.notification_category('po_approval_assigned'), 'approvals', 'approval category');
  perform tests.eq(public.notification_category('payables_due'), 'invoices', 'payables category');
end $$;

-- Settings: one person turns a category off; approvals can't be turned off.
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.expect_error($q$select public.set_notification_pref('approvals', false)$q$, '%can''t be turned off%');
  perform tests.expect_error($q$select public.set_notification_pref('lunch', false)$q$, '%Unknown notification type%');
  perform public.set_notification_pref('my_pos', false);
  perform tests.eq((select count(*)::int from public.notification_prefs), 1, 'sees own setting');
end $$;
reset role;
do $$
declare v int := tests.note_count('pm@mca.test', 'po_receipt');
begin
  perform public.notify(tests.uid('pm@mca.test'), 'po_receipt', 'Test receipt', null, null, null, null, 'test:muted', false);
  perform tests.eq(tests.note_count('pm@mca.test', 'po_receipt'), v, 'a category turned off is skipped');
  perform public.notify(tests.uid('pm@mca.test'), 'po_approval_assigned', 'Test approval', null, null, null, null, 'test:approval', false);
  perform tests.eq(tests.note_count('pm@mca.test', 'po_approval_assigned') > 0, true, 'other categories still arrive');
end $$;
select tests.as_user('pm@mca.test');
do $$ begin perform public.set_notification_pref('my_pos', true); end $$;
reset role;
do $$
declare v int := tests.note_count('pm@mca.test', 'po_receipt');
begin
  perform public.notify(tests.uid('pm@mca.test'), 'po_receipt', 'Test receipt', null, null, null, null, 'test:unmuted', false);
  perform tests.eq(tests.note_count('pm@mca.test', 'po_receipt'), v + 1, 'turned back on');
end $$;

-- Mark all read touches only the caller's own.
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq(public.mark_all_notifications_read() > 0, true, 'marks the PM''s unread');
  perform tests.eq((select count(*)::int from public.notifications where not is_read), 0, 'none unread for the PM');
end $$;
reset role;
do $$ begin
  perform tests.eq((select count(*)::int from public.notifications where not is_read and user_id = tests.uid('acct@mca.test')) > 0, true, 'others untouched');
end $$;

-- The daily job. Setup changes bypass the guards and are rolled back afterwards.
begin;
set local session_replication_role = replica;
update public.po_revisions set submitted_at = now() - interval '3 days'
  where status = 'under_review' and po_id = (select id from public.purchase_orders where po_number = 'MCA-25-112-0004');
update public.vendor_invoices set status = 'approved', invoice_date = public.company_today() - 33, due_date = public.company_today() - 3 where number = 'MCA-25-130-0001-INV05';
insert into public.vendor_tax_info (vendor_id, insurance_expires_on)
  select id, public.company_today() + 10 from public.vendors where name = 'Pacific Pool Supply'
  on conflict (vendor_id) do update set insurance_expires_on = excluded.insurance_expires_on;
update public.po_revisions r set required_date = public.company_today() - 10
  from public.purchase_orders po where po.id = r.po_id and po.po_number = 'MCA-25-112-0007' and r.revision_no = po.approved_revision_no;
insert into public.notifications (user_id, type, title, is_read, created_at)
  values (tests.uid('pm@mca.test'), 'other', 'Old and read', true, now() - interval '400 days');
set local session_replication_role = origin;

do $$
declare r jsonb;
begin
  r := public.run_notification_reminders();
  perform tests.eq((r ->> 'purged')::int, 1, 'old read notification purged');
  perform tests.eq((select count(*)::int from public.notifications where type = 'approval_reminder'
    and title like 'MCA-25-112-0004%') > 0, true, 'approver reminded after 3 days');
  perform tests.eq((select title from public.notifications where type = 'payables_due' and user_id = tests.uid('acct@mca.test')),
    '1 invoice is past due', 'accounting told of the past-due invoice');
  perform tests.eq(tests.note_count('coord@mca.test', 'payables_due'), 0, 'only people who can pay');
  perform tests.eq((select title from public.notifications where type = 'vendor_expiry' and user_id = tests.uid('acct@mca.test')),
    'Pacific Pool Supply''s insurance expires ' || to_char(public.company_today() + 10, 'FMMon FMDD, YYYY'), 'insurance warning');
  perform tests.eq((select count(*)::int from public.notifications where type = 'delivery_overdue' and title like 'MCA-25-112-0007%'), 1, 'late delivery to the requester');

  -- Running again the same day sends nothing new.
  r := public.run_notification_reminders();
  perform tests.eq((r ->> 'sent')::int, 0, 'second run sends nothing');
end $$;

-- Expired is a new notice; a changed payables list is a new summary; a muted category gets nothing.
set local session_replication_role = replica;
update public.vendor_tax_info set insurance_expires_on = public.company_today() - 1;
update public.vendor_invoices set status = 'approved', invoice_date = public.company_today() - 28, due_date = public.company_today() + 2 where number = 'MCA-25-130-0001-INV06';
set local session_replication_role = origin;
insert into public.notification_prefs (user_id, category, in_app) values (tests.uid('admin@mca.test'), 'invoices', false);
do $$
declare v_admin int := tests.note_count('admin@mca.test', 'payables_due');
begin
  perform public.run_notification_reminders();
  perform tests.eq((select count(*)::int from public.notifications where type = 'vendor_expiry' and user_id = tests.uid('acct@mca.test')
    and title = 'Pacific Pool Supply''s insurance expired'), 1, 'expired notice');
  perform tests.eq(tests.note_count('acct@mca.test', 'payables_due'), 2, 'new summary when the list changes');
  perform tests.eq(tests.note_count('admin@mca.test', 'payables_due'), v_admin, 'muted person skipped');
end $$;
rollback;
