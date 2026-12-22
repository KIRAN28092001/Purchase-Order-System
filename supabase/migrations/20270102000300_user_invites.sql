-- Inviting people. Someone who can manage users enters an email, a name and roles; the
-- invite-user Edge Function records it here and asks Supabase Auth to email an invitation.
-- The person follows the link and chooses a password. Their account stays inactive until
-- someone who manages users approves it, with the invite's roles or others they pick.

create table public.user_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null check (length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  full_name text not null check (length(full_name) between 2 and 120),
  job_title text check (job_title is null or length(job_title) <= 120),
  department_id uuid references public.departments(id),
  roles text[] not null check (cardinality(roles) between 1 and 20),
  status text not null default 'pending' check (status in ('pending', 'approved', 'cancelled')),
  user_id uuid references public.profiles(id),
  invited_by uuid not null references public.profiles(id),
  invited_at timestamptz not null default now(),
  last_sent_at timestamptz,
  send_count int not null default 0,
  last_error text check (last_error is null or length(last_error) <= 500),
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles(id),
  approved_at timestamptz,
  approved_by uuid references public.profiles(id)
);
create unique index user_invites_one_pending on public.user_invites (lower(email)) where status = 'pending';
alter table public.user_invites enable row level security;
-- No policies: read through admin_invites() only.

-- A new account always starts inactive with no role. With an invite, it takes the invite's
-- name, job title and department, and is linked to the invite for approval.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare inv public.user_invites;
begin
  select * into inv from public.user_invites where lower(email) = lower(new.email) and status = 'pending' and user_id is null;
  insert into public.profiles (id, email, full_name, job_title, department_id, is_active)
  values (new.id, lower(new.email),
          left(coalesce(inv.full_name, nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(new.email, '@', 1)), 120),
          inv.job_title, inv.department_id, false)
  on conflict (id) do nothing;
  if inv.id is not null then
    update public.user_invites set user_id = new.id where id = inv.id;
    insert into public.audit_logs (actor_id, action, entity_type, entity_id, project_id, summary, details)
    values (inv.invited_by, 'invite', 'profile', new.id, null, format('Invited %s <%s>', inv.full_name, lower(new.email)),
      jsonb_build_object('roles', inv.roles, 'invite_id', inv.id));
  end if;
  return new;
end $$;

-- Whether the account behind an invite has been used yet.
create or replace function public.invite_accepted(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and exists (select 1 from auth.users u where u.id = p_user
    and (u.last_sign_in_at is not null or u.email_confirmed_at is not null))
$$;

-- Step one, as the person inviting (the Edge Function calls it with their token). Checks
-- they may manage users and records the invite. For someone invited before who never
-- accepted, it updates their roles and details, and the email goes again.
create or replace function public.begin_user_invite(p_email text, p_full_name text, p_roles text[],
  p_job_title text default null, p_department uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := trim(coalesce(p_full_name, ''));
  v_job text := nullif(trim(coalesce(p_job_title, '')), '');
  v_roles text[] := (select coalesce(array_agg(distinct r order by r), '{}') from unnest(coalesce(p_roles, '{}')) r);
  pr public.profiles;
  inv public.user_invites;
begin
  perform public.require_permission('users.manage');
  if length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email address'; end if;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'Enter their name'; end if;
  if v_job is not null and length(v_job) > 120 then raise exception 'The job title is too long'; end if;
  if cardinality(v_roles) = 0 then raise exception 'Choose at least one role'; end if;
  if exists (select 1 from unnest(v_roles) r where r not in (select id from public.roles)) then raise exception 'Unknown role'; end if;
  if p_department is not null and not exists (select 1 from public.departments where id = p_department) then raise exception 'Unknown department'; end if;

  select * into pr from public.profiles where email = v_email;
  if found then
    -- Only an account that came from an invite and was never used can be invited again.
    if public.invite_accepted(pr.id) or not exists (select 1 from public.user_invites where user_id = pr.id) then
      raise exception '% already has an account. Find them in the list and edit their roles there.', v_email;
    end if;
    -- Invited before and never accepted: update their details and send again.
    update public.profiles set full_name = v_name, job_title = v_job, department_id = p_department where id = pr.id;
  end if;

  select * into inv from public.user_invites where lower(email) = v_email and status = 'pending' for update;
  if found then
    update public.user_invites set full_name = v_name, job_title = v_job, department_id = p_department, roles = v_roles,
      user_id = coalesce(user_id, pr.id), invited_by = auth.uid(), last_error = null
    where id = inv.id returning * into inv;
  else
    insert into public.user_invites (email, full_name, job_title, department_id, roles, user_id, invited_by)
    values (v_email, v_name, v_job, p_department, v_roles, pr.id, auth.uid()) returning * into inv;
  end if;
  perform public.log_audit('invite', 'profile', inv.user_id, null, format('Invited %s <%s>', v_name, v_email),
    jsonb_build_object('roles', v_roles, 'invite_id', inv.id, 'again', inv.send_count > 0));
  return jsonb_build_object('invite_id', inv.id, 'email', v_email, 'full_name', v_name, 'again', inv.send_count > 0);
end $$;

-- Step two, by the Edge Function with the service key, after asking Auth to send the email.
create or replace function public.finish_user_invite(p_invite uuid, p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_error is null then
    update public.user_invites set last_sent_at = now(), send_count = send_count + 1, last_error = null,
      user_id = coalesce(user_id, (select id from public.profiles where email = user_invites.email))
    where id = p_invite;
  else
    update public.user_invites set last_error = left(p_error, 500) where id = p_invite;
  end if;
end $$;

-- Signed in from the invite and waiting: tell the people who approve accounts, once.
create or replace function public.request_approval() returns boolean
language plpgsql security definer set search_path = public as $$
declare inv public.user_invites; u uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into inv from public.user_invites where user_id = auth.uid() and status = 'pending';
  if not found or not public.invite_accepted(inv.user_id) then return false; end if;
  for u in
    select distinct p.id from public.profiles p
    join public.user_roles ur on ur.user_id = p.id
    join public.role_permissions rp on rp.role_id = ur.role_id and rp.permission_key = 'users.manage'
    where p.is_active
  loop
    perform public.notify(u, 'user_approval', format('%s is waiting for approval', inv.full_name),
      format('%s <%s> accepted the invitation and chose a password. Approve them in Settings, Users to give them access.', inv.full_name, inv.email),
      '/settings?tab=users', 'profile', inv.user_id, 'user_approval:' || inv.id, true);
  end loop;
  perform public.send_emails_soon();
  return true;
end $$;

-- Approve someone who accepted their invite: active, with these roles.
create or replace function public.approve_user_invite(p_invite uuid, p_roles text[]) returns void
language plpgsql security definer set search_path = public as $$
declare
  inv public.user_invites;
  v_roles text[] := (select coalesce(array_agg(distinct r order by r), '{}') from unnest(coalesce(p_roles, '{}')) r);
begin
  perform public.require_permission('users.manage');
  select * into inv from public.user_invites where id = p_invite for update;
  if not found or inv.status <> 'pending' then raise exception 'Invite not found'; end if;
  if not public.invite_accepted(inv.user_id) then raise exception '% hasn''t accepted the invitation yet', inv.email; end if;
  if cardinality(v_roles) = 0 then raise exception 'Choose at least one role'; end if;
  if exists (select 1 from unnest(v_roles) r where r not in (select id from public.roles)) then raise exception 'Unknown role'; end if;
  update public.profiles set is_active = true where id = inv.user_id;
  delete from public.user_roles where user_id = inv.user_id;
  insert into public.user_roles (user_id, role_id, granted_by) select inv.user_id, r, auth.uid() from unnest(v_roles) r;
  update public.user_invites set status = 'approved', approved_at = now(), approved_by = auth.uid(), roles = v_roles where id = inv.id;
  perform public.notify(inv.user_id, 'user_approved', 'Your MCA Procurement account is approved',
    'You can sign in now with your email and the password you chose.', '/', 'profile', inv.user_id, 'user_approved:' || inv.id, true);
  perform public.send_emails_soon();
  perform public.log_audit('approve_user', 'profile', inv.user_id, null, format('Approved %s <%s>', inv.full_name, inv.email),
    jsonb_build_object('roles', v_roles, 'invite_id', inv.id));
end $$;

-- Withdraw an invite, or turn down someone waiting for approval. Their account, if Auth
-- made one, stays inactive with no roles.
create or replace function public.cancel_user_invite(p_invite uuid) returns void
language plpgsql security definer set search_path = public as $$
declare inv public.user_invites;
begin
  perform public.require_permission('users.manage');
  select * into inv from public.user_invites where id = p_invite for update;
  if not found or inv.status <> 'pending' then raise exception 'Invite not found'; end if;
  update public.user_invites set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid() where id = inv.id;
  if inv.user_id is not null then
    update public.profiles set is_active = false where id = inv.user_id;
    delete from public.user_roles where user_id = inv.user_id;
  end if;
  perform public.log_audit('cancel_invite', 'profile', inv.user_id, null, format('Cancelled the invite to %s', inv.email),
    jsonb_build_object('invite_id', inv.id));
end $$;

-- Open invites, for the Users tab.
create or replace function public.admin_invites()
returns table (id uuid, email text, full_name text, roles text[], user_id uuid, invited_by_name text, invited_at timestamptz,
               last_sent_at timestamptz, send_count int, last_error text, accepted boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_permission('users.manage');
  return query
  select i.id, i.email, i.full_name, i.roles, i.user_id, coalesce(nullif(p.full_name, ''), p.email), i.invited_at,
         i.last_sent_at, i.send_count, i.last_error, public.invite_accepted(i.user_id)
  from public.user_invites i left join public.profiles p on p.id = i.invited_by
  where i.status = 'pending' order by i.invited_at desc;
end $$;

revoke all on function public.invite_accepted(uuid), public.begin_user_invite(text, text, text[], text, uuid),
  public.finish_user_invite(uuid, text), public.cancel_user_invite(uuid), public.admin_invites(), public.request_approval(),
  public.approve_user_invite(uuid, text[])
  from public, anon, authenticated;
grant execute on function public.begin_user_invite(text, text, text[], text, uuid), public.cancel_user_invite(uuid),
  public.admin_invites(), public.request_approval(), public.approve_user_invite(uuid, text[]) to authenticated;
grant execute on function public.finish_user_invite(uuid, text) to service_role;
