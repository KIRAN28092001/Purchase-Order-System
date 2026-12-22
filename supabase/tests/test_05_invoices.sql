-- Tests for vendor invoices and credit notes. Runs after test_04 on the same database.
-- The PO from test_04 (tests.po()) has line 1 Pipe 12 x $100 on 08, line 2 Pump 5 x $100
-- on 09, $50 freight, no tax, $1,750 approved, and 4 of line 1 received.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

-- Record an invoice or credit note. Lines as '[[line_no, qty, unit_price, tax_percent], ...]'; price and tax optional.
create or replace function tests.inv(p_kind text, p_ref text, p_lines jsonb, p_header jsonb default '{}',
  p_key uuid default gen_random_uuid()) returns jsonb language sql as $$
  select public.record_vendor_invoice(p_key, tests.po(), p_kind::public.invoice_kind,
    jsonb_build_object('vendor_ref', p_ref, 'invoice_date', current_date::text) || p_header,
    coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('line_key', tests.key((e ->> 0)::int), 'quantity', e ->> 1,
                'unit_price', e ->> 2, 'tax_percent', e ->> 3))) from jsonb_array_elements(p_lines) e), '[]'::jsonb))
$$;
create or replace function tests.inv_id(p_number text) returns uuid language sql security definer as $$
  select id from public.vendor_invoices where number = p_number $$;
create or replace function tests.inv_status(p_number text) returns text language sql security definer as $$
  select status::text from public.vendor_invoices where number = p_number $$;
create or replace function tests.codes(r jsonb) returns text language sql as $$
  select coalesce(string_agg(e ->> 'code', ',' order by e ->> 'code'), '') from jsonb_array_elements(r -> 'exceptions') e $$;
grant execute on all functions in schema tests to authenticated;
select set_config('tests.rpo', (select po.id::text from public.purchase_orders po join public.projects p on p.id = po.project_id
                                where p.job_number = '25-130'), false);

-- The coordinator can't record invoices or read them.
select tests.as_user('coord@mca.test');
do $$
begin
  perform tests.expect_error($q$select tests.inv('invoice', 'X-1', '[[1, "1"]]')$q$, '%permission%invoice.record%');
  perform tests.eq((public.po_actions(tests.po()) ->> 'invoice')::boolean, false, 'coordinator has no invoice action');
end $$;
reset role;

select tests.as_user('acct@mca.test');
do $$
declare r jsonb; r2 jsonb; k uuid := gen_random_uuid();
begin
  perform tests.eq((public.po_actions(tests.po()) ->> 'invoice')::boolean, true, 'accounting can invoice');
  perform tests.eq((public.po_actions(tests.po()) ->> 'credit')::boolean, false, 'nothing to credit yet');
  -- Bad input
  perform tests.expect_error($q$select tests.inv('invoice', ' ', '[[1, "1"]]')$q$, '%vendor''s invoice number%');
  perform tests.expect_error($q$select tests.inv('invoice', 'X-1', '[[1, "1"]]', jsonb_build_object('invoice_date', (current_date + 1)::text))$q$, '%future%');
  perform tests.expect_error($q$select tests.inv('invoice', 'X-1', '[[1, "1"]]', '{"invoice_date":"2026-02-30"}')$q$, '%date like%');
  perform tests.expect_error($q$select tests.inv('invoice', 'X-1', '[]')$q$, '%at least one line%');
  perform tests.expect_error($q$select tests.inv('invoice', 'X-1', '[[1, "0"]]')$q$, '%more than zero%');
  perform tests.expect_error($q$select tests.inv('invoice', 'X-1', '[[1, "1"], [1, "1"]]')$q$, '%appears twice%');
  perform tests.expect_error($q$select tests.inv('invoice', 'X-1', '[[1, "1"]]', '{"retainage_percent":"101"}')$q$, '%100 percent or less%');
  perform tests.expect_error(format($q$select public.record_vendor_invoice(gen_random_uuid(), %L, 'invoice', '{"vendor_ref":"X","invoice_date":"2026-01-01"}', %L)$q$,
    tests.po(), jsonb_build_array(jsonb_build_object('line_key', gen_random_uuid(), 'quantity', '1'))), '%isn''t a line on the approved PO%');
  perform tests.eq((select count(*)::int from public.vendor_invoices), 0, 'failed attempts leave nothing');

  -- A clean three-way match: 4 received, 4 billed at the PO price.
  r := tests.inv('invoice', 'V-101', '[[1, "4"]]', '{"retainage_percent":"10"}', k);
  perform tests.eq(r ->> 'number', 'MCA-25-130-0001-INV01', 'invoice number');
  perform tests.eq(r ->> 'status', 'approved', 'clean match is approved');
  perform tests.eq(tests.codes(r), '', 'no exceptions');
  perform tests.eq((select total from public.vendor_invoices where id = (r ->> 'id')::uuid), 400.00, 'invoice total');
  perform tests.eq((select retainage_amount from public.vendor_invoices where id = (r ->> 'id')::uuid), 40.00, 'retainage held');
  perform tests.eq((select payable_amount from public.vendor_invoices where id = (r ->> 'id')::uuid), 360.00, 'payable after retainage');
  perform tests.eq((select due_date from public.vendor_invoices where id = (r ->> 'id')::uuid), current_date + 30, 'due from Net 30');
  r2 := tests.inv('invoice', 'something else', '[[1, "9"]]', '{}', k);
  perform tests.eq(r2 ->> 'id', r ->> 'id', 'same client key returns the same invoice');
  perform tests.expect_error($q$select tests.inv('invoice', ' v-101 ', '[[1, "1"]]')$q$, '%already has invoice v-101%');
  perform tests.eq((public.po_actions(tests.po()) ->> 'credit')::boolean, true, 'can credit now');
end $$;

-- Everything wrong at once: goes on hold with each reason listed.
do $$
declare r jsonb;
begin
  r := tests.inv('invoice', 'V-102', '[[1, "2"], [2, "5", "110", "4"]]', '{"freight":"60"}');
  perform tests.eq(r ->> 'status', 'on_hold', 'mismatch goes on hold');
  perform tests.eq(tests.codes(r), 'freight,not_received,not_received,price,tax', 'exception codes');
  perform tests.eq((select total from public.vendor_invoices where number = 'MCA-25-130-0001-INV02'), 832.00, 'on hold total (200 + 572 + 60)');
  perform tests.eq((select count(*)::int from jsonb_array_elements(r -> 'exceptions') e
                    where e ->> 'message' = 'Line 1 bills 2, but 4 received and 4 already billed'), 1, 'readable message');
  perform tests.eq((select count(*)::int from jsonb_array_elements(r -> 'exceptions') e
                    where e ->> 'message' = 'Line 2 price is $110.00 each after discount, the PO has $100.00'), 1, 'price message');
end $$;
reset role;

-- Who hears about it, and who can release it.
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq(tests.notes('pm@mca.test', 'invoice_hold'), 1, 'PM told about the hold');
  perform tests.eq(tests.notes('admin@mca.test', 'invoice_hold'), 1, 'admin told about the hold');
  perform tests.eq(tests.notes('acct@mca.test', 'invoice_hold'), 0, 'recorder not told about own hold');
  perform tests.eq((select count(*)::int from public.vendor_invoices where po_id = tests.po()), 2, 'PM reads invoices with finance.view');
  perform tests.expect_error(format($q$select public.decide_vendor_invoice(%L, 'release', 'ok')$q$, tests.inv_id('MCA-25-130-0001-INV02')),
    '%permission%reconcile.resolve%');
end $$;
reset role;
select tests.as_user('acct@mca.test');
do $$
begin
  perform tests.expect_error(format($q$select public.decide_vendor_invoice(%L, 'release', 'ok')$q$, tests.inv_id('MCA-25-130-0001-INV02')),
    '%other than the person who recorded it%');
end $$;
reset role;
select tests.as_user('admin@mca.test');
do $$
begin
  perform tests.expect_error(format($q$select public.decide_vendor_invoice(%L, 'release', ' ')$q$, tests.inv_id('MCA-25-130-0001-INV02')),
    '%reason for releasing%');
  perform tests.expect_error(format($q$select public.decide_vendor_invoice(%L, 'pay', 'x')$q$, tests.inv_id('MCA-25-130-0001-INV02')),
    '%release or reject%');
  perform public.decide_vendor_invoice(tests.inv_id('MCA-25-130-0001-INV02'), 'release', 'Price increase agreed by PM, rest arriving Friday');
  perform tests.eq(tests.inv_status('MCA-25-130-0001-INV02'), 'approved', 'released');
  perform tests.expect_error(format($q$select public.decide_vendor_invoice(%L, 'reject', 'x')$q$, tests.inv_id('MCA-25-130-0001-INV02')),
    '%Only an invoice on hold%');
  perform tests.eq(tests.notes('acct@mca.test', 'invoice_decided'), 1, 'recorder told of the release');

  -- Invoiced is its own figure: commitment and receiving don't move.
  perform tests.eq((select invoiced_amount from public.po_summary where id = tests.po()), 1232.00, 'PO invoiced');
  perform tests.eq((select committed_amount from public.po_summary where id = tests.po()), 1750.00, 'commitment unchanged');
  perform tests.eq((select received_amount from public.po_summary where id = tests.po()), 400.00, 'received unchanged');
  perform tests.eq(tests.b('08', 'invoiced_amount'), 600.00, '08 invoiced');
  perform tests.eq(tests.b('09', 'invoiced_amount'), 572.00, '09 invoiced');
  perform tests.eq(tests.b('10', 'invoiced_amount'), 60.00, 'freight invoiced on its cost code');
  perform tests.eq((select billed_qty from public.po_invoicing where po_id = tests.po() and line_no = 1), 6.0000, 'line 1 billed qty');
  perform tests.eq((select received_qty from public.po_invoicing where po_id = tests.po() and line_no = 1), 4.0000, 'line 1 received qty');
end $$;
reset role;

-- Over the approved total, then rejected, and the vendor number can be used again.
select tests.as_user('acct@mca.test');
do $$
declare r jsonb;
begin
  r := tests.inv('invoice', 'V-103', '[[1, "6"]]');
  perform tests.eq(tests.codes(r), 'not_received,over_total', 'over the approved total');
  perform tests.expect_error(format($q$select public.decide_vendor_invoice(%L, 'reject', '')$q$, tests.inv_id('MCA-25-130-0001-INV03')),
    '%reason for rejecting%');
  perform public.decide_vendor_invoice(tests.inv_id('MCA-25-130-0001-INV03'), 'reject', 'Billed goods not delivered');
  perform tests.eq(tests.inv_status('MCA-25-130-0001-INV03'), 'rejected', 'rejected');
  perform tests.eq((select invoiced_amount from public.po_summary where id = tests.po()), 1232.00, 'rejected invoice does not count');

  -- Credit notes: limited to what is billed, never on hold.
  perform tests.expect_error($q$select tests.inv('credit_note', 'CR-1', '[[2, "6"]]')$q$, '%credits 6 but only 5 has been billed%');
  perform tests.expect_error($q$select tests.inv('credit_note', 'CR-1', '[]', '{"freight":"61"}')$q$, '%more freight than has been billed%');
  r := tests.inv('credit_note', 'CR-1', '[[1, "2"]]');
  perform tests.eq(r ->> 'number', 'MCA-25-130-0001-CN01', 'credit note number');
  perform tests.eq(r ->> 'status', 'approved', 'credit note approved');
  perform tests.eq((select invoiced_amount from public.po_summary where id = tests.po()), 1032.00, 'credit reduces invoiced');
  perform tests.eq((select credited_qty from public.po_invoicing where po_id = tests.po() and line_no = 1), 2.0000, 'credited qty');

  -- Reusing the rejected number is fine; same date and amount as INV01 flags a likely duplicate.
  r := tests.inv('invoice', 'V-103', '[[1, "4"]]');
  perform tests.eq(r ->> 'status', 'on_hold', 'reused number accepted, on hold');
  perform tests.eq(position('duplicate' in tests.codes(r)) > 0, true, 'likely duplicate flagged');
  perform tests.expect_error(format($q$select public.void_vendor_invoice(%L, '')$q$, (r ->> 'id')), '%reason for voiding%');
  perform public.void_vendor_invoice((r ->> 'id')::uuid, 'Duplicate of INV01');
  perform tests.eq((select invoiced_amount from public.po_summary where id = tests.po()), 1032.00, 'voided invoice does not count');
  perform tests.expect_error(format($q$select public.void_vendor_invoice(%L, 'again')$q$, (r ->> 'id')), '%already rejected or voided%');

  -- Voiding an invoice can't leave a credit note bigger than what is billed.
  perform tests.inv('credit_note', 'CR-2', '[[2, "5", "110", "4"]]');
  perform tests.expect_error(format($q$select public.void_vendor_invoice(%L, 'oops')$q$, tests.inv_id('MCA-25-130-0001-INV02')),
    '%Void the credit notes%');
  perform tests.eq(tests.inv_status('MCA-25-130-0001-INV02'), 'approved', 'failed void changes nothing');
  perform tests.eq((select count(*)::int from public.audit_logs where action in ('record_invoice', 'record_credit_note', 'invoice_release',
                    'invoice_reject', 'void_invoice') and entity_id = tests.po()), 9, 'invoice events audited');
end $$;
reset role;

-- Direct reads and internal helpers.
select tests.as_user('coord@mca.test');
do $$
begin
  perform tests.eq((select count(*)::int from public.vendor_invoices), 0, 'coordinator reads no invoices');
  perform tests.eq((select count(*)::int from public.vendor_invoice_lines), 0, 'coordinator reads no invoice lines');
  perform tests.expect_error(format($q$select * from public.po_net_billed(%L)$q$, tests.po()), '%permission denied%');
  perform tests.expect_error(format($q$select public.void_vendor_invoice(%L, 'x')$q$, tests.inv_id('MCA-25-130-0001-INV01')), '%permission%');
end $$;
reset role;
select tests.as_user('outsider@mca.test');
do $$
begin
  perform tests.expect_error(format($q$select public.decide_vendor_invoice(%L, 'reject', 'x')$q$, tests.inv_id('MCA-25-130-0001-INV01')), '%not found%');
end $$;
reset role;

select 'test_05_invoices passed' as result;
