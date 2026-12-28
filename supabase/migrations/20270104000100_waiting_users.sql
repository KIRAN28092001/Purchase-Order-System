-- Approval for people who didn't come through an invite. An account made another way (for
-- example in the Supabase dashboard) started inactive and waited on the "Waiting for access"
-- screen, but only invited people reached the approval card, the bell and the email.
-- Now anyone who has signed in or confirmed their email, has no roles, wasn't removed and
-- never had an invite is waiting for approval too.

create or replace function public.is_waiting_user(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
    where p.id = p_user and not p.is_active and p.removed_at is null
      and public.invite_accepted(p.id)
      and not exists (select 1 from public.user_roles ur where ur.user_id = p.id)
      and not exists (select 1 from public.user_invites i where i.user_id = p.id)
  )
$$;

-- People waiting who didn't come through an invite (invited people are in admin_invites).
create or replace function public.waiting_users()
returns table (id uuid, email text, full_name text, job_title text, created_at timestamptz, last_sign_in_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_permission('users.manage');
  return query
  select p.id, p.email, p.full_name, p.job_title, p.created_at, u.last_sign_in_at
  from public.profiles p join auth.users u on u.id = p.id
  where public.is_waiting_user(p.id)
  order by p.created_at desc;
end $$;

-- Called from the waiting screen. Tells the people who manage users, once per person.
create or replace function public.request_approval() returns boolean
language plpgsql security definer set search_path = public as $$
declare
  inv public.user_invites;
  pr public.profiles;
  u uuid;
  v_name text;
  v_title text;
  v_body text;
  v_key text;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into inv from public.user_invites where user_id = auth.uid() and status = 'pending';
  if found then
    if not public.invite_accepted(inv.user_id) then return false; end if;
    v_name := inv.full_name;
    v_body := format('%s <%s> accepted the invitation and chose a password. Approve them in Settings, Users to give them access.', inv.full_name, inv.email);
    v_key := 'user_approval:' || inv.id;
  elsif public.is_waiting_user(auth.uid()) then
    select * into pr from public.profiles where id = auth.uid();
    v_name := coalesce(nullif(trim(pr.full_name), ''), pr.email);
    v_body := format('%s <%s> signed in and is waiting for access. Approve them in Settings, Users to give them roles.', v_name, pr.email);
    v_key := 'user_approval:user:' || pr.id;
  else
    return false;
  end if;
  v_title := format('%s is waiting for approval', v_name);
  for u in
    select distinct p.id from public.profiles p
    join public.user_roles ur on ur.user_id = p.id
    join public.role_permissions rp on rp.role_id = ur.role_id and rp.permission_key = 'users.manage'
    where p.is_active
  loop
    perform public.notify(u, 'user_approval', v_title, v_body, '/settings?tab=users', 'profile', auth.uid(), v_key, true);
  end loop;
  perform public.send_emails_soon();
  return true;
end $$;

-- Approve someone waiting who didn't come through an invite: active, with these roles.
create or replace function public.approve_user(p_user uuid, p_roles text[]) returns void
language plpgsql security definer set search_path = public as $$
declare
  pr public.profiles;
  v_roles text[] := (select coalesce(array_agg(distinct r order by r), '{}') from unnest(coalesce(p_roles, '{}')) r);
begin
  perform public.require_permission('users.manage');
  if not public.is_waiting_user(p_user) then raise exception 'This person isn''t waiting for approval'; end if;
  if cardinality(v_roles) = 0 then raise exception 'Choose at least one role'; end if;
  if exists (select 1 from unnest(v_roles) r where r not in (select id from public.roles)) then raise exception 'Unknown role'; end if;
  select * into pr from public.profiles where id = p_user for update;
  update public.profiles set is_active = true where id = p_user;
  insert into public.user_roles (user_id, role_id, granted_by) select p_user, r, auth.uid() from unnest(v_roles) r;
  perform public.notify(p_user, 'user_approved', 'Your MCA Procurement account is approved',
    'You can sign in now with your email and password.', '/', 'profile', p_user, 'user_approved:user:' || p_user, true);
  perform public.send_emails_soon();
  perform public.log_audit('approve_user', 'profile', p_user, null,
    format('Approved %s <%s>', coalesce(nullif(trim(pr.full_name), ''), pr.email), pr.email), jsonb_build_object('roles', v_roles));
end $$;

revoke all on function public.is_waiting_user(uuid), public.waiting_users(), public.request_approval(),
  public.approve_user(uuid, text[]) from public, anon, authenticated;
grant execute on function public.waiting_users(), public.request_approval(), public.approve_user(uuid, text[]) to authenticated;
