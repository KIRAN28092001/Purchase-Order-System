-- MCA Procurement: foundation
-- Users, roles, permissions, audit log, notifications, settings.
--
-- Security model used by every migration:
--   * RLS is on for every table. Signed-in users get SELECT only, filtered by policy.
--   * No INSERT/UPDATE/DELETE grants to anon or authenticated. All writes go through
--     SECURITY DEFINER functions that check permissions first.
--   * Every definer function pins search_path.

-- ---------------------------------------------------------------------------
-- Roles and permissions
-- ---------------------------------------------------------------------------
create table public.permissions (
  key text primary key check (key ~ '^[a-z]+(\.[a-z_]+)+$'),
  description text not null
);

create table public.roles (
  id text primary key check (id ~ '^[a-z_]{2,40}$'),
  name text not null,
  description text,
  company_wide boolean not null default false,   -- true: sees and acts on every project
  is_system boolean not null default false,      -- system roles can't be deleted
  created_at timestamptz not null default now()
);

create table public.role_permissions (
  role_id text not null references public.roles(id) on delete cascade,
  permission_key text not null references public.permissions(key) on delete cascade,
  primary key (role_id, permission_key)
);

insert into public.permissions (key, description) values
  ('po.create',           'Create purchase orders'),
  ('po.edit',             'Edit draft purchase orders'),
  ('po.submit',           'Submit purchase orders for approval'),
  ('po.approve',          'Approve or reject purchase orders'),
  ('po.issue',            'Issue approved purchase orders to vendors'),
  ('po.revise',           'Create PO revisions'),
  ('po.void',             'Void purchase orders'),
  ('po.close',            'Close purchase orders'),
  ('grn.create',          'Record goods received'),
  ('grn.return',          'Record returns to vendors'),
  ('vendor.manage',       'Create and edit vendors'),
  ('budget.edit',         'Set budgets and approve budget adjustments'),
  ('invoice.record',      'Record vendor invoices and credit notes'),
  ('payment.record',      'Record payments'),
  ('reconcile.resolve',   'Resolve reconciliation discrepancies'),
  ('report.export',       'Export reports'),
  ('finance.view',        'View financial dashboards and reports'),
  ('numbering.configure', 'Configure PO numbering'),
  ('audit.view',          'View the audit log'),
  ('project.manage',      'Create projects and manage members'),
  ('users.manage',        'Approve users and assign roles'),
  ('settings.manage',     'Change system settings, approval rules and cost codes');

insert into public.roles (id, name, company_wide, is_system, description) values
  ('administrator',       'Administrator',       true,  true, 'Full access'),
  ('president',           'President',           true,  true, 'Company-wide approver'),
  ('vice_president',      'Vice President',      true,  true, 'Company-wide approver'),
  ('senior_management',   'Senior Management',   true,  true, 'Company-wide financial visibility'),
  ('procurement_manager', 'Procurement Manager', true,  true, 'Runs purchasing across all projects'),
  ('accounting',          'Accounting',          true,  true, 'Invoices, payments, reconciliation'),
  ('project_manager',     'Project Manager',     false, true, 'Manages purchasing on assigned projects'),
  ('lead_estimator',      'Lead Estimator',      false, true, 'Requests purchases on assigned projects'),
  ('junior_estimator',    'Junior Estimator',    false, true, 'Requests purchases on assigned projects'),
  ('project_coordinator', 'Project Coordinator', false, true, 'Requests purchases and records receipts'),
  ('approver',            'Approver',            false, true, 'Approves POs on assigned projects'),
  ('viewer',              'Viewer',              false, true, 'Read-only on assigned projects');

insert into public.role_permissions (role_id, permission_key)
select 'administrator', key from public.permissions;

insert into public.role_permissions (role_id, permission_key)
select r, p from (values
  ('president','po.approve'),('president','po.void'),('president','budget.edit'),('president','finance.view'),
  ('president','report.export'),('president','audit.view'),
  ('vice_president','po.approve'),('vice_president','po.void'),('vice_president','budget.edit'),('vice_president','finance.view'),
  ('vice_president','report.export'),('vice_president','audit.view'),
  ('senior_management','po.approve'),('senior_management','finance.view'),('senior_management','report.export'),('senior_management','audit.view'),
  ('procurement_manager','po.create'),('procurement_manager','po.edit'),('procurement_manager','po.submit'),('procurement_manager','po.approve'),
  ('procurement_manager','po.issue'),('procurement_manager','po.revise'),('procurement_manager','po.void'),('procurement_manager','po.close'),
  ('procurement_manager','grn.create'),('procurement_manager','grn.return'),('procurement_manager','vendor.manage'),
  ('procurement_manager','finance.view'),('procurement_manager','report.export'),('procurement_manager','numbering.configure'),
  ('procurement_manager','audit.view'),
  ('accounting','invoice.record'),('accounting','payment.record'),('accounting','reconcile.resolve'),('accounting','po.close'),
  ('accounting','vendor.manage'),('accounting','finance.view'),('accounting','report.export'),('accounting','audit.view'),
  ('project_manager','po.create'),('project_manager','po.edit'),('project_manager','po.submit'),('project_manager','po.approve'),
  ('project_manager','po.issue'),('project_manager','po.revise'),('project_manager','po.void'),('project_manager','grn.create'),
  ('project_manager','grn.return'),('project_manager','finance.view'),('project_manager','report.export'),
  ('lead_estimator','po.create'),('lead_estimator','po.edit'),('lead_estimator','po.submit'),('lead_estimator','finance.view'),
  ('junior_estimator','po.create'),('junior_estimator','po.edit'),('junior_estimator','po.submit'),
  ('project_coordinator','po.create'),('project_coordinator','po.edit'),('project_coordinator','po.submit'),
  ('project_coordinator','grn.create'),('project_coordinator','grn.return'),
  ('approver','po.approve'),('approver','finance.view')
) v(r, p);

-- ---------------------------------------------------------------------------
-- Profiles (one per auth user) and role assignments
-- ---------------------------------------------------------------------------
create table public.departments (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) between 2 and 80),
  is_active boolean not null default true
);
insert into public.departments (name) values
  ('Field Operations'), ('Project Management'), ('Estimating'), ('Procurement'), ('Accounting'), ('Executive');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete restrict,
  email text not null,
  full_name text not null default '' check (length(full_name) <= 120),
  employee_code text unique check (employee_code is null or length(employee_code) <= 40),
  job_title text check (job_title is null or length(job_title) <= 120),
  phone text check (phone is null or length(phone) <= 40),
  department_id uuid references public.departments(id),
  is_active boolean not null default false,   -- an administrator activates new users
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.user_roles (
  user_id uuid not null references public.profiles(id) on delete cascade,
  role_id text not null references public.roles(id) on delete restrict,
  granted_by uuid references public.profiles(id),
  granted_at timestamptz not null default now(),
  primary key (user_id, role_id)
);
create index user_roles_role_idx on public.user_roles(role_id);

create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;

create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- New auth user -> inactive profile with no role. An administrator activates people and
-- assigns roles. The first administrator is granted once, by hand, after that person signs
-- up (see docs/setup.md). Nobody becomes an administrator automatically.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, is_active)
  values (new.id, lower(new.email),
          left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(new.email, '@', 1)), 120),
          false)
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
create table public.app_settings (
  key text primary key,
  value jsonb not null,
  description text,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id)
);
insert into public.app_settings (key, value, description) values
  ('company', jsonb_build_object('name', 'MC Aquatic Construction', 'address', '', 'phone', '', 'email', ''),
     'Company details printed on PO documents'),
  ('default_tax_percent', '0'::jsonb, 'Default tax percent for new PO lines'),
  ('timezone', '"Pacific/Honolulu"'::jsonb, 'Time zone used for dates in PO numbers'),
  ('budget_alert_thresholds', '[75, 90, 100]'::jsonb, 'Budget use percentages that trigger alerts'),
  ('email_notifications_enabled', 'true'::jsonb, 'Queue email copies of notifications');

-- ---------------------------------------------------------------------------
-- Permission helpers (used by policies and functions)
-- ---------------------------------------------------------------------------
create or replace function public.is_active_user() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_active from public.profiles where id = auth.uid()), false)
$$;

-- Does the current user hold a company-wide role?
create or replace function public.is_company_wide() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_active_user() and exists (
    select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id
    where ur.user_id = auth.uid() and r.company_wide)
$$;

create or replace function public.has_role(p_role text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_active_user() and exists (
    select 1 from public.user_roles where user_id = auth.uid() and role_id = p_role)
$$;

-- p_project null: does the user hold the permission through any role?
-- p_project given: through a company-wide role, or a project role plus membership of that project.
-- Membership is checked through project_members, created in the next migration; the
-- function is redefined there. This first version covers company-wide roles only.
create or replace function public.has_permission(p_perm text, p_project uuid default null) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_active_user() and exists (
    select 1 from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    join public.role_permissions rp on rp.role_id = ur.role_id
    where ur.user_id = auth.uid() and rp.permission_key = p_perm
      and (p_project is null or r.company_wide))
$$;

create or replace function public.require_permission(p_perm text, p_project uuid default null) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '28000';
  end if;
  if not public.has_permission(p_perm, p_project) then
    raise exception 'You do not have permission to do this (%).', p_perm using errcode = '42501';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Audit log: append-only
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles(id),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  project_id uuid,
  summary text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_entity_idx on public.audit_logs(entity_type, entity_id, created_at desc);
create index audit_logs_project_idx on public.audit_logs(project_id, created_at desc);

create or replace function public.audit_logs_immutable() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception 'Audit log entries cannot be changed or deleted' using errcode = '42501';
end $$;
create trigger audit_logs_no_update before update or delete on public.audit_logs
  for each row execute function public.audit_logs_immutable();
create trigger audit_logs_no_truncate before truncate on public.audit_logs
  for each statement execute function public.audit_logs_immutable();

create or replace function public.log_audit(p_action text, p_entity_type text, p_entity_id uuid,
  p_project_id uuid default null, p_summary text default null, p_details jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, project_id, summary, details)
  values (auth.uid(), p_action, p_entity_type, p_entity_id, p_project_id, p_summary, coalesce(p_details, '{}'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- Notifications (deduplicated by key)
-- ---------------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null,
  title text not null,
  body text,
  link text,
  entity_type text,
  entity_id uuid,
  dedupe_key text,
  is_read boolean not null default false,
  read_at timestamptz,
  send_email boolean not null default false,
  email_status text not null default 'skipped' check (email_status in ('pending','sent','skipped','failed')),
  created_at timestamptz not null default now(),
  unique (user_id, dedupe_key)
);
create index notifications_user_idx on public.notifications(user_id, is_read, created_at desc);

create or replace function public.notify(p_user uuid, p_type text, p_title text, p_body text, p_link text,
  p_entity_type text default null, p_entity_id uuid default null, p_dedupe_key text default null,
  p_email boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email boolean := p_email and coalesce((select (value)::text::boolean from public.app_settings
                                           where key = 'email_notifications_enabled'), false);
begin
  if p_user is null then return; end if;
  if not exists (select 1 from public.profiles where id = p_user and is_active) then return; end if;
  insert into public.notifications (user_id, type, title, body, link, entity_type, entity_id, dedupe_key,
                                    send_email, email_status)
  values (p_user, p_type, p_title, p_body, p_link, p_entity_type, p_entity_id, p_dedupe_key,
          v_email, case when v_email then 'pending' else 'skipped' end)
  on conflict (user_id, dedupe_key) do nothing;
end $$;

create or replace function public.mark_notifications_read(p_ids uuid[]) returns void
language sql security definer set search_path = public as $$
  update public.notifications set is_read = true, read_at = now()
  where user_id = auth.uid() and id = any(p_ids) and not is_read
$$;

-- ---------------------------------------------------------------------------
-- User administration
-- ---------------------------------------------------------------------------
create or replace function public.admin_set_user(p_user uuid, p_active boolean, p_full_name text default null,
  p_employee_code text default null, p_job_title text default null, p_phone text default null,
  p_department uuid default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_permission('users.manage');
  if p_user = auth.uid() and not p_active then
    raise exception 'You cannot deactivate your own account';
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

create or replace function public.admin_set_user_roles(p_user uuid, p_roles text[]) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_before text[];
begin
  perform public.require_permission('users.manage');
  if exists (select 1 from unnest(p_roles) r where r not in (select id from public.roles)) then
    raise exception 'Unknown role';
  end if;
  if p_user = auth.uid() and 'administrator' <> all(coalesce(p_roles, '{}')) then
    raise exception 'You cannot remove your own Administrator role';
  end if;
  select coalesce(array_agg(role_id order by role_id), '{}') into v_before from public.user_roles where user_id = p_user;
  delete from public.user_roles where user_id = p_user and role_id <> all(coalesce(p_roles, '{}'));
  insert into public.user_roles (user_id, role_id, granted_by)
  select p_user, r, auth.uid() from unnest(coalesce(p_roles, '{}')) r
  on conflict do nothing;
  perform public.log_audit('update', 'profile', p_user, null, 'Changed user roles',
    jsonb_build_object('from', v_before, 'to', p_roles));
end $$;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.permissions enable row level security;
alter table public.roles enable row level security;
alter table public.role_permissions enable row level security;
alter table public.departments enable row level security;
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.app_settings enable row level security;
alter table public.audit_logs enable row level security;
alter table public.notifications enable row level security;

create policy permissions_read on public.permissions for select to authenticated using (true);
create policy roles_read on public.roles for select to authenticated using (true);
create policy role_permissions_read on public.role_permissions for select to authenticated using (true);
create policy departments_read on public.departments for select to authenticated using (true);
create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_active_user());
create policy user_roles_read on public.user_roles for select to authenticated
  using (user_id = auth.uid() or public.is_active_user());
create policy app_settings_read on public.app_settings for select to authenticated using (public.is_active_user());
create policy audit_logs_read on public.audit_logs for select to authenticated
  using (public.has_permission('audit.view') or actor_id = auth.uid());
create policy notifications_read on public.notifications for select to authenticated using (user_id = auth.uid());
