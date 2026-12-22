-- Tests for documents. Runs after test_07 on the same database.
-- The Edge Function's part (checking bytes, storing the file) is tested in the browser test.
-- Here: who may attach what, who sees what, and that nothing stored can change or go away.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function tests.begin(p_entity text, p_id uuid, p_cat text, p_name text default 'scan.pdf',
  p_mime text default 'application/pdf', p_size bigint default 1000, p_expires date default null) returns jsonb
language sql as $$
  select public.begin_document(p_entity, p_id, p_cat::public.document_category, p_name, p_mime, p_size, null, p_expires) $$;
-- What the Edge Function does with the service key once the file is stored.
create or replace function tests.complete(p_doc jsonb, p_size bigint default 1000) returns void language plpgsql as $$
begin
  insert into storage.objects (bucket_id, name) values ('procurement-docs', p_doc ->> 'path');
  set local role service_role;
  perform public.complete_document((p_doc ->> 'id')::uuid, p_size, repeat('ab', 32));
  reset role;
end $$;
create or replace function tests.doc_status(p_id uuid) returns text language sql security definer as $$
  select status::text from public.documents where id = p_id $$;
create or replace function tests.receipt() returns uuid language sql security definer as $$
  select id from public.goods_receipts where po_id = tests.po() order by created_at limit 1 $$;
create or replace function tests.payment() returns uuid language sql security definer as $$
  select id from public.payments where status = 'posted' order by created_at limit 1 $$;
create or replace function tests.seen(p_id uuid) returns int language sql as $$
  select count(*)::int from public.documents where id = p_id $$;
create or replace function tests.can_read_file(p_id uuid) returns int language sql as $$
  select count(*)::int from storage.objects o where o.bucket_id = 'procurement-docs'
    and o.name = (select storage_path from public.documents where id = p_id) $$;
grant execute on all functions in schema tests to authenticated;
grant usage on schema tests to service_role;
grant execute on all functions in schema tests to service_role;
select set_config('tests.rpo', (select po.id::text from public.purchase_orders po join public.projects p on p.id = po.project_id
                                where p.job_number = '25-130'), false);

do $$
begin
  perform tests.eq((select public from storage.buckets where id = 'procurement-docs'), false, 'bucket is private');
  perform tests.eq((select file_size_limit from storage.buckets where id = 'procurement-docs'), 15728640::bigint, 'bucket size cap');
  perform tests.eq(has_function_privilege('authenticated', 'public.complete_document(uuid, bigint, text)', 'execute'), false, 'users can''t mark a file stored');
  perform tests.eq(has_function_privilege('authenticated', 'public.begin_po_pdf(uuid, int, uuid, bigint)', 'execute'), false, 'users can''t make PO PDF rows');
  perform tests.eq(has_function_privilege('anon', 'public.begin_document(text, uuid, public.document_category, text, text, bigint, text, date)', 'execute'), false, 'anon can''t attach');
  perform tests.eq(has_table_privilege('authenticated', 'public.documents', 'insert'), false, 'no direct inserts');
  perform tests.eq(has_table_privilege('authenticated', 'public.documents', 'update'), false, 'no direct updates');
  perform tests.eq(has_table_privilege('anon', 'public.documents', 'select'), false, 'anon can''t read');
end $$;

-- The coordinator attaches a quote to the PO and a delivery slip to a receipt.
select tests.as_user('coord@mca.test');
do $$
declare q jsonb; d jsonb;
begin
  perform tests.expect_error($q$select tests.begin('purchase_order', tests.po(), 'invoice_scan')$q$, '%invoice scan can''t be attached here%');
  perform tests.expect_error($q$select tests.begin('purchase_order', tests.po(), 'po_pdf')$q$, '%po pdf can''t be attached here%');
  perform tests.expect_error($q$select tests.begin('purchase_order', tests.po(), 'quote', 'a.exe', 'application/x-msdownload')$q$, '%Only PDF, PNG, JPEG and WebP%');
  perform tests.expect_error($q$select tests.begin('purchase_order', tests.po(), 'quote', 'a.pdf', 'application/pdf', 15728641)$q$, '%up to 15 MB%');
  perform tests.expect_error($q$select tests.begin('purchase_order', tests.po(), 'quote', 'a.pdf', 'application/pdf', 0)$q$, '%empty%');
  perform tests.expect_error($q$select tests.begin('purchase_order', tests.po(), 'quote', 'a.pdf', 'application/pdf', 10, current_date)$q$, '%expiry date%');
  perform tests.expect_error($q$select tests.begin('purchase_order', gen_random_uuid(), 'quote')$q$, '%Record not found%');
  perform tests.expect_error($q$select tests.begin('vendor_invoice', tests.inv_id('MCA-25-130-0001-INV01'), 'invoice_scan')$q$, '%permission%invoice.record%');
  perform tests.expect_error($q$select tests.begin('vendor', tests.vendor(), 'w9')$q$, '%permission%vendor.manage%');
  q := tests.begin('purchase_order', tests.po(), 'quote', 'Vendor quote #22 (final).PDF');
  perform tests.eq(q ->> 'path' like (select project_id::text from public.purchase_orders where id = tests.po()) || '/' || (q ->> 'id') || '/Vendor-quote-22-final.pdf',
    true, 'path starts with the project and has a safe name');
  perform tests.eq(tests.seen((q ->> 'id')::uuid), 0, 'pending document is hidden');
  perform set_config('tests.quote', q ::text, false);
  d := tests.begin('goods_receipt', tests.receipt(), 'delivery_slip', 'slip.jpg', 'image/jpeg', 2000);
  perform set_config('tests.slip', d ::text, false);
end $$;
reset role;

do $$
begin
  perform tests.complete(current_setting('tests.quote')::jsonb);
  perform tests.expect_error($q$select tests.complete(current_setting('tests.slip')::jsonb, 1999)$q$, '%size doesn''t match%');
  delete from storage.objects where name = current_setting('tests.slip')::jsonb ->> 'path';
  perform tests.complete(current_setting('tests.slip')::jsonb, 2000);
  perform tests.eq(tests.doc_status((current_setting('tests.quote')::jsonb ->> 'id')::uuid), 'active', 'quote stored');
  perform tests.eq((select count(*)::int from public.audit_logs where action = 'attach' and entity_id = tests.po()
                    and actor_id = tests.uid('coord@mca.test')), 1, 'audit names the uploader');
  perform tests.eq((select po_id from public.documents where id = (current_setting('tests.slip')::jsonb ->> 'id')::uuid), tests.po(), 'receipt slip is filed under the PO');
end $$;

-- Accounting attaches an invoice scan, proof of payment and vendor papers.
select tests.as_user('acct@mca.test');
do $$
declare d jsonb;
begin
  d := tests.begin('vendor_invoice', tests.inv_id('MCA-25-130-0001-INV01'), 'invoice_scan'); perform set_config('tests.scan', d::text, false);
  d := tests.begin('payment', tests.payment(), 'payment_proof', 'check.png', 'image/png'); perform set_config('tests.proof', d::text, false);
  perform tests.eq(d ->> 'path' like 'payments/%', true, 'payment files are under payments/');
  d := tests.begin('vendor', tests.vendor(), 'w9', 'w9.pdf'); perform set_config('tests.w9', d::text, false);
  d := tests.begin('vendor', tests.vendor(), 'insurance', 'coi.pdf', 'application/pdf', 1000, current_date + 200); perform set_config('tests.coi', d::text, false);
end $$;
reset role;
do $$
begin
  perform tests.complete(current_setting('tests.scan')::jsonb);
  perform tests.complete(current_setting('tests.proof')::jsonb);
  perform tests.complete(current_setting('tests.w9')::jsonb);
  perform tests.complete(current_setting('tests.coi')::jsonb);
end $$;

-- Who sees what.
select tests.as_user('coord@mca.test');
do $$
begin
  perform tests.eq(tests.seen((current_setting('tests.quote')::jsonb ->> 'id')::uuid), 1, 'coordinator sees the quote');
  perform tests.eq(tests.can_read_file((current_setting('tests.quote')::jsonb ->> 'id')::uuid), 1, 'and can read its file');
  perform tests.eq(tests.seen((current_setting('tests.slip')::jsonb ->> 'id')::uuid), 1, 'and the delivery slip');
  perform tests.eq(tests.seen((current_setting('tests.scan')::jsonb ->> 'id')::uuid), 0, 'not the invoice scan');
  perform tests.eq(tests.seen((current_setting('tests.proof')::jsonb ->> 'id')::uuid), 0, 'not the proof of payment');
  perform tests.eq(tests.seen((current_setting('tests.w9')::jsonb ->> 'id')::uuid), 0, 'not the W-9');
  perform tests.eq(tests.seen((current_setting('tests.coi')::jsonb ->> 'id')::uuid), 1, 'sees the insurance certificate');
  perform tests.eq((select count(*)::int from storage.objects where bucket_id = 'procurement-docs'
                    and name = current_setting('tests.w9')::jsonb ->> 'path'), 0, 'can''t read the W-9 file');
  perform tests.expect_error($q$insert into storage.objects (bucket_id, name) values ('procurement-docs', 'x/y/z.pdf')$q$, '%row-level security%');
  update storage.objects set name = 'x' where bucket_id = 'procurement-docs';
  delete from storage.objects where bucket_id = 'procurement-docs';
  perform tests.eq((select count(*)::int from storage.objects where bucket_id = 'procurement-docs'
                    and name = current_setting('tests.quote')::jsonb ->> 'path'), 1, 'update and delete touched nothing');
end $$;
reset role;
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.eq(tests.seen((current_setting('tests.scan')::jsonb ->> 'id')::uuid), 1, 'PM with finance.view sees the invoice scan');
  perform tests.eq(tests.can_read_file((current_setting('tests.scan')::jsonb ->> 'id')::uuid), 1, 'and its file');
  perform tests.eq(tests.seen((current_setting('tests.w9')::jsonb ->> 'id')::uuid), 0, 'PM can''t see the W-9');
end $$;
reset role;
select tests.as_user('outsider@mca.test');
do $$
begin
  perform tests.eq(tests.seen((current_setting('tests.quote')::jsonb ->> 'id')::uuid), 0, 'outsider sees nothing on the PO');
  perform tests.eq(tests.can_read_file((current_setting('tests.quote')::jsonb ->> 'id')::uuid), 0, 'or its file');
  perform tests.expect_error($q$select tests.begin('purchase_order', tests.po(), 'quote')$q$, '%Record not found%');
  perform tests.expect_error(format('select public.po_document_data(%L)', tests.po()), '%PO not found%');
end $$;
reset role;
select tests.as_user('acct@mca.test');
do $$
begin
  perform tests.eq(tests.seen((current_setting('tests.w9')::jsonb ->> 'id')::uuid), 1, 'vendor.manage sees the W-9');
end $$;
reset role;

-- Removing: the uploader or someone with the same permission, with a reason. The file stays.
select tests.as_user('pm@mca.test');
do $$
begin
  perform tests.expect_error(format('select public.remove_document(%L, %L)', current_setting('tests.scan')::jsonb ->> 'id', 'wrong'), '%permission%invoice.record%');
  perform tests.expect_error(format('select public.remove_document(%L, %L)', current_setting('tests.quote')::jsonb ->> 'id', ' '), '%Give a reason%');
  perform public.remove_document((current_setting('tests.quote')::jsonb ->> 'id')::uuid, 'Superseded by the revised quote');
  perform tests.eq(tests.seen((current_setting('tests.quote')::jsonb ->> 'id')::uuid), 0, 'removed document is hidden');
  perform tests.eq(tests.can_read_file((current_setting('tests.quote')::jsonb ->> 'id')::uuid), 0, 'and so is its file');
  perform tests.expect_error(format('select public.remove_document(%L, %L)', current_setting('tests.quote')::jsonb ->> 'id', 'again'), '%Document not found%');
end $$;
reset role;
do $$
begin
  perform tests.eq((select count(*)::int from storage.objects where name = current_setting('tests.quote')::jsonb ->> 'path'), 1, 'file kept in storage');
  perform tests.eq((select count(*)::int from public.audit_logs where action = 'remove_document' and entity_id = tests.po()), 1, 'removal audited');
  perform tests.expect_error($q$delete from public.documents$q$, '%never deleted%');
  perform tests.expect_error(format('update public.documents set storage_path = %L where id = %L', 'x', current_setting('tests.slip')::jsonb ->> 'id'), '%can''t be changed%');
  perform tests.expect_error(format('update public.documents set sha256 = %L where id = %L', repeat('cd', 32), current_setting('tests.slip')::jsonb ->> 'id'), '%can''t be changed%');
  perform tests.expect_error(format('update public.documents set status = %L where id = %L', 'active', current_setting('tests.quote')::jsonb ->> 'id'), '%stays removed%');
end $$;

-- The PO PDF: data for the approved revision, one stored file per revision.
select tests.as_user('coord@mca.test');
do $$
declare d jsonb;
begin
  d := public.po_document_data(tests.po());
  perform tests.eq(d #>> '{po,po_number}', 'MCA-25-130-0001', 'PDF data has the PO');
  perform tests.eq(jsonb_array_length(d -> 'lines'), 2, 'and its lines');
  perform tests.eq(d #>> '{company,name}', 'MC Aquatic Construction', 'and the company');
  perform tests.eq((d #>> '{revision,grand_total}')::numeric, 1750.00, 'and the approved total');
  perform tests.expect_error(format('select public.po_document_data(%L, 7)', tests.po()), '%no approved revision%');
end $$;
reset role;
do $$
declare a jsonb; b jsonb;
begin
  set local role service_role;
  a := public.begin_po_pdf(tests.po(), 0, tests.uid('coord@mca.test'), 5000);
  perform tests.eq(a ->> 'existing', 'false', 'first PDF is new');
  b := public.begin_po_pdf(tests.po(), 0, tests.uid('pm@mca.test'), 5100);
  perform tests.eq(b ->> 'id', a ->> 'id', 'second request gets the same row');
  perform tests.eq(b ->> 'existing', 'true', 'marked existing');
  reset role;
  insert into storage.objects (bucket_id, name) values ('procurement-docs', a ->> 'path');
  set local role service_role;
  perform public.complete_document((a ->> 'id')::uuid, 5100, repeat('ef', 32));
  perform tests.expect_error(format('select public.begin_po_pdf(%L, 5, null, 10)', tests.po()), '%Only an approved revision%');
  reset role;
  perform set_config('tests.pdf', a::text, false);
  perform tests.eq((select size_bytes from public.documents where id = (a ->> 'id')::uuid), 5100::bigint, 'PDF size is what was stored');
  perform tests.eq((select file_name from public.documents where id = (a ->> 'id')::uuid), 'MCA-25-130-0001-Original.pdf', 'PDF file name');
end $$;
select tests.as_user('admin@mca.test');
do $$
begin
  perform tests.expect_error(format('select public.remove_document(%L, %L)', current_setting('tests.pdf')::jsonb ->> 'id', 'nope'), '%can''t be removed%');
end $$;
reset role;

-- Company details and terms for the PDF.
select tests.as_user('pm@mca.test');
do $$ begin perform tests.expect_error($q$select public.save_company_settings('{"name":"X Co"}', 'terms')$q$, '%permission%settings.manage%'); end $$;
reset role;
select tests.as_user('admin@mca.test');
do $$
begin
  perform tests.expect_error($q$select public.save_company_settings('{"name":" "}', '')$q$, '%company name%');
  perform public.save_company_settings('{"name":"MC Aquatic Construction","address":"1 Test St\nHonolulu, HI","phone":"808-555-0100","email":"ap@example.test","extra":"dropped"}',
    'All goods must match the specification.');
  perform tests.eq(public.po_document_data(tests.po()) #>> '{company,phone}', '808-555-0100', 'company phone saved');
  perform tests.eq(public.po_document_data(tests.po()) ->> 'terms', 'All goods must match the specification.', 'terms saved');
  perform tests.eq((public.po_document_data(tests.po()) -> 'company') ? 'extra', false, 'unknown keys dropped');
end $$;
reset role;
