-- Removing people. A profile can't be deleted: purchase orders, approvals and the audit log
-- point at it, and the history must keep their name. Removing someone instead blocks their
-- sign-in (the remove-user Edge Function bans them in Supabase Auth), makes them inactive,
-- takes away their roles and project memberships, cancels any open invite and hides them
-- from the Users list. They can be restored later; restoring leaves them inactive with no
-- roles until someone edits them.

alter table public.profiles
  add column removed_at timestamptz,
  add column removed_by uuid references public.profiles(id),
  add column remove_reason text check (remove_reason is null or length(remove_reason) <= 500);

-- What still depends on someone, in words, so removal can say what to change first.
create or replace function public.user_blockers(p_user uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(x order by x), '{}') from (
    select format('They are the project manager on %s %s. Pick another project manager first.', p.job_number, p.name) x
    from public.projects p where p.project_manager_id = p_user and p.status in ('planning', 'active', 'on_hold')
    union all
    select format('They are the approver in approval rule level %s. Change that rule first.', r.level)
    from public.approval_rules r where r.approver_user_id = p_user and r.is_active
    union all
    select format('PO %s is waiting for their approval. Change the approver or finish it first.', po.po_number)
    from public.po_approval_steps s join public.po_revisions rv on rv.id = s.revision_id
    join public.purchase_orders po on po.id = rv.po_id
    where s.approver_user_id = p_user and s.status = 'pending'
  ) b
$$;

create or replace function public.remove_user(p_user uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pr public.profiles;
  v_block text[];
begin
  perform public.require_permission('users.manage');
  if p_user = auth.uid() then raise exception 'You can''t remove your own account'; end if;
  select * into pr from public.profiles where id = p_user for update;
  if not found then raise exception 'User not found'; end if;
  if pr.removed_at is not null then return jsonb_build_object('email', pr.email, 'already', true); end if;
  if length(coalesce(trim(p_reason), '')) < 2 then raise exception 'Give a reason for removing them'; end if;
  if exists (select 1 from public.user_roles where user_id = p_user and role_id = 'administrator')
     and not exists (select 1 from public.user_roles ur join public.profiles p on p.id = ur.user_id
                     where ur.role_id = 'administrator' and ur.user_id <> p_user and p.is_active and p.removed_at is null) then
    raise exception '% is the only administrator. Make someone else an administrator first.', coalesce(nullif(pr.full_name, ''), pr.email);
  end if;
  v_block := public.user_blockers(p_user);
  if cardinality(v_block) > 0 then
    raise exception '% can''t be removed yet. %', coalesce(nullif(pr.full_name, ''), pr.email), array_to_string(v_block, ' ');
  end if;
  update public.profiles set is_active = false, removed_at = now(), removed_by = auth.uid(), remove_reason = left(trim(p_reason), 500)
  where id = p_user;
  delete from public.user_roles where user_id = p_user;
  delete from public.project_members where user_id = p_user;
  update public.user_invites set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid()
  where user_id = p_user and status = 'pending';
  perform public.log_audit('remove_user', 'profile', p_user, null, format('Removed %s <%s>', coalesce(nullif(pr.full_name, ''), pr.email), pr.email),
    jsonb_build_object('reason', trim(p_reason)));
  return jsonb_build_object('email', pr.email, 'already', false);
end $$;

create or replace function public.restore_user(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare pr public.profiles;
begin
  perform public.require_permission('users.manage');
  select * into pr from public.profiles where id = p_user for update;
  if not found or pr.removed_at is null then raise exception 'User not found'; end if;
  update public.profiles set removed_at = null, removed_by = null, remove_reason = null where id = p_user;
  perform public.log_audit('restore_user', 'profile', p_user, null, format('Restored %s <%s>', coalesce(nullif(pr.full_name, ''), pr.email), pr.email), '{}'::jsonb);
  return jsonb_build_object('email', pr.email);
end $$;

-- A removed user can't be switched back on from the edit form; restore them first.
create or replace function public.admin_set_user(p_user uuid, p_active boolean, p_full_name text default null,
  p_employee_code text default null, p_job_title text default null, p_phone text default null,
  p_department uuid default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_permission('users.manage');
  if p_user = auth.uid() and not p_active then
    raise exception 'You cannot deactivate your own account';
  end if;
  if p_active and exists (select 1 from public.profiles where id = p_user and removed_at is not null) then
    raise exception 'This user was removed. Restore them first.';
  end if;
  update public.profiles set
    is_active = p_active,
    full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
    employee_code = coalesce(nullif(trim(p_employee_code), ''), employee_code),
    job_title = coalesce(nullif(trim(p_job_title), ''), job_title),
    phone = coalesce(nullif(trim(p_phone), ''), phone),
    department_id = coalesce(p_department, department_id)
  where id = p_user;
  if not found then raise exception 'User not found'; end if;
  perform public.log_audit('update', 'profile', p_user, null,
    case when p_active then 'Updated user' else 'Deactivated user' end, jsonb_build_object('active', p_active));
end $$;

revoke all on function public.user_blockers(uuid), public.remove_user(uuid, text), public.restore_user(uuid) from public, anon, authenticated;
grant execute on function public.remove_user(uuid, text), public.restore_user(uuid) to authenticated;
