-- Tests for goods received and returns. Runs after test_01 and test_02 on the same database.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function tests.po() returns uuid language sql as $$ select current_setting('tests.rpo')::uuid $$;
create or replace function tests.key(p_line int) returns uuid language sql as $$
  select line_key from public.po_receiving where po_id = tests.po() and line_no = p_line $$;
create or replace function tests.net(p_line int) returns numeric language sql as $$
  select net_qty from public.po_receiving where po_id = tests.po() and line_no = p_line $$;
create or replace function tests.status() returns text language sql as $$
  select status::text from public.purchase_orders where id = tests.po() $$;
-- Receive or return: lines as '[[line_no, qty], ...]'.
create or replace function tests.rcv(p_kind text, p_lines jsonb, p_reason text default null, p_key uuid default gen_random_uuid())
returns jsonb language sql as $$
  select public.record_goods_receipt(p_key, tests.po(), p_kind::public.receipt_kind, current_date, 'PS-1', null, p_reason,
    (select jsonb_agg(jsonb_build_object('line_key', tests.key((e ->> 0)::int), 'quantity', e ->> 1)) from jsonb_array_elements(p_lines) e))
$$;
-- Lines of the open revision as save_po_draft input, with one line's quantity changed.
create or replace function tests.open_lines(p_line int default null, p_qty text default null, p_drop int default null)
returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('line_key', l.line_key, 'description', l.description,
           'quantity', case when l.line_no = p_line then p_qty else l.quantity::text end, 'unit', l.unit,
           'unit_price', l.unit_price::text, 'cost_code_id', l.cost_code_id) order by l.line_no)
  from public.po_lines l join public.po_revisions r on r.id = l.revision_id
  where r.po_id = tests.po() and r.status in ('draft', 'revision_requested') and l.line_no is distinct from p_drop
$$;
create or replace function tests.open_version() returns int language sql as $$
  select version from public.po_revisions where po_id = tests.po() and status in ('draft', 'revision_requested') $$;
grant execute on all functions in schema tests to authenticated;

-- A PO with two lines: A is 10 x $10.00, B is 3 x $33.33.
select tests.as_user('coord@mca.test');
do $$
declare r jsonb;
begin
  r := public.create_po(gen_random_uuid(), (select id from public.projects where job_number = '25-112'),
         (select id from public.vendors where is_active limit 1), null, '{"description":"Receiving test"}',
         jsonb_build_array(
           jsonb_build_object('description','Pipe A','quantity','10','unit','EA','unit_price','10','cost_code_id',(select id from public.cost_codes where code='08')),
           jsonb_build_object('description','Valve B','quantity','3','unit','EA','unit_price','33.33','cost_code_id',(select id from public.cost_codes where code='08'))));
  perform set_config('tests.rpo', r ->> 'id', false);
  perform public.submit_po(tests.po());
end $$;
reset role;
select tests.as_user('pm@mca.test');
select public.decide_po(tests.po(), 'approve');
reset role;

select tests.as_user('coord@mca.test');
do $$
declare r jsonb; k uuid := gen_random_uuid();
begin
  perform tests.eq(tests.status(), 'approved', 'approved before any receipt');
  perform tests.eq((public.po_actions(tests.po()) ->> 'receive')::boolean, true, 'coordinator can receive');
  perform tests.eq((public.po_actions(tests.po()) ->> 'return')::boolean, false, 'nothing to return yet');

  -- Bad input is refused and leaves nothing behind.
  perform tests.expect_error($q$select tests.rcv('receipt', '[[1, "11"]]')$q$, '%over-received: 10 ordered, 0 already%');
  perform tests.expect_error($q$select tests.rcv('receipt', '[[1, "0"]]')$q$, '%more than zero%');
  perform tests.expect_error($q$select tests.rcv('receipt', '[[1, "1.23456"]]')$q$, '%at most 4 decimal%');
  perform tests.expect_error($q$select tests.rcv('receipt', '[[1, "1"], [1, "1"]]')$q$, '%listed twice%');
  perform tests.expect_error($q$select tests.rcv('return', '[[1, "1"]]', 'Damaged')$q$, '%more than the 0 received%');
  perform tests.expect_error($q$select tests.rcv('return', '[[1, "1"]]')$q$, '%reason for the return%');
  perform tests.expect_error(format($q$select public.record_goods_receipt(gen_random_uuid(), %L, 'receipt', current_date + 2, null, null, null,
      jsonb_build_array(jsonb_build_object('line_key', tests.key(1), 'quantity', '1')))$q$, tests.po()), '%future%');
  perform tests.expect_error(format($q$select public.record_goods_receipt(gen_random_uuid(), %L, 'receipt', current_date, null, null, null,
      jsonb_build_array(jsonb_build_object('line_key', gen_random_uuid(), 'quantity', '1')))$q$, tests.po()), '%not a line on the approved PO%');
  perform tests.eq((select count(*)::int from public.goods_receipts where po_id = tests.po()), 0, 'no receipts after errors');

  -- Partial delivery, then a retry with the same key creates nothing new.
  r := tests.rcv('receipt', '[[1, "4"]]', null, k);
  perform tests.eq(r ->> 'grn_number', (select po_number from public.purchase_orders where id = tests.po()) || '-R01', 'GRN number');
  perform tests.eq((tests.rcv('receipt', '[[1, "4"]]', null, k) ->> 'created')::boolean, false, 'same client key is idempotent');
  perform tests.eq(tests.net(1), 4.0000, 'line A net 4');
  perform tests.eq(tests.status(), 'partially_received', 'partial');
  perform tests.eq((public.po_actions(tests.po()) ->> 'void')::boolean, false, 'no void once goods are in');
  perform tests.expect_error($q$select tests.rcv('receipt', '[[1, "7"]]')$q$, '%over-received: 10 ordered, 4 already%');

  -- The rest arrives: fully received, and the value matches the PO line totals.
  r := tests.rcv('receipt', '[[1, "6"], [2, "3"]]');
  perform tests.eq(r ->> 'grn_number', (select po_number from public.purchase_orders where id = tests.po()) || '-R02', 'second GRN');
  perform tests.eq(tests.status(), 'received', 'fully received');
  perform tests.eq((select received_amount from public.po_summary where id = tests.po()), 199.99::numeric, 'received value = PO total');
  perform tests.eq((select committed_amount from public.po_summary where id = tests.po()), 199.99::numeric, 'commitment unchanged by receiving');
  perform tests.expect_error($q$select tests.rcv('receipt', '[[1, "1"]]')$q$, '%not fully received%');

  -- Return two of A.
  r := tests.rcv('return', '[[1, "2"]]', 'Two arrived cracked');
  perform tests.eq(r ->> 'grn_number', (select po_number from public.purchase_orders where id = tests.po()) || '-RT01', 'return number');
  perform tests.eq(tests.net(1), 8.0000, 'A net 8 after return');
  perform tests.eq(tests.status(), 'partially_received', 'back to partial after a return');
  perform tests.expect_error($q$select tests.rcv('return', '[[1, "9"]]', 'x')$q$, '%more than the 8 received%');
  perform tests.eq((select received_amount from public.po_summary where id = tests.po()), 179.99::numeric, 'value net of return');

  -- Direct writes are blocked.
  perform tests.expect_error($q$insert into public.goods_receipts (po_id) values (tests.po())$q$, '%permission denied%');
  perform tests.expect_error($q$select public.refresh_po_receipt_status(tests.po())$q$, '%permission denied%');
  perform tests.expect_error($q$select * from public.po_net_received(tests.po())$q$, '%permission denied%');
end $$;
reset role;

-- People without receiving rights, or outside the project.
select tests.as_user('acct@mca.test');
select tests.expect_error($q$select tests.rcv('receipt', '[[1, "1"]]')$q$, '%permission%');
reset role;
select tests.as_user('outsider@mca.test');
do $$ begin
  perform tests.eq((select count(*)::int from public.goods_receipts), 0, 'outsider sees no receipts');
  perform tests.eq((select count(*)::int from public.goods_receipt_lines), 0, 'outsider sees no receipt lines');
  perform tests.expect_error(format($q$select public.record_goods_receipt(gen_random_uuid(), %L, 'receipt', current_date, null, null, null,
      '[{"line_key":"00000000-0000-0000-0000-000000000000","quantity":"1"}]')$q$, tests.po()), '%permission%');
end $$;
reset role;

-- A revision can't order less than was received, or drop a received line.
select tests.as_user('pm@mca.test');
select public.start_po_revision(tests.po(), 'Owner wants two more of A');
reset role;
select tests.as_user('coord@mca.test');
do $$ begin
  perform tests.expect_error(format($q$select public.save_po_draft(%L, %s, null, null, '{}', tests.open_lines(1, '5'))$q$,
    tests.po(), tests.open_version()), '%quantity can''t be less than the 8 already received%');
  perform tests.expect_error(format($q$select public.save_po_draft(%L, %s, null, null, '{}', tests.open_lines(null, null, 2))$q$,
    tests.po(), tests.open_version()), '%Valve B" has goods received%');
  perform public.save_po_draft(tests.po(), tests.open_version(), null, null, '{}', tests.open_lines(1, '12'));
  perform public.submit_po(tests.po());
end $$;
reset role;
select tests.as_user('pm@mca.test');
select public.decide_po(tests.po(), 'approve');
do $$ begin
  perform tests.eq(tests.net(1), 8.0000, 'receipts follow the line into revision 1');
  perform tests.eq((select ordered_qty from public.po_receiving where po_id = tests.po() and line_no = 1), 12.0000, 'new ordered qty');
  perform tests.eq(tests.status(), 'partially_received', 'still partial against 12');
end $$;
reset role;

-- Goods arriving while a lower revision is in review stop that revision's approval.
select tests.as_user('pm@mca.test');
select public.start_po_revision(tests.po(), 'Back to 9 of A');
reset role;
select tests.as_user('coord@mca.test');
select public.save_po_draft(tests.po(), tests.open_version(), null, null, '{}', tests.open_lines(1, '9'));
select public.submit_po(tests.po());
select tests.rcv('receipt', '[[1, "2"]]');   -- against the approved 12: net A is now 10
reset role;
select tests.as_user('pm@mca.test');
select tests.expect_error(format('select public.decide_po(%L, %L)', tests.po(), 'approve'), '%can''t be less than the 10 already received%');
select public.decide_po(tests.po(), 'request_revision', 'Ten are on site now');
reset role;
select tests.as_user('coord@mca.test');
select public.save_po_draft(tests.po(), tests.open_version(), null, null, '{}', tests.open_lines(1, '10'));
select public.submit_po(tests.po());
reset role;
select tests.as_user('pm@mca.test');
select public.decide_po(tests.po(), 'approve');
select tests.eq(tests.status(), 'received', 'received once ordered matches');
reset role;

-- Voiding. People outside the project can't void, even with the id.
select set_config('tests.r1', (select id::text from public.goods_receipts where po_id = tests.po() and grn_number like '%-R01'), false);
select tests.as_user('outsider@mca.test');
select tests.expect_error(format('select public.void_goods_receipt(%L, %L)', current_setting('tests.r1'), 'x'), '%permission%');
reset role;
select tests.as_user('acct@mca.test');
select tests.expect_error(format('select public.void_goods_receipt(%L, %L)', current_setting('tests.r1'), 'x'), '%permission%');
reset role;
select tests.as_user('coord@mca.test');
do $$
declare r1 uuid := (select id from public.goods_receipts where po_id = tests.po() and grn_number like '%-R01');
        r2 uuid := (select id from public.goods_receipts where po_id = tests.po() and grn_number like '%-R02');
        r3 uuid := (select id from public.goods_receipts where po_id = tests.po() and grn_number like '%-R03');
begin
  perform tests.expect_error(format('select public.void_goods_receipt(%L, %L)', r1, ''), '%reason%');
  perform public.void_goods_receipt(r1, 'Entered on the wrong PO');
  perform tests.expect_error(format('select public.void_goods_receipt(%L, %L)', r1, 'again'), '%already voided%');
  perform tests.eq(tests.net(1), 6.0000, 'A net 6 after void');
  perform tests.eq(tests.status(), 'partially_received', 'partial after void');
  perform public.void_goods_receipt(r2, 'Duplicate');
  perform tests.eq(tests.net(1), 0.0000, 'A net 0');
  perform tests.eq(tests.status(), 'approved', 'nothing received and never issued: approved');
  perform tests.expect_error(format('select public.void_goods_receipt(%L, %L)', r3, 'x'), '%Void the returns%');
  perform tests.eq((select status from public.goods_receipts where id = r3), 'posted', 'failed void left R03 posted');
  perform tests.eq((select count(*)::int from public.goods_receipts where po_id = tests.po()), 4, 'voided receipts are kept');
  perform tests.eq((select count(*)::int from public.po_history(tests.po()) where action in ('receive', 'return', 'void_receipt')), 6, 'history shows receiving');
end $$;
reset role;

-- The requester hears about receipts recorded by someone else.
select tests.as_user('pm@mca.test');
select tests.rcv('receipt', '[[2, "1"]]');
reset role;
select tests.eq((select count(*)::int from public.notifications n where n.user_id = tests.uid('coord@mca.test') and n.type = 'po_receipt'), 1, 'requester notified');

select 'test_03_receiving passed';
