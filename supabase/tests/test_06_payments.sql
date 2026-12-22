-- Tests for vendor payments. Runs after test_05 on the same database.
-- On the 25-130 PO, all recorded by acct@: INV01 $400 (10% retainage, $360 payable),
-- INV02 $832 (released), INV03 rejected, INV04 voided, CN01 $200 and CN02 $572 credit notes.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function tests.iid(p_suffix text) returns uuid language sql security definer as $$
  select id from public.vendor_invoices where number = 'MCA-25-130-0001-' || p_suffix $$;
create or replace function tests.vendor() returns uuid language sql security definer as $$
  select vendor_id from public.vendor_invoices where number = 'MCA-25-130-0001-INV01' $$;
create or replace function tests.bal(p_suffix text, p_col text) returns text language plpgsql security definer as $$
declare v text;
begin
  execute format('select %I::text from public.invoice_balances where invoice_id = $1', p_col) into v using tests.iid(p_suffix);
  return v;
end $$;
-- Pay: lines as '[["INV01", "payable", "360"], ...]'.
create or replace function tests.pay(p_amount text, p_lines jsonb, p_extra jsonb default '{}', p_key uuid default gen_random_uuid())
returns jsonb language sql as $$
  select public.record_payment(p_key, tests.vendor(),
    jsonb_build_object('paid_on', current_date::text, 'method', 'check', 'reference', '1001', 'amount', p_amount) || p_extra,
    (select jsonb_agg(jsonb_build_object('invoice_id', tests.iid(e ->> 0), 'portion', e ->> 1, 'amount', e ->> 2))
     from jsonb_array_elements(p_lines) e))
$$;
create or replace function tests.paid() returns numeric language sql security definer as $$
  select paid_amount from public.po_summary s join public.projects p on p.id = s.project_id where p.job_number = '25-130' $$;
grant execute on all functions in schema tests to authenticated;

-- Without payment.record, nothing.
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.expect_error($q$select tests.pay('360', '[["INV01", "payable", "360"]]')$q$, '%permission%payment.record%');
end $$;
reset role;

-- Accounting recorded these invoices, so accounting can't pay them.
select tests.as_user('acct@mca.test');
do $$
begin
  perform tests.expect_error($q$select tests.pay('360', '[["INV01", "payable", "360"]]')$q$, '%recorded MCA-25-130-0001-INV01 yourself%');
end $$;
reset role;

select tests.as_user('admin@mca.test');
do $$
declare r jsonb; r2 jsonb; k uuid := gen_random_uuid();
begin
  perform tests.expect_error($q$select tests.pay('360', '[["INV01", "payable", "360"]]', jsonb_build_object('paid_on', (current_date + 1)::text))$q$, '%future%');
  perform tests.expect_error($q$select tests.pay('360', '[["INV01", "payable", "360"]]', '{"method":"cash"}')$q$, '%how it was paid%');
  perform tests.expect_error($q$select tests.pay('360', '[["INV01", "payable", "360"]]', '{"reference":" "}')$q$, '%check number%');
  perform tests.expect_error($q$select tests.pay('350', '[["INV01", "payable", "360"]]')$q$, '%amount is $350.00, but the invoices less credits come to $360.00%');
  perform tests.expect_error($q$select tests.pay('361', '[["INV01", "payable", "361"]]')$q$, '%has $360.00 open, less than $361.00%');
  perform tests.expect_error($q$select tests.pay('41', '[["INV01", "retainage", "41"]]')$q$, '%has $40.00 open in retainage%');
  perform tests.expect_error($q$select tests.pay('10', '[["INV03", "payable", "10"]]')$q$, '%is rejected, so it can''t be paid%');
  perform tests.expect_error($q$select tests.pay('10', '[["INV01", "payable", "10"], ["INV01", "payable", "5"]]')$q$, '%appears twice%');
  perform tests.expect_error($q$select tests.pay('10', '[["INV01", "payable", "10"], ["CN01", "retainage", "5"]]')$q$, '%no retainage%');
  perform tests.expect_error($q$select tests.pay('1', '[["INV01", "payable", "360"], ["CN02", "payable", "572"]]')$q$, '%Credits can''t be more%');
  perform tests.expect_error($q$select tests.pay('1', '[]')$q$, '%at least one invoice%');
  perform tests.eq((select count(*)::int from public.payments), 0, 'failed attempts leave nothing');

  -- Two invoices less two credit notes: $360 + $832 - $200 - $572 = $420 cash.
  r := tests.pay('420', '[["INV01", "payable", "360"], ["INV02", "payable", "832"], ["CN01", "payable", "200"], ["CN02", "payable", "572"]]', '{}', k);
  perform tests.eq(r ->> 'number', 'PAY-' || extract(year from current_date) || '-0001', 'payment number');
  perform tests.eq((r ->> 'amount')::numeric, 420.00, 'cash amount');
  r2 := tests.pay('1', '[["INV01", "payable", "1"]]', '{}', k);
  perform tests.eq(r2 ->> 'id', r ->> 'id', 'same client key returns the same payment');
  perform tests.eq(tests.bal('INV01', 'open_payable'), '0.00', 'INV01 payable settled');
  perform tests.eq(tests.bal('INV01', 'open_retainage'), '40.00', 'INV01 retainage still held');
  perform tests.eq(tests.bal('INV01', 'payment_state'), 'part_paid', 'INV01 part paid until retainage is released');
  perform tests.eq(tests.bal('INV02', 'payment_state'), 'paid', 'INV02 paid');
  perform tests.eq(tests.bal('CN01', 'credit_open'), '0.00', 'CN01 used up');
  perform tests.eq(tests.paid(), 420.00, 'PO paid is invoices less credits used');
  perform tests.eq((select paid_amount from public.project_summary where job_number = '25-130'), 420.00, 'project paid');
  perform tests.eq((select paid_amount from public.vendor_summary where id = tests.vendor()) >= 420.00, true, 'vendor paid');
  perform tests.eq((select invoiced_amount from public.project_summary where job_number = '25-130'), 460.00, 'project invoiced (1232 - 200 - 572)');
  perform tests.expect_error($q$select tests.pay('1', '[["INV02", "payable", "1"]]')$q$, '%has $0.00 open%');

  -- Release the retainage by ACH.
  r := tests.pay('40', '[["INV01", "retainage", "40"]]', '{"method":"ach","reference":"TRACE-77"}');
  perform tests.eq(tests.bal('INV01', 'payment_state'), 'paid', 'INV01 paid once retainage is released');
  perform tests.eq(tests.paid(), 460.00, 'paid after retainage');
  perform tests.eq((select count(*)::int from public.payables where vendor_id = tests.vendor()), 0, 'nothing left to pay');

  -- Paid documents can't be voided or rejected.
  perform tests.expect_error(format($q$select public.void_vendor_invoice(%L, 'x')$q$, tests.iid('INV02')), '%has payments applied%');
  perform tests.expect_error(format($q$select public.void_vendor_invoice(%L, 'x')$q$, tests.iid('CN01')), '%has payments applied%');

  -- Voiding a payment puts the money back as open.
  perform tests.expect_error(format($q$select public.void_payment(%L, ' ')$q$, r ->> 'id'), '%reason for voiding%');
  perform public.void_payment((r ->> 'id')::uuid, 'ACH returned by bank');
  perform tests.expect_error(format($q$select public.void_payment(%L, 'again')$q$, r ->> 'id'), '%already voided%');
  perform tests.eq(tests.bal('INV01', 'open_retainage'), '40.00', 'retainage open again');
  perform tests.eq(tests.paid(), 420.00, 'voided payment does not count');
  perform tests.eq((select count(*)::int from public.payables where vendor_id = tests.vendor()), 1, 'INV01 retainage is payable again');
  perform tests.eq((select count(*)::int from public.audit_logs where action in ('payment', 'void_payment')
                    and entity_type = 'purchase_order'), 3, 'PO history shows the payments');
end $$;
reset role;

-- The separation rule is a setting.
update public.app_settings set value = 'false'::jsonb where key = 'payment_separation_of_duties';
select tests.as_user('acct@mca.test');
do $$
begin
  perform tests.pay('40', '[["INV01", "retainage", "40"]]');
  perform tests.eq(tests.bal('INV01', 'payment_state'), 'paid', 'recorder can pay when the rule is off');
end $$;
reset role;
update public.app_settings set value = 'true'::jsonb where key = 'payment_separation_of_duties';

-- Who can read payments.
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq((select count(*)::int from public.payments), 3, 'PM sees payments on their project');
  perform tests.eq((select count(*)::int from public.payment_applications), 6, 'PM sees the applications');
end $$;
reset role;
select tests.as_user('coord@mca.test');
do $$
begin
  perform tests.eq((select count(*)::int from public.payments), 0, 'coordinator sees no payments');
  perform tests.eq((select count(*)::int from public.payables), 0, 'coordinator sees no payables');
  perform tests.expect_error(format($q$select public.invoice_settled(%L, 'payable')$q$, tests.iid('INV01')), '%permission denied%');
end $$;
reset role;

select 'test_06_payments passed' as result;
