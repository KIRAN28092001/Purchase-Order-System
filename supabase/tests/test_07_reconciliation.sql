-- Tests for reconciliation. Runs after test_06 on the same database.
-- On the 25-130 PO: line 1 is 12 x $100 with 4 received and 4 billed, line 2 is 5 x $100
-- with nothing received or billed. Everything billed so far is paid.
-- Items are checked by deferred triggers when a transaction commits, so each DO block
-- below commits before the next one looks at the results.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function tests.items(p_status text default 'open', p_kind text default '%') returns int
language sql security definer as $$
  select count(*)::int from public.reconciliation_items where po_id = tests.po() and status::text = p_status and kind like p_kind $$;
create or replace function tests.item() returns uuid language sql security definer as $$
  select id from public.reconciliation_items where po_id = tests.po() and status = 'open' order by opened_at limit 1 $$;
create or replace function tests.item_amount() returns numeric language sql security definer as $$
  select amount from public.reconciliation_items where po_id = tests.po() and status = 'open' order by opened_at limit 1 $$;
grant execute on all functions in schema tests to authenticated;
select set_config('tests.rpo', (select po.id::text from public.purchase_orders po join public.projects p on p.id = po.project_id
                                where p.job_number = '25-130'), false);

do $$
begin
  perform tests.eq(tests.items(), 0, 'nothing open after the payment tests');
  perform tests.eq(tests.items('cleared'), 2, 'items from the invoice tests cleared on their own');
  perform tests.eq((select bool_and(balanced) from public.vendor_balances), true, 'vendor ledger balances');
end $$;

-- Bill 2 of line 2, which hasn't arrived.
select tests.as_user('acct@mca.test');
do $$
declare r jsonb;
begin
  r := tests.inv('invoice', 'V-201', '[[2, "2"]]');
  perform tests.eq(r ->> 'status', 'on_hold', 'goes on hold');
end $$;
reset role;

do $$
begin
  perform tests.eq(tests.items('open', 'billed_not_received'), 1, 'billed not received is open');
  perform tests.eq(tests.item_amount(), 200.00, 'item amount is 2 x $100');
  perform tests.eq((select message from public.reconciliation_items where id = tests.item()), 'Line 2: 2 billed, 0 received', 'item message');
  perform tests.eq(tests.notes('acct@mca.test', 'reconciliation'), 3, 'accounting told (2 from the invoice tests)');
  perform tests.eq(tests.notes('admin@mca.test', 'reconciliation'), 3, 'admin told');
  perform tests.eq(tests.notes('pm@mca.test', 'reconciliation'), 0, 'PM not told, no reconcile.resolve');
  perform tests.eq((select open_items from public.po_reconciliation where po_id = tests.po()), 1::bigint, 'PO shows one open item');
  perform tests.eq((select ready_to_close from public.po_reconciliation where po_id = tests.po()), false, 'not ready to close');
  perform tests.eq((select bool_and(balanced) from public.vendor_balances), true, 'ledger balances with an invoice on hold');
  perform tests.eq((select balance from public.vendor_balances), 200.00, 'balance is the $200 on hold');
end $$;

-- Who can see the items.
select tests.as_user('coord@mca.test');
do $$
begin
  perform tests.eq((select count(*)::int from public.reconciliation_items), 0, 'coordinator sees no items');
  perform tests.eq((select count(*)::int from public.po_reconciliation where po_id = tests.po()), 1, 'coordinator sees the PO row');
end $$;
reset role;
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq((select count(*)::int from public.reconciliation_items where status = 'open'), 1, 'PM sees the item');
  perform tests.expect_error(format('select public.resolve_reconciliation_item(%L, %L)', tests.item(), 'fine'), '%permission%reconcile.resolve%');
end $$;
reset role;
select tests.as_user('outsider@mca.test');
do $$
begin
  perform tests.eq((select count(*)::int from public.reconciliation_items), 0, 'outsider sees nothing');
  perform tests.expect_error(format('select public.resolve_reconciliation_item(%L, %L)', tests.item(), 'fine'), '%not found%');
end $$;
reset role;
do $$
begin
  perform tests.eq(has_table_privilege('anon', 'public.reconciliation_items', 'select'), false, 'anon can''t read items');
  perform tests.eq(has_table_privilege('anon', 'public.po_reconciliation', 'select'), false, 'anon can''t read the PO view');
  perform tests.eq(has_table_privilege('authenticated', 'public.reconciliation_items', 'insert'), false, 'no direct inserts');
  perform tests.eq(has_table_privilege('authenticated', 'public.reconciliation_items', 'update'), false, 'no direct updates');
  perform tests.eq(has_function_privilege('anon', 'public.resolve_reconciliation_item(uuid, text)', 'execute'), false, 'anon can''t resolve');
  perform tests.eq(has_function_privilege('authenticated', 'public.reconcile_po(uuid)', 'execute'), false, 'reconcile_po is internal');
  perform tests.eq(has_function_privilege('authenticated', 'public.po_mismatches(uuid)', 'execute'), false, 'po_mismatches is internal');
end $$;

-- The PO can't be closed while the item is open.
select tests.as_user('admin@mca.test');
do $$
begin
  perform tests.expect_error(format('select public.close_po(%L, %L)', tests.po(), 'done'), '%Resolve the open reconciliation items on MCA-25-130-0001%');
end $$;
reset role;

-- Accounting accepts the difference with a reason.
select tests.as_user('acct@mca.test');
do $$
begin
  perform tests.expect_error(format('select public.resolve_reconciliation_item(%L, %L)', tests.item(), ' '), '%Give a reason%');
  perform public.resolve_reconciliation_item(tests.item(), 'Pump billed on shipment, arriving next week');
  perform tests.expect_error(format('select public.resolve_reconciliation_item(%L, %L)',
    (select id from public.reconciliation_items where status = 'resolved'), 'again'), '%already resolved%');
end $$;
reset role;

do $$
begin
  perform tests.eq(tests.items(), 0, 'nothing open after accepting');
  perform tests.eq(tests.items('resolved'), 1, 'one accepted');
  perform tests.eq((select resolution from public.reconciliation_items where status = 'resolved'), 'Pump billed on shipment, arriving next week', 'reason kept');
  perform tests.eq((select resolved_by from public.reconciliation_items where status = 'resolved'), tests.uid('acct@mca.test'), 'resolver kept');
  perform tests.eq((select count(*)::int from public.audit_logs where action = 'reconcile_resolve' and entity_id = tests.po()), 1, 'audit entry');
  -- Checking again doesn't reopen what was accepted at the same amount.
  perform public.reconcile_po(tests.po());
  perform tests.eq(tests.items(), 0, 'accepted item stays accepted');
end $$;

-- Billing one more makes the difference bigger, so it opens again.
select tests.as_user('acct@mca.test');
do $$ begin perform tests.inv('invoice', 'V-202', '[[2, "1"]]'); end $$;
reset role;
do $$
begin
  perform tests.eq(tests.items(), 1, 'bigger difference opens a new item');
  perform tests.eq(tests.item_amount(), 300.00, 'new amount is 3 x $100');
  perform tests.eq((select message from public.reconciliation_items where id = tests.item()), 'Line 2: 3 billed, 0 received', 'new message');
end $$;

-- A tolerance hides small differences.
update public.app_settings set value = '300'::jsonb where key = 'reconcile_tolerance_amount';
do $$ begin perform public.reconcile_po(tests.po()); end $$;
do $$ begin perform tests.eq(tests.items(), 0, 'inside tolerance clears'); end $$;
update public.app_settings set value = '0'::jsonb where key = 'reconcile_tolerance_amount';
do $$ begin perform public.reconcile_po(tests.po()); end $$;
do $$ begin perform tests.eq(tests.items(), 1, 'reopens without tolerance'); end $$;

-- Receiving 2 of line 2 shrinks it to $100.
select tests.as_user('coord@mca.test');
do $$ begin perform tests.rcv('receipt', '[[2, "2"]]'); end $$;
reset role;
do $$
begin
  perform tests.eq(tests.items(), 1, 'still open');
  perform tests.eq(tests.item_amount(), 100.00, 'amount follows the receipt');
end $$;

-- Receiving the third clears it.
select tests.as_user('coord@mca.test');
do $$ begin perform tests.rcv('receipt', '[[2, "1"]]'); end $$;
reset role;
do $$
begin
  perform tests.eq(tests.items(), 0, 'cleared by receiving');
  perform tests.eq((select cleared_at is not null from public.reconciliation_items where status = 'cleared' order by cleared_at desc limit 1), true, 'cleared time kept');
  perform tests.eq((select unbilled_amount from public.po_reconciliation where po_id = tests.po()), 0.00, 'nothing received and unbilled');
end $$;

-- Crediting more than is left unpaid leaves the vendor owing us.
-- Billed so far: $460 paid, plus $200 and $100 on hold. A $700 credit drops billing to $60.
select tests.as_user('acct@mca.test');
do $$
declare r jsonb;
begin
  r := tests.inv('credit_note', 'C-201', '[[1, "4"], [2, "3"]]');
  perform tests.eq(r ->> 'status', 'approved', 'credit approved');
end $$;
reset role;
do $$
begin
  perform tests.eq(tests.items('open', 'vendor_credit'), 1, 'vendor credit is open');
  perform tests.eq(tests.item_amount(), 400.00, 'paid $460, billed $60');
  perform tests.eq(tests.items('open', 'billed_not_received'), 0, 'nothing billed past received');
  perform tests.eq((select balance from public.vendor_balances), -400.00, 'vendor owes $400');
  perform tests.eq((select bool_and(balanced) from public.vendor_balances), true, 'ledger balances with the vendor owing');
end $$;

select tests.as_user('admin@mca.test');
do $$
begin
  perform tests.expect_error(format('select public.close_po(%L, %L)', tests.po(), 'done'), '%Resolve the open reconciliation items%');
  perform public.resolve_reconciliation_item(tests.item(), 'Vendor will refund by check');
  perform public.close_po(tests.po(), 'Job done');
end $$;
reset role;
do $$ begin perform tests.eq(tests.status(), 'closed', 'closed once nothing is open'); end $$;
