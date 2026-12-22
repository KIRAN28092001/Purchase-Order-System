-- Local e2e seed. Fake people and data only.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator login noinherit; end if;
end $$;
grant anon, authenticated, service_role to authenticator;

insert into auth.users (id, email, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000000a1','admin@example.test','{"full_name":"Alex Admin"}'),
 ('00000000-0000-0000-0000-0000000000a2','pm@example.test','{"full_name":"Pat Manager"}'),
 ('00000000-0000-0000-0000-0000000000a3','proc@example.test','{"full_name":"Robin Buyer"}'),
 ('00000000-0000-0000-0000-0000000000a4','vp@example.test','{"full_name":"Val President"}'),
 ('00000000-0000-0000-0000-0000000000a5','coord@example.test','{"full_name":"Casey Coordinator"}'),
 ('00000000-0000-0000-0000-0000000000a6','new@example.test','{"full_name":"Nico Newhire"}'),
 ('00000000-0000-0000-0000-0000000000a7','acct@example.test','{"full_name":"Ari Accounts"}');
update public.profiles set is_active = true where email <> 'new@example.test';
update public.profiles set full_name = u.raw_user_meta_data->>'full_name' from auth.users u where u.id = profiles.id;
insert into public.user_roles (user_id, role_id) values
 ('00000000-0000-0000-0000-0000000000a1','administrator'),
 ('00000000-0000-0000-0000-0000000000a2','project_manager'),
 ('00000000-0000-0000-0000-0000000000a3','procurement_manager'),
 ('00000000-0000-0000-0000-0000000000a4','vice_president'),
 ('00000000-0000-0000-0000-0000000000a5','project_coordinator'),
 ('00000000-0000-0000-0000-0000000000a7','accounting');
insert into public.projects (id, job_number, name, client_name, location, status, contract_value, project_manager_id) values
 ('00000000-0000-0000-0000-0000000000b1','24-117','Kapolei Community Pool','City and County','Kapolei, HI','active',1850000,'00000000-0000-0000-0000-0000000000a2'),
 ('00000000-0000-0000-0000-0000000000b2','24-131','Hotel Lap Pool Renovation','Waikiki Resort LLC','Honolulu, HI','active',640000,'00000000-0000-0000-0000-0000000000a2');
insert into public.project_members (project_id, user_id) values
 ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000a5');
insert into public.vendors (name, category, contact_name, phone, email, payment_terms) values
 ('Pacific Pool Supply','Equipment','Jordan Lee','808-555-0101','orders@pps.example.test','Net 30'),
 ('Island Rebar Co','Rebar','Sam Kim','808-555-0144',null,'Net 15'),
 ('Aloha Tile and Stone','Tile',null,null,null,'Net 30');
