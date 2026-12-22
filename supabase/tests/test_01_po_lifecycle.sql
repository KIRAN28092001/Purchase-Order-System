-- End-to-end tests for foundation, projects, vendors, numbering, POs, approvals and revisions.
-- Runs on the local stand-in only (see run_local.sh). Every check raises on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create schema if not exists tests;
grant usage on schema tests to authenticated;

-- Switch identity: role authenticated + JWT subject, the way PostgREST does it.
create or replace function tests.as_user(p_email text) returns void language plpgsql as $$
declare v uuid;
begin
  select id into v from auth.users where email = p_email;
  if v is null then raise exception 'test user % missing', p_email; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, false);
  execute 'set role authenticated';
end $$;
grant execute on function tests.as_user(text) to authenticated;

create or replace function tests.uid(p_email text) returns uuid language sql security definer as $$
  select id from auth.users where email = p_email $$;
grant execute on function tests.uid(text) to authenticated;

-- Runs SQL as the current role and passes only if it fails with a message matching p_like.
create or replace function tests.expect_error(p_sql text, p_like text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm ilike p_like then return; end if;
    raise exception 'expected error like "%", got "%" for: %', p_like, sqlerrm, p_sql;
  end;
  raise exception 'expected error like "%", but it succeeded: %', p_like, p_sql;
end $$;
grant execute on function tests.expect_error(text, text) to authenticated;

create or replace function tests.eq(p_got anyelement, p_want anyelement, p_what text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '% : got %, want %', p_what, p_got, p_want; end if;
end $$;
grant execute on function tests.eq(anyelement, anyelement, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Users. Everyone starts inactive with no role. The first administrator is granted by hand.
-- ---------------------------------------------------------------------------
insert into auth.users (email, raw_user_meta_data) values ('admin@mca.test', '{"full_name":"Ada Admin"}');
do $$ begin
  perform tests.eq((select is_active from public.profiles where email = 'admin@mca.test'), false, 'no automatic admin');
  perform tests.eq((select count(*)::int from public.user_roles), 0, 'no automatic roles');
end $$;
-- The one-off bootstrap from docs/setup.md:
update public.profiles set is_active = true where email = 'admin@mca.test';
insert into public.user_roles (user_id, role_id) select id, 'administrator' from public.profiles where email = 'admin@mca.test';
insert into auth.users (email, raw_user_meta_data) values
  ('pm@mca.test', '{"full_name":"Marcus Reyes"}'), ('coord@mca.test', '{"full_name":"Alana Cruz"}'),
  ('proc@mca.test', '{"full_name":"Dana Ito"}'), ('vp@mca.test', '{"full_name":"Tom Becker"}'),
  ('pres@mca.test', '{"full_name":"Rachel Hoffman"}'), ('acct@mca.test', '{"full_name":"Sam Kalani"}'),
  ('outsider@mca.test', '{"full_name":"Olly Outsider"}'), ('proc2@mca.test', '{"full_name":"Pat Second"}');

do $$ begin
  perform tests.eq((select is_active from public.profiles where email = 'admin@mca.test'), true, 'bootstrap admin active');
  perform tests.eq((select count(*)::int from public.user_roles where user_id = tests.uid('admin@mca.test') and role_id = 'administrator'), 1, 'bootstrap admin has role');
  perform tests.eq((select is_active from public.profiles where email = 'pm@mca.test'), false, 'later users start inactive');
  perform tests.eq((select count(*)::int from public.user_roles where user_id = tests.uid('pm@mca.test')), 0, 'later users have no role');
end $$;

-- An inactive user with no role sees nothing and can do nothing.
select tests.as_user('pm@mca.test');
do $$ begin
  perform tests.eq((select count(*)::int from public.profiles), 1, 'inactive user sees only own profile');
  perform tests.expect_error($q$select public.save_vendor(null,'X Co',null,null,null,null,null,null)$q$, '%permission%');
end $$;
reset role;

-- Direct writes and internal functions are blocked for signed-in users.
select tests.as_user('admin@mca.test');
do $$ begin
  perform tests.expect_error($q$insert into public.vendors (name) values ('Sneaky')$q$, '%permission denied%');
  perform tests.expect_error($q$update public.profiles set is_active = true$q$, '%permission denied%');
  perform tests.expect_error($q$select public.log_audit('x','y',null)$q$, '%permission denied%');
  perform tests.expect_error($q$select public.notify(auth.uid(),'t','t',null,null)$q$, '%permission denied%');
  perform tests.expect_error($q$select public.allocate_po_number(null,null)$q$, '%permission denied%');
  perform tests.expect_error($q$select * from public.po_sequences$q$, '%permission denied%');
end $$;

-- Admin activates users and assigns roles.
do $$ begin
  perform public.admin_set_user(tests.uid(e), true) from unnest(array['pm@mca.test','coord@mca.test','proc@mca.test',
    'vp@mca.test','pres@mca.test','acct@mca.test','outsider@mca.test','proc2@mca.test']) e;
  perform public.admin_set_user_roles(tests.uid('pm@mca.test'), array['project_manager']);
  perform public.admin_set_user_roles(tests.uid('coord@mca.test'), array['project_coordinator']);
  perform public.admin_set_user_roles(tests.uid('proc@mca.test'), array['procurement_manager']);
  perform public.admin_set_user_roles(tests.uid('proc2@mca.test'), array['procurement_manager']);
  perform public.admin_set_user_roles(tests.uid('vp@mca.test'), array['vice_president']);
  perform public.admin_set_user_roles(tests.uid('pres@mca.test'), array['president']);
  perform public.admin_set_user_roles(tests.uid('acct@mca.test'), array['accounting']);
  perform public.admin_set_user_roles(tests.uid('outsider@mca.test'), array['project_coordinator']);
  perform tests.expect_error($q$select public.admin_set_user_roles(auth.uid(), array['viewer'])$q$, '%own Administrator%');
end $$;

-- Projects, members, vendors.
do $$
declare p1 uuid; p2 uuid;
begin
  p1 := public.save_project(null, '25-112', 'Kapalua Bay Resort Pool Renovation', 'Kapalua Bay Resort LLC',
                            'Lahaina, Maui', 'active', 1845000.00, tests.uid('pm@mca.test'));
  p2 := public.save_project(null, '25-118', 'Ward Village Tower 4 Podium Pool', 'Ward Village Partners',
                            'Honolulu, Oahu', 'active', 2260000.00, tests.uid('proc2@mca.test'));
  perform public.set_project_members(p1, array[tests.uid('coord@mca.test')]);
  perform tests.eq((select count(*)::int from public.project_members where project_id = p1), 2, 'PM plus coordinator on 25-112');
  perform public.save_vendor(null, 'Pacific Pool Supply', 'Pool Equipment', 'Grace Yamada', '(808) 555-0142',
                             'orders@pacificpool.test', '91-110 Hanua St, Kapolei, HI', 'Net 30');
  perform tests.expect_error($q$select public.save_vendor(null,' pacific pool supply ',null,null,null,null,null,null)$q$, '%already exists%');
  perform tests.expect_error($q$select public.save_project(null,'25-112','Dup','c','l','active',0,null)$q$, '%duplicate key%');
end $$;
reset role;

-- Shared lookups for the rest of the file.
create temp table ids as
select (select id from public.projects where job_number = '25-112') p1,
       (select id from public.projects where job_number = '25-118') p2,
       (select id from public.vendors where name = 'Pacific Pool Supply') v1,
       (select id from public.cost_codes where code = '08') cc_plumb,
       (select id from public.cost_codes where code = '09') cc_equip;
grant select on ids to authenticated;

-- ---------------------------------------------------------------------------
-- Project scope: an outsider coordinator can't see or buy for 25-112.
-- ---------------------------------------------------------------------------
select tests.as_user('outsider@mca.test');
do $$ begin
  perform tests.eq((select count(*)::int from public.projects), 0, 'outsider sees no projects');
  perform tests.expect_error(format($q$select public.create_po(gen_random_uuid(), %L, %L, null, '{"description":"x"}',
    '[{"description":"a","quantity":"1","unit_price":"1","cost_code_id":"%s"}]')$q$,
    (select p1 from ids), (select v1 from ids), (select cc_plumb from ids)), '%permission%');
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- Coordinator creates a PO. Numbers, idempotency and server-side math.
-- Same lines as the design prototype: grand total must be $8,049.08.
-- ---------------------------------------------------------------------------
select tests.as_user('coord@mca.test');
create temp table t_po (k text primary key, id uuid, no text);
do $$
declare
  r jsonb; r2 jsonb; k uuid := gen_random_uuid();
  lines jsonb := jsonb_build_array(
    jsonb_build_object('item_code','PE-2210','description','Hydrotherapy jet body, 1.5 in','quantity','24','unit','EA',
                       'unit_price','186.50','discount_percent','5','tax_percent','4.712','cost_code_id',(select cc_equip from ids)),
    jsonb_build_object('item_code','PE-3104','description','Return inlet fitting','quantity','36','unit','EA',
                       'unit_price','42.75','tax_percent','4.712','cost_code_id',(select cc_plumb from ids)),
    jsonb_build_object('item_code','PV-0150','description','Sch 40 PVC pipe, 1.5 in x 20 ft','quantity','40','unit','LEN',
                       'unit_price','38.20','tax_percent','4.712','cost_code_id',(select cc_plumb from ids)));
begin
  r := public.create_po(k, (select p1 from ids), (select v1 from ids), null,
         jsonb_build_object('description','Spa jets, fittings and return inlets','freight','385.00',
                            'freight_cost_code_id',(select cc_equip from ids)), lines);
  perform tests.eq(r ->> 'po_number', 'MCA-25-112-0001', 'first PO number');
  r2 := public.create_po(k, (select p1 from ids), (select v1 from ids), null, '{"description":"retry"}', lines);
  perform tests.eq(r2 ->> 'id', r ->> 'id', 'same client key returns the same PO');
  perform tests.eq(r2 ->> 'created', 'false', 'retry did not create');
  insert into t_po values ('a', (r ->> 'id')::uuid, r ->> 'po_number');

  perform tests.eq((select array_agg(line_total order by line_no) from public.po_lines l join public.po_revisions v on v.id = l.revision_id
                    where v.po_id = (r ->> 'id')::uuid), array[4452.56, 1611.52, 1600.00]::numeric[], 'line totals');
  perform tests.eq((select row(subtotal, discount_total, tax_total, freight, grand_total)::text from public.po_revisions
                    where po_id = (r ->> 'id')::uuid), row(7543.00, 223.80, 344.88, 385.00, 8049.08)::text, 'header totals');

  perform tests.expect_error(format($q$select public.save_po_draft(%L, 1, null, null, '{}',
    '[{"description":"a","quantity":"3.12345","unit_price":"1","cost_code_id":"%s"}]')$q$, r ->> 'id', (select cc_plumb from ids)),
    '%at most 4 decimal%');
  perform tests.expect_error(format($q$select public.save_po_draft(%L, 1, null, null, '{}',
    '[{"description":"a","quantity":"0","unit_price":"1","cost_code_id":"%s"}]')$q$, r ->> 'id', (select cc_plumb from ids)),
    '%more than zero%');
  perform tests.expect_error(format($q$select public.save_po_draft(%L, 1, null, null, '{}',
    '[{"description":"a","quantity":"-2","unit_price":"1","cost_code_id":"%s"}]')$q$, r ->> 'id', (select cc_plumb from ids)),
    '%zero or more%');
  perform tests.expect_error(format($q$select public.save_po_draft(%L, 1, null, null, '{"freight":"1.005"}',
    '[{"description":"a","quantity":"1","unit_price":"1","cost_code_id":"%s"}]')$q$, r ->> 'id', (select cc_plumb from ids)),
    '%at most 2 decimal%');
  -- Edit conflict: saving with an old version number fails.
  perform tests.eq(public.save_po_draft((r ->> 'id')::uuid, 1, null, null, '{}', lines), 2, 'save bumps version');
  perform tests.expect_error(format($q$select public.save_po_draft(%L, 1, null, null, '{}', %L)$q$, r ->> 'id', lines),
    '%Someone else saved%');
end $$;

-- Drafts are not commitments.
do $$ begin
  perform tests.eq((select committed_amount from public.po_summary where id = (select id from t_po where k='a')), 0::numeric, 'draft not committed');
  perform tests.eq((select pending_amount from public.po_summary where id = (select id from t_po where k='a')), 0::numeric, 'draft not pending');
end $$;

-- Submit. $8,049.08 needs level 1 (PM) and level 2 (Procurement Manager).
do $$ begin
  perform public.submit_po((select id from t_po where k='a'));
  perform tests.eq((select status::text from public.purchase_orders where id = (select id from t_po where k='a')), 'under_review', 'under review');
  perform tests.eq((select pending_amount from public.po_summary where id = (select id from t_po where k='a')), 8049.08, 'pending amount');
  perform tests.eq((select committed_amount from public.po_summary where id = (select id from t_po where k='a')), 0::numeric, 'pending not committed');
  perform tests.eq((select array_agg(level order by level) from public.po_approval_steps s join public.po_revisions r on r.id = s.revision_id
                    where r.po_id = (select id from t_po where k='a')), array[1,2], 'two approval levels');
  perform tests.expect_error(format('select public.save_po_draft(%L, 3, null, null, %L, null)', (select id from t_po where k='a'), '{}'),
    '%no editable draft%');
end $$;
reset role;

do $$ begin
  perform tests.eq((select count(*)::int from public.notifications n where n.user_id = tests.uid('pm@mca.test')
                    and n.type = 'po_approval_assigned'), 1, 'PM notified for level 1');
  perform tests.eq((select count(*)::int from public.notifications n where n.user_id = tests.uid('proc@mca.test')), 0,
                   'level 2 not notified yet');
end $$;

-- Procurement manager can't jump ahead of level 1; requester can't approve.
select tests.as_user('proc@mca.test');
select tests.expect_error(format('select public.decide_po(%L, %L)', (select id from t_po where k='a'), 'approve'), '%not an approver%');
reset role;
select tests.as_user('coord@mca.test');
select tests.expect_error(format('select public.decide_po(%L, %L)', (select id from t_po where k='a'), 'approve'), '%permission%');
reset role;

-- PM approves level 1, then can't also approve level 2.
select tests.as_user('pm@mca.test');
select public.decide_po((select id from t_po where k='a'), 'approve', 'OK for spa 2');
select tests.expect_error(format('select public.decide_po(%L, %L)', (select id from t_po where k='a'), 'approve'), '%not an approver%');
reset role;

select tests.as_user('proc@mca.test');
select public.decide_po((select id from t_po where k='a'), 'approve');
do $$ begin
  perform tests.eq((select status::text from public.purchase_orders where id = (select id from t_po where k='a')), 'approved', 'approved');
  perform tests.eq((select committed_amount from public.po_summary where id = (select id from t_po where k='a')), 8049.08, 'committed');
  perform tests.eq((select pending_amount from public.po_summary where id = (select id from t_po where k='a')), 0::numeric, 'no longer pending');
  perform tests.eq((select original_total from public.purchase_orders where id = (select id from t_po where k='a')), 8049.08, 'original total');
  perform public.issue_po((select id from t_po where k='a'));
  perform tests.eq((select status::text from public.purchase_orders where id = (select id from t_po where k='a')), 'issued', 'issued');
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- Revision: commitment stays at the approved amount until the revision is approved.
-- ---------------------------------------------------------------------------
select tests.as_user('pm@mca.test');
do $$
declare v int;
begin
  perform tests.expect_error(format('select public.start_po_revision(%L, %L)', (select id from t_po where k='a'), ' '), '%reason%');
  perform tests.eq(public.start_po_revision((select id from t_po where k='a'), 'Spa 2 needs 6 more jets per ASI-07'), 1, 'revision 1');
  perform tests.expect_error(format('select public.start_po_revision(%L, %L)', (select id from t_po where k='a'), 'again'), '%already has a revision%');
  select version into v from public.po_revisions where po_id = (select id from t_po where k='a') and revision_no = 1;
  perform public.save_po_draft((select id from t_po where k='a'), v, null, null, '{}', jsonb_build_array(
    jsonb_build_object('description','Hydrotherapy jet body','quantity','30','unit','EA','unit_price','186.50',
                       'discount_percent','5','tax_percent','4.712','cost_code_id',(select cc_equip from ids)),
    jsonb_build_object('description','Return inlet fitting','quantity','36','unit','EA','unit_price','42.75',
                       'tax_percent','4.712','cost_code_id',(select cc_plumb from ids)),
    jsonb_build_object('description','Sch 40 PVC pipe','quantity','40','unit','LEN','unit_price','38.20',
                       'tax_percent','4.712','cost_code_id',(select cc_plumb from ids))));
  -- 6 more jets: gross 1119.00, disc 55.95, net 1063.05, tax 50.09 -> +1113.14
  perform tests.eq((select grand_total from public.po_revisions where po_id = (select id from t_po where k='a') and revision_no = 1),
                   9162.22, 'revised total');
  perform tests.eq((select committed_amount from public.po_summary where id = (select id from t_po where k='a')), 8049.08,
                   'commitment unchanged while revision is a draft');
  perform public.submit_po((select id from t_po where k='a'));
  perform tests.eq((select committed_amount from public.po_summary where id = (select id from t_po where k='a')), 8049.08,
                   'commitment unchanged while revision is in review');
  perform tests.eq((select status::text from public.purchase_orders where id = (select id from t_po where k='a')), 'issued',
                   'PO stays issued during revision');
end $$;
reset role;

-- The PM submitted revision 1, so level 1 was skipped and Procurement decides.
select tests.as_user('proc@mca.test');
do $$ begin
  perform tests.eq((select string_agg(s.level || ':' || s.status, ',' order by s.level) from public.po_approval_steps s
                    join public.po_revisions r on r.id = s.revision_id
                    where r.po_id = (select id from t_po where k='a') and r.revision_no = 1), '1:skipped,2:pending', 'revision routing');
  perform public.decide_po((select id from t_po where k='a'), 'approve');
  perform tests.eq((select committed_amount from public.po_summary where id = (select id from t_po where k='a')), 9162.22,
                   'commitment is the revised total, not the sum of both');
  perform tests.eq((select original_amount from public.po_summary where id = (select id from t_po where k='a')), 8049.08, 'original kept');
  perform tests.eq((select string_agg(revision_no || ':' || status, ',' order by revision_no) from public.po_revisions
                    where po_id = (select id from t_po where k='a')), '0:superseded,1:approved', 'revision history kept');
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- Request revision, resubmit (round 2), void, and numbers are never reused.
-- ---------------------------------------------------------------------------
select tests.as_user('coord@mca.test');
do $$
declare r jsonb; v int;
begin
  r := public.create_po(gen_random_uuid(), (select p1 from ids), (select v1 from ids), null, '{"description":"Deck drains"}',
         jsonb_build_array(jsonb_build_object('description','Trench grate','quantity','10','unit','LF','unit_price','64',
                                              'cost_code_id',(select cc_plumb from ids))));
  perform tests.eq(r ->> 'po_number', 'MCA-25-112-0002', 'second number');
  insert into t_po values ('b', (r ->> 'id')::uuid, r ->> 'po_number');
  perform public.submit_po((r ->> 'id')::uuid);   -- $640, level 1 only
end $$;
reset role;

select tests.as_user('pm@mca.test');
select tests.expect_error(format('select public.decide_po(%L, %L)', (select id from t_po where k='b'), 'request_revision'), '%reason%');
select public.decide_po((select id from t_po where k='b'), 'request_revision', 'Add the spa drains too');
reset role;

select tests.as_user('coord@mca.test');
do $$
declare v int;
begin
  perform tests.eq((select status::text from public.purchase_orders where id = (select id from t_po where k='b')), 'revision_requested', 'sent back');
  select version into v from public.po_revisions where po_id = (select id from t_po where k='b');
  perform public.save_po_draft((select id from t_po where k='b'), v, null, null, '{}', jsonb_build_array(
    jsonb_build_object('description','Trench grate','quantity','10','unit','LF','unit_price','64','cost_code_id',(select cc_plumb from ids)),
    jsonb_build_object('description','Spa drain','quantity','2','unit','EA','unit_price','88','cost_code_id',(select cc_plumb from ids))));
  perform public.submit_po((select id from t_po where k='b'));
  perform tests.eq((select max(round) from public.po_approval_steps s join public.po_revisions r on r.id = s.revision_id
                    where r.po_id = (select id from t_po where k='b')), 2, 'second approval round');
  perform tests.eq((select count(*)::int from public.po_approval_steps s join public.po_revisions r on r.id = s.revision_id
                    where r.po_id = (select id from t_po where k='b') and s.round = 1 and s.status = 'revision_requested'), 1,
                   'round 1 decision kept in history');
  perform tests.expect_error(format('select public.void_po(%L, %L)', (select id from t_po where k='b'), 'x'), '%permission%');
end $$;
reset role;

select tests.as_user('pm@mca.test');
select public.void_po((select id from t_po where k='b'), 'Duplicate of the spa package');
reset role;
select tests.as_user('coord@mca.test');
do $$
declare r jsonb;
begin
  perform tests.eq((select status::text from public.purchase_orders where id = (select id from t_po where k='b')), 'voided', 'voided');
  perform tests.eq((select committed_amount + pending_amount from public.po_summary where id = (select id from t_po where k='b')),
                   0::numeric, 'voided PO counts for nothing');
  r := public.create_po(gen_random_uuid(), (select p1 from ids), (select v1 from ids), null, '{"description":"Lights"}',
         jsonb_build_array(jsonb_build_object('description','LED','quantity','1','unit','EA','unit_price','10',
                                              'cost_code_id',(select cc_plumb from ids))));
  perform tests.eq(r ->> 'po_number', 'MCA-25-112-0003', 'voided number not reused');
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- PM requests a small PO on their own project: routed to Procurement, not to themselves.
-- Large PO: four levels, four different people.
-- ---------------------------------------------------------------------------
select tests.as_user('pm@mca.test');
do $$
declare r jsonb;
begin
  r := public.create_po(gen_random_uuid(), (select p1 from ids), (select v1 from ids), null, '{"description":"Small"}',
         jsonb_build_array(jsonb_build_object('description','Fittings','quantity','5','unit','EA','unit_price','20',
                                              'cost_code_id',(select cc_plumb from ids))));
  insert into t_po values ('c', (r ->> 'id')::uuid, r ->> 'po_number');
  perform public.submit_po((r ->> 'id')::uuid);
  perform tests.eq((select approver_kind::text || ':' || approver_role_id from public.po_approval_steps s
                    join public.po_revisions v on v.id = s.revision_id where v.po_id = (r ->> 'id')::uuid),
                   'role:procurement_manager', 'PM-requested PO goes to Procurement');
  perform tests.expect_error(format('select public.decide_po(%L, %L)', r ->> 'id', 'approve'), '%not an approver%');

  r := public.create_po(gen_random_uuid(), (select p1 from ids), (select v1 from ids), null,
         jsonb_build_object('description','Filtration skid','requested_by',tests.uid('coord@mca.test')),
         jsonb_build_array(jsonb_build_object('description','Media filter','quantity','2','unit','EA','unit_price','41200',
                                              'cost_code_id',(select cc_equip from ids))));
  insert into t_po values ('d', (r ->> 'id')::uuid, r ->> 'po_number');
end $$;
reset role;
select tests.as_user('coord@mca.test');
select public.submit_po((select id from t_po where k='d'));
reset role;
select tests.as_user('pm@mca.test');   select public.decide_po((select id from t_po where k='d'), 'approve'); reset role;
select tests.as_user('proc@mca.test'); select public.decide_po((select id from t_po where k='d'), 'approve'); reset role;
select tests.as_user('pres@mca.test');
select tests.expect_error(format('select public.decide_po(%L, %L)', (select id from t_po where k='d'), 'approve'), '%not an approver%');
reset role;
select tests.as_user('vp@mca.test');   select public.decide_po((select id from t_po where k='d'), 'approve'); reset role;
select tests.as_user('pres@mca.test'); select public.decide_po((select id from t_po where k='d'), 'approve'); reset role;
do $$ begin
  perform tests.eq((select committed_amount from public.po_summary where id = (select id from t_po where k='d')), 82400.00, '4-level approval');
  perform tests.eq((select count(distinct decided_by)::int from public.po_approval_steps s join public.po_revisions r on r.id = s.revision_id
                    where r.po_id = (select id from t_po where k='d')), 4, 'four different approvers');
end $$;

-- ---------------------------------------------------------------------------
-- Audit log is append-only, even for the database owner.
-- ---------------------------------------------------------------------------
do $$ begin
  perform tests.expect_error('update public.audit_logs set summary = null', '%cannot be changed%');
  perform tests.expect_error('delete from public.audit_logs', '%cannot be changed%');
  perform tests.eq((select count(*)::int > 20 from public.audit_logs), true, 'audit trail written');
end $$;

select 'test_01_po_lifecycle passed' as result;
