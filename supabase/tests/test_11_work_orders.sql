-- Tests for work orders: subcontractors, numbering, the document check, sending, signing,
-- recall, decline, budget and the daily check. Runs after test_10 on the same database.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function tests.wo_attach(p_vendor uuid, p_cat text, p_expires date) returns uuid
language plpgsql security definer as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', tests.uid('admin@mca.test'), 'role', 'authenticated')::text, true);
  r := public.begin_document('vendor', p_vendor, p_cat::public.document_category, p_cat || '.pdf', 'application/pdf', 1000, null, p_expires);
  perform public.complete_document((r ->> 'id')::uuid, 1000, repeat('a', 64));
  return (r ->> 'id')::uuid;
end $$;
-- The document to sign, as the subcontractor would get it. Uploaded as the admin; the caller's
-- identity is put back afterwards.
create or replace function tests.wo_sign_doc(p_wo uuid, p_mime text default 'application/pdf') returns uuid
language plpgsql security definer as $$
declare r jsonb; was text := current_setting('request.jwt.claims', true);
begin
  perform set_config('request.jwt.claims', json_build_object('sub', tests.uid('admin@mca.test'), 'role', 'authenticated')::text, true);
  r := public.begin_document('work_order', p_wo, 'signing_document', 'Subcontract.pdf', p_mime, 2000, null, null);
  perform public.complete_document((r ->> 'id')::uuid, 2000, repeat('c', 64));
  perform set_config('request.jwt.claims', coalesce(was, ''), true);
  return (r ->> 'id')::uuid;
end $$;
create or replace function tests.wo_token(p_wo uuid) returns text language sql security definer as $$
  select substr(link_path, 7) from public.outbound_emails where wo_id = p_wo and link_path like '/sign#%' order by created_at desc limit 1 $$;
create or replace function tests.hash(p text) returns text language sql as $$ select encode(sha256(convert_to(p, 'UTF8')), 'hex') $$;
grant execute on all functions in schema tests to authenticated;

do $$
begin
  perform tests.eq(has_function_privilege('authenticated', 'public.signing_view(text)', 'execute'), false, 'users can''t open signing links through the API');
  perform tests.eq(has_function_privilege('anon', 'public.signing_sign(text, text, text, text, text)', 'execute'), false, 'the public can''t sign through the API');
  perform tests.eq(has_function_privilege('service_role', 'public.signing_sign(text, text, text, text, text)', 'execute'), true, 'the signing function can sign');
  perform tests.eq(has_function_privilege('authenticated', 'public.run_work_order_compliance()', 'execute'), false, 'users can''t run the daily check');
  perform tests.eq(has_table_privilege('authenticated', 'public.outbound_emails', 'select'), false, 'outbound emails stay private');
  perform tests.eq(has_column_privilege('authenticated', 'public.work_order_signatures', 'token_hash', 'select'), false, 'token hashes stay private');
  perform tests.eq(has_column_privilege('authenticated', 'public.work_order_signatures', 'signature_png', 'select'), false, 'signature images stay private');
  perform tests.eq(has_column_privilege('authenticated', 'public.work_order_signatures', 'signed_at', 'select'), true, 'signing times are visible');
end $$;

-- A subcontractor: a vendor marked as one. Only vendor managers can mark it.
select tests.as_user('admin@mca.test');
do $$
declare v uuid;
begin
  v := public.save_vendor(null, 'Kona Plaster Crew', 'Plaster', 'Kai Nakamura', '808-555-0190', 'kai@konaplaster.test', 'Kona, HI', 'Net 30');
  perform public.set_vendor_subcontractor(v, true, 'Pool plaster');
  perform tests.eq((select trade from public.vendors where id = v), 'Pool plaster', 'trade saved');
  perform tests.eq((select is_subcontractor from public.vendor_summary where id = v), true, 'summary shows subcontractors');
  perform tests.eq((public.vendor_compliance(v) ->> 'ok')::boolean, false, 'no documents yet');
end $$;
reset role;
select tests.as_user('coord@mca.test');
do $$ begin
  perform tests.expect_error($q$select public.set_vendor_subcontractor((select id from public.vendors where name = 'Kona Plaster Crew'), false, null)$q$, '%permission%');
end $$;
reset role;

create temp table w as
select (select id from public.projects where job_number = '25-112') p1,
       (select id from public.vendors where name = 'Kona Plaster Crew') sub,
       (select id from public.vendors where name = 'Pacific Pool Supply') notsub,
       (select id from public.cost_codes where code = '01') cc;
grant select on w to authenticated;

-- Numbering: WO-<job>-<seq>, retries with the same key don't make a second one.
select tests.as_user('pm@mca.test');
do $$
declare r jsonb; r2 jsonb; k uuid := gen_random_uuid(); lines jsonb;
begin
  lines := jsonb_build_array(jsonb_build_object('description', 'Plaster main pool', 'quantity', '1', 'unit', 'ls', 'unit_price', '18,500', 'cost_code_id', (select cc from w)),
                             jsonb_build_object('description', 'Plaster spa', 'quantity', '2', 'unit_price', '1250.255', 'cost_code_id', (select cc from w)));
  r := public.save_work_order(null, k, (select p1 from w), (select sub from w), '{"title":"Interior plaster","start_date":"2027-02-01","completion_date":"2027-02-20","retainage_percent":"10"}', lines);
  perform tests.eq(r ->> 'wo_number', 'WO-25-112-0001', 'first work order number');
  r2 := public.save_work_order(null, k, (select p1 from w), (select sub from w), '{"title":"Interior plaster"}', lines);
  perform tests.eq(r2 ->> 'id', r ->> 'id', 'same key, same work order');
  perform tests.eq((select total from public.work_orders where id = (r ->> 'id')::uuid), 21000.51::numeric, 'total from the lines');
  perform tests.eq((select unit from public.work_order_lines where wo_id = (r ->> 'id')::uuid and line_no = 1), 'LS', 'unit upper case');
  perform tests.eq((select signer_email from public.work_orders where id = (r ->> 'id')::uuid), 'kai@konaplaster.test', 'signer defaults to the vendor contact');
  r2 := public.save_work_order(null, gen_random_uuid(), (select p1 from w), (select sub from w), '{"title":"Tile band"}',
    jsonb_build_array(jsonb_build_object('description', 'Tile band', 'quantity', '1', 'unit_price', '4000', 'cost_code_id', (select cc from w))));
  perform tests.eq(r2 ->> 'wo_number', 'WO-25-112-0002', 'second work order number');
  perform tests.expect_error(format($q$select public.save_work_order(null, gen_random_uuid(), %L, %L, '{"title":"x y"}', '[{"description":"a","quantity":"1","unit_price":"1","cost_code_id":"%s"}]')$q$,
    (select p1 from w), (select notsub from w), (select cc from w)), '%isn''t marked as a subcontractor%');
  perform tests.expect_error(format($q$select public.save_work_order(null, gen_random_uuid(), %L, %L, '{"title":"x y"}', '[{"description":"a","quantity":"0","unit_price":"1","cost_code_id":"%s"}]')$q$,
    (select p1 from w), (select sub from w), (select cc from w)), '%more than 0%');
  perform tests.expect_error(format($q$select public.save_work_order(null, gen_random_uuid(), %L, %L, '{"title":"x y","start_date":"2027-03-01","completion_date":"2027-02-01"}', '[{"description":"a","quantity":"1","unit_price":"1","cost_code_id":"%s"}]')$q$,
    (select p1 from w), (select sub from w), (select cc from w)), '%before the start%');
  perform tests.expect_error(format($q$select public.save_work_order(%L, null, null, %L, '{"title":"Interior plaster"}', '[{"description":"a","quantity":"1","unit_price":"1","cost_code_id":"%s"}]', 99)$q$,
    r ->> 'id', (select sub from w), (select cc from w)), '%Someone else changed%');
end $$;
reset role;

-- The outsider can't see or add work orders; the coordinator can draft but not send.
select tests.as_user('outsider@mca.test');
do $$ begin
  perform tests.eq((select count(*)::int from public.work_orders), 0, 'outsider sees no work orders');
  perform tests.expect_error(format($q$select public.save_work_order(null, gen_random_uuid(), %L, %L, '{"title":"x y"}', '[{"description":"a","quantity":"1","unit_price":"1","cost_code_id":"%s"}]')$q$,
    (select p1 from w), (select sub from w), (select cc from w)), '%not found%');
end $$;
reset role;
select tests.as_user('coord@mca.test');
do $$ begin
  perform tests.eq((select count(*)::int from public.work_order_summary), 2, 'coordinator sees the job''s work orders');
  perform tests.expect_error($q$select public.send_work_order((select id from public.work_orders where wo_number = 'WO-25-112-0001'), 'Kai Nakamura', 'kai@konaplaster.test')$q$, '%permission%');
  perform tests.eq((public.work_order_actions((select id from public.work_orders where wo_number = 'WO-25-112-0001')) ->> 'send')::boolean, false, 'coordinator can''t send');
end $$;
reset role;

-- Nothing to sign yet: it can't be sent. The document to sign must be a PDF.
select tests.as_user('pm@mca.test');
do $$
declare wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0001');
begin
  perform tests.expect_error(format('select public.send_work_order(%L, %L, %L)', wo, 'Kai Nakamura', 'kai@konaplaster.test'), '%document to be signed%');
  perform tests.expect_error(format('select tests.wo_sign_doc(%L, %L)', wo, 'image/png'), '%must be a PDF%');
  perform tests.expect_error(format($q$select public.begin_document('vendor', %L, 'signing_document', 'x.pdf', 'application/pdf', 10)$q$, (select sub from w)), '%can''t be attached here%');
end $$;
reset role;
do $$ begin
  perform tests.wo_sign_doc((select id from public.work_orders where wo_number = 'WO-25-112-0001'));
  perform tests.wo_sign_doc((select id from public.work_orders where wo_number = 'WO-25-112-0002'));
end $$;

-- No documents: nothing goes out, and the President, VP and PM are emailed once.
select tests.as_user('pm@mca.test');
do $$
declare r jsonb; wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0001');
begin
  r := public.send_work_order(wo, 'Kai Nakamura', 'kai@konaplaster.test');
  perform tests.eq((r ->> 'sent')::boolean, false, 'blocked without documents');
  perform tests.eq(jsonb_array_length(r -> 'problems'), 3, 'three problems');
  perform tests.eq(r -> 'problems' ->> 0, 'Insurance certificate is missing', 'problem text');
  perform tests.eq(jsonb_array_length(r -> 'notified'), 3, 'three people told');
  perform tests.eq((select status::text from public.work_orders where id = wo), 'draft', 'still a draft');
  r := public.send_work_order(wo, 'Kai Nakamura', 'kai@konaplaster.test');
  perform tests.eq((r ->> 'sent')::boolean, false, 'still blocked');
end $$;
reset role;
do $$ begin
  perform tests.eq((select count(*)::int from public.notifications where type = 'wo_compliance'), 3, 'one alert each, not repeated');
  perform tests.eq((select count(*)::int from public.notifications where type = 'wo_compliance' and email_status = 'pending'), 3, 'alerts are emailed');
  perform tests.eq((select string_agg(p.email, ',' order by p.email) from public.notifications n join public.profiles p on p.id = n.user_id where n.type = 'wo_compliance'),
    'pm@mca.test,pres@mca.test,vp@mca.test', 'President, VP and the job''s PM');
  perform tests.eq((select count(*)::int from public.outbound_emails), 0, 'nothing went to the subcontractor');
end $$;

-- An expired insurance certificate still blocks. A current one lets it go.
do $$
declare sub uuid := (select sub from w);
begin
  perform tests.wo_attach(sub, 'w9', null);
  perform tests.wo_attach(sub, 'license', public.company_today() + 200);
  perform tests.wo_attach(sub, 'insurance', public.company_today() - 1);
  perform tests.eq((select status from public.vendor_compliance_items(sub) where kind = 'insurance'), 'expired', 'expired insurance');
  perform tests.eq((select status from public.vendor_compliance_items(sub) where kind = 'w9'), 'current', 'W-9 needs no expiry');
end $$;
select tests.as_user('pm@mca.test');
do $$
declare r jsonb; wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0001');
begin
  r := public.send_work_order(wo, 'Kai Nakamura', 'kai@konaplaster.test');
  perform tests.eq((r ->> 'sent')::boolean, false, 'blocked by expired insurance');
  perform tests.eq(r -> 'problems' ->> 0, 'Insurance certificate expired ' || to_char(public.company_today() - 1, 'FMMon FMDD, YYYY'), 'says when it expired');
end $$;
reset role;
do $$ begin perform tests.wo_attach((select sub from w), 'insurance', public.company_today() + 100); end $$;
select tests.as_user('pm@mca.test');
do $$
declare r jsonb; wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0001'); before numeric; after numeric;
begin
  perform tests.eq((public.vendor_compliance((select sub from w)) ->> 'ok')::boolean, true, 'all current now');
  before := (select committed_amount from public.budget_summary((select p1 from w)) where code = '01');
  perform tests.expect_error(format('select public.send_work_order(%L, %L, %L)', wo, 'K', 'kai@konaplaster.test'), '%name of the person%');
  perform tests.expect_error(format('select public.send_work_order(%L, %L, %L)', wo, 'Kai Nakamura', 'not-an-email'), '%email address%');
  r := public.send_work_order(wo, 'Kai Nakamura', 'Kai@KonaPlaster.test');
  perform tests.eq((r ->> 'sent')::boolean, true, 'sent');
  perform tests.eq((select status::text from public.work_orders where id = wo), 'sent', 'status sent');
  after := (select committed_amount from public.budget_summary((select p1 from w)) where code = '01');
  perform tests.eq(coalesce(after, 0) - coalesce(before, 0), 21000.51::numeric, 'sent work order counts as committed');
  perform tests.eq((select count(*)::int from public.work_order_signatures where wo_id = wo and status = 'pending'), 1, 'one open signing request');
  perform tests.expect_error(format('select tests.wo_sign_doc(%L)', wo), '%only be added while the work order is a draft%');
  perform tests.expect_error(format('select public.remove_document(%L, %L)',
    (select id from public.documents where entity_id = wo and category = 'signing_document'), 'wrong file'), '%sent for signature%');
  perform tests.expect_error(format('select public.save_work_order(%L, null, null, %L, %L, %L)', wo, (select sub from w), '{"title":"changed"}',
    jsonb_build_array(jsonb_build_object('description', 'x', 'quantity', '1', 'unit_price', '1', 'cost_code_id', (select cc from w)))), '%Recall it first%');
  perform tests.expect_error(format('select token_hash from public.work_order_signatures where wo_id = %L', wo), '%permission denied%');
end $$;
reset role;
do $$
declare wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0001');
begin
  perform tests.eq((select count(*)::int from public.outbound_emails where wo_id = wo and status = 'pending' and to_email = 'kai@konaplaster.test'), 1, 'signing email queued');
  perform tests.eq(length(tests.wo_token(wo)), 64, 'token in the link');
  perform tests.eq((select token_hash from public.work_order_signatures where wo_id = wo), tests.hash(tests.wo_token(wo)), 'only the hash is stored');
end $$;

-- The signing page, as the Edge Function calls it.
set role service_role;
do $$
declare wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0001'); h text; r jsonb;
begin
  h := tests.hash(tests.wo_token(wo));
  perform tests.expect_error($q$select public.signing_view(repeat('0', 64))$q$, '%isn''t valid%');
  r := public.signing_view(h);
  perform tests.eq(r ->> 'state', 'pending', 'open link');
  perform tests.eq(r #>> '{document,work_order,wo_number}', 'WO-25-112-0001', 'shows the work order');
  perform tests.eq(jsonb_array_length(r #> '{document,lines}'), 2, 'with its lines');
  perform tests.eq(r #>> '{document,documents,0,file_name}', 'Subcontract.pdf', 'and the document to sign');
  perform tests.eq(r #>> '{document,documents,0,sha256}', repeat('c', 64), 'with its fingerprint');
  perform tests.eq(public.signing_document_file(h, (r #>> '{document,documents,0,id}')::uuid) ->> 'file_name', 'Subcontract.pdf', 'signer can open it');
  perform tests.expect_error(format('select public.signing_document_file(%L, %L)', h, gen_random_uuid()), '%isn''t part of this work order%');
  perform tests.expect_error(format('select public.signing_sign(%L, %L, %L, null, null)', h, 'Kai Nakamura', 'data:image/png;base64,AAAA'), '%Draw your signature%');
  perform tests.expect_error(format('select public.signing_sign(%L, %L, %L, null, null)', h, 'K', 'data:image/png;base64,' || repeat('A', 300)), '%full name%');
  r := public.signing_sign(h, 'Kai Nakamura', 'data:image/png;base64,' || repeat('A', 300), '203.0.113.9', 'Test browser');
  perform tests.eq(r ->> 'signed_name', 'Kai Nakamura', 'signed');
  perform tests.expect_error(format('select public.signing_sign(%L, %L, %L, null, null)', h, 'Kai Nakamura', 'data:image/png;base64,' || repeat('A', 300)), '%already signed%');
  perform tests.eq(public.signing_view(h) ->> 'state', 'signed', 'link shows signed');
  r := public.begin_work_order_pdf((r ->> 'signature_id')::uuid, 5000);
  perform tests.eq((r ->> 'existing')::boolean, false, 'signed PDF row made');
  perform public.complete_document((r ->> 'id')::uuid, 5100, repeat('b', 64));
  perform tests.eq((public.signing_pdf(h) ->> 'ready')::boolean, true, 'signed PDF ready');
  perform tests.eq(jsonb_array_length(public.signing_source_files((r ->> 'id')::uuid)), 0, 'source files are looked up by signature');
  perform tests.eq(jsonb_array_length(public.signing_source_files((select id from public.work_order_signatures where wo_id = wo))), 1, 'the signed PDF is built from the document');
  perform public.signing_queue_copy(tests.wo_token(wo));
  perform tests.eq((select cardinality(attachments) from public.outbound_emails where wo_id = wo and subject like 'Signed copy%'), 1, 'signed copy email attaches the PDF');
end $$;
reset role;
do $$
declare wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0001');
begin
  perform tests.eq((select status::text from public.work_orders where id = wo), 'signed', 'work order signed');
  perform tests.eq((select signer_ip from public.work_order_signatures where wo_id = wo), '203.0.113.9', 'IP recorded');
  perform tests.eq((select count(*)::int from public.notifications where type = 'wo_signed' and user_id = tests.uid('pm@mca.test')), 1, 'PM told it was signed');
  perform tests.eq((select count(*)::int from public.audit_logs where entity_id = wo and action in ('send', 'view', 'sign')), 3, 'sent, opened and signed are logged');
end $$;
select tests.as_user('pm@mca.test');
do $$ begin
  perform tests.expect_error($q$select public.remove_document((select id from public.documents where category = 'work_order_pdf'), 'oops')$q$, '%can''t be removed%');
  perform tests.eq((select count(*)::int from public.documents where entity_type = 'work_order' and category = 'work_order_pdf'), 1, 'PM sees the signed PDF');
end $$;
reset role;

-- Recall and decline on the second work order.
select tests.as_user('pm@mca.test');
do $$
declare wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0002');
begin
  perform tests.eq((public.send_work_order(wo, 'Kai Nakamura', 'kai@konaplaster.test') ->> 'sent')::boolean, true, 'second sent');
  perform tests.expect_error(format('select public.recall_work_order(%L, %L)', wo, ''), '%reason%');
  perform public.recall_work_order(wo, 'Wrong amount');
  perform tests.eq((select status::text from public.work_orders where id = wo), 'draft', 'recalled to draft');
end $$;
reset role;
do $$
declare wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0002');
begin
  perform tests.eq((select status from public.outbound_emails where wo_id = wo), 'cancelled', 'unsent email cancelled');
  perform tests.eq((select link_path from public.outbound_emails where wo_id = wo), null, 'and its link removed');
  perform tests.eq((select status from public.work_order_signatures where wo_id = wo), 'cancelled', 'link closed');
end $$;
select tests.as_user('pm@mca.test');
do $$ begin
  perform tests.eq((public.send_work_order((select id from public.work_orders where wo_number = 'WO-25-112-0002'), 'Kai Nakamura', 'kai@konaplaster.test') ->> 'sent')::boolean, true, 'sent again');
end $$;
reset role;
set role service_role;
do $$
declare h text := tests.hash(tests.wo_token((select id from public.work_orders where wo_number = 'WO-25-112-0002')));
begin
  perform tests.expect_error(format('select public.signing_decline(%L, %L, null, null)', h, ''), '%why%');
  perform public.signing_decline(h, 'Price is too low for the tile we need', '203.0.113.9', 'Test browser');
  perform tests.eq(public.signing_view(h) ->> 'state', 'declined', 'shows declined');
  perform tests.expect_error(format('select public.signing_sign(%L, %L, %L, null, null)', h, 'Kai Nakamura', 'data:image/png;base64,' || repeat('A', 300)), '%withdrawn or declined%');
end $$;
-- The email sender gets the full link, and the link is removed once it is sent.
do $$
declare r record; n int := 0;
begin
  for r in select * from public.claim_outbound_emails(10) loop
    perform tests.eq(r.link like 'https://kiran28092001.github.io/Purchase-Order-System/sign#%', true, 'full link');
    perform tests.eq(jsonb_array_length(r.attachments), 1, 'one file attached');
    if r.subject like 'Signed copy%' then
      perform tests.eq(r.attachments -> 0 ->> 'file_name', 'WO-25-112-0001-signed.pdf', 'signed copy attached');
    else
      n := n + 1;
      perform tests.eq(r.attachments -> 0 ->> 'file_name', 'Subcontract.pdf', 'the document to sign is attached');
    end if;
    perform public.finish_outbound_emails(array[r.id], '[]');
  end loop;
  perform tests.eq(n, 2, 'two signing emails waiting');
  perform tests.eq((select count(*)::int from public.outbound_emails where link_path is not null), 0, 'no links kept after sending');
end $$;
reset role;
do $$ begin
  perform tests.eq((select status::text from public.work_orders where wo_number = 'WO-25-112-0002'), 'declined', 'work order declined');
  perform tests.eq((select count(*)::int from public.notifications where type = 'wo_declined'), 1, 'PM told it was declined');
end $$;
select tests.as_user('pm@mca.test');
do $$
declare wo uuid := (select id from public.work_orders where wo_number = 'WO-25-112-0002');
begin
  perform tests.eq((public.work_order_actions(wo) ->> 'edit')::boolean, true, 'declined can be edited');
  perform public.save_work_order(wo, null, null, (select sub from w), '{"title":"Tile band"}',
    jsonb_build_array(jsonb_build_object('description', 'Tile band', 'quantity', '1', 'unit_price', '4600', 'cost_code_id', (select cc from w))));
  perform tests.eq((select status::text from public.work_orders where id = wo), 'draft', 'edited back to draft');
  perform public.void_work_order(wo, 'Not needed');
  perform public.complete_work_order((select id from public.work_orders where wo_number = 'WO-25-112-0001'));
  perform tests.expect_error($q$select public.void_work_order((select id from public.work_orders where wo_number = 'WO-25-112-0001'), 'x y')$q$, '%completed work order can''t be voided%');
end $$;
reset role;

-- Daily: a subcontractor on an open work order loses its license.
select tests.as_user('pm@mca.test');
do $$
declare r jsonb; lines jsonb := jsonb_build_array(jsonb_build_object('description', 'Start-up', 'quantity', '1', 'unit_price', '900', 'cost_code_id', (select cc from w)));
begin
  r := public.save_work_order(null, gen_random_uuid(), (select p1 from w), (select sub from w), '{"title":"Start-up"}', lines);
  perform tests.wo_sign_doc((r ->> 'id')::uuid);
  perform tests.eq((public.send_work_order((r ->> 'id')::uuid, 'Kai Nakamura', 'kai@konaplaster.test') ->> 'sent')::boolean, true, 'third sent');
end $$;
reset role;
select tests.as_user('admin@mca.test');
do $$ begin
  perform public.remove_document((select id from public.documents where entity_type = 'vendor' and category = 'license' and status = 'active'), 'Revoked by the state');
end $$;
reset role;
do $$ begin
  perform tests.eq(public.run_work_order_compliance(), 3, 'three people told about the open work order');
  perform tests.eq(public.run_work_order_compliance(), 3, 'the job runs again');
  perform tests.eq((select count(*)::int from public.notifications where type = 'wo_compliance' and dedupe_key like 'wo_exp:%'), 3, 'but each is told once');
end $$;
