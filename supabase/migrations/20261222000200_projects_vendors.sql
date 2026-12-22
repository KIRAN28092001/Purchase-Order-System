-- MCA Procurement: projects, project members, cost codes, vendors

create type public.project_status as enum ('planning', 'active', 'on_hold', 'completed', 'closed');

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  job_number text not null unique check (job_number ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,19}$'),
  name text not null check (length(trim(name)) between 2 and 160),
  client_name text check (client_name is null or length(client_name) <= 160),
  location text check (location is null or length(location) <= 200),
  status public.project_status not null default 'active',
  contract_value numeric(14,2) not null default 0 check (contract_value >= 0),
  project_manager_id uuid references public.profiles(id),
  start_date date,
  end_date date check (end_date is null or start_date is null or end_date >= start_date),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger projects_updated_at before update on public.projects
  for each row execute function public.set_updated_at();

create table public.project_members (
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  added_by uuid references public.profiles(id),
  added_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index project_members_user_idx on public.project_members(user_id);

-- Now that membership exists, redefine the permission check with project scope.
create or replace function public.has_permission(p_perm text, p_project uuid default null) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_active_user() and exists (
    select 1 from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    join public.role_permissions rp on rp.role_id = ur.role_id
    where ur.user_id = auth.uid() and rp.permission_key = p_perm
      and (p_project is null
           or r.company_wide
           or exists (select 1 from public.project_members pm where pm.project_id = p_project and pm.user_id = auth.uid())
           or exists (select 1 from public.projects p where p.id = p_project and p.project_manager_id = auth.uid())))
$$;

create or replace function public.can_view_project(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_active_user() and (
    public.is_company_wide()
    or exists (select 1 from public.project_members where project_id = p_project and user_id = auth.uid())
    or exists (select 1 from public.projects where id = p_project and project_manager_id = auth.uid()))
$$;

-- ---------------------------------------------------------------------------
-- Cost codes
-- ---------------------------------------------------------------------------
create table public.cost_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Za-z0-9.-]{1,20}$'),
  name text not null check (length(trim(name)) between 2 and 80),
  sort_order int not null default 0,
  is_active boolean not null default true
);
insert into public.cost_codes (code, name, sort_order) values
  ('01', 'On Grade Pools', 1), ('02', 'Podium Pools', 2), ('03', 'Water Features', 3), ('04', 'Hardscapes', 4),
  ('05', 'Shade Structures', 5), ('06', 'Fire Features', 6), ('07', 'Electrical', 7), ('08', 'Plumbing', 8),
  ('09', 'Equipment', 9), ('10', 'Miscellaneous', 10);

-- ---------------------------------------------------------------------------
-- Vendors
-- ---------------------------------------------------------------------------
create sequence public.vendor_code_seq start 1001;

create table public.vendors (
  id uuid primary key default gen_random_uuid(),
  vendor_code text not null unique default ('VND-' || nextval('public.vendor_code_seq')),
  name text not null check (length(trim(name)) between 2 and 160),
  category text check (category is null or length(category) <= 80),
  contact_name text check (contact_name is null or length(contact_name) <= 120),
  phone text check (phone is null or length(phone) <= 40),
  email text check (email is null or (length(email) <= 200 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  billing_address text check (billing_address is null or length(billing_address) <= 500),
  payment_terms text not null default 'Net 30' check (length(payment_terms) <= 40),
  is_active boolean not null default true,
  notes text check (notes is null or length(notes) <= 2000),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index vendors_name_unique on public.vendors (lower(trim(name)));
create trigger vendors_updated_at before update on public.vendors
  for each row execute function public.set_updated_at();

-- Tax details live apart from vendors so only vendor managers and accounting can read them.
create table public.vendor_tax_info (
  vendor_id uuid primary key references public.vendors(id) on delete cascade,
  tax_id text check (tax_id is null or length(tax_id) <= 20),
  w9_received_on date,
  insurance_expires_on date,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id)
);

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------
create or replace function public.save_project(p_id uuid, p_job_number text, p_name text, p_client_name text,
  p_location text, p_status public.project_status, p_contract_value numeric, p_project_manager uuid,
  p_start_date date default null, p_end_date date default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  perform public.require_permission('project.manage');
  if p_contract_value is null or p_contract_value < 0 or p_contract_value <> round(p_contract_value, 2) then
    raise exception 'Contract value must be zero or more, with at most 2 decimals';
  end if;
  if p_project_manager is not null and not exists (select 1 from public.profiles where id = p_project_manager and is_active) then
    raise exception 'Project manager must be an active user';
  end if;
  if p_id is null then
    insert into public.projects (job_number, name, client_name, location, status, contract_value,
                                 project_manager_id, start_date, end_date, created_by)
    values (upper(trim(p_job_number)), trim(p_name), nullif(trim(p_client_name), ''), nullif(trim(p_location), ''),
            coalesce(p_status, 'active'), p_contract_value, p_project_manager, p_start_date, p_end_date, auth.uid())
    returning id into v_id;
    perform public.log_audit('create', 'project', v_id, v_id, 'Created project ' || upper(trim(p_job_number)));
  else
    update public.projects set
      job_number = upper(trim(p_job_number)), name = trim(p_name), client_name = nullif(trim(p_client_name), ''),
      location = nullif(trim(p_location), ''), status = coalesce(p_status, status), contract_value = p_contract_value,
      project_manager_id = p_project_manager, start_date = p_start_date, end_date = p_end_date
    where id = p_id returning id into v_id;
    if v_id is null then raise exception 'Project not found'; end if;
    perform public.log_audit('update', 'project', v_id, v_id, 'Updated project ' || upper(trim(p_job_number)));
  end if;
  if p_project_manager is not null then
    insert into public.project_members (project_id, user_id, added_by) values (v_id, p_project_manager, auth.uid())
    on conflict do nothing;
  end if;
  return v_id;
end $$;

create or replace function public.set_project_members(p_project uuid, p_users uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pm uuid;
begin
  perform public.require_permission('project.manage');
  select project_manager_id into v_pm from public.projects where id = p_project;
  if not found then raise exception 'Project not found'; end if;
  delete from public.project_members
  where project_id = p_project and user_id <> all(coalesce(p_users, '{}')) and user_id is distinct from v_pm;
  insert into public.project_members (project_id, user_id, added_by)
  select p_project, u, auth.uid() from unnest(coalesce(p_users, '{}')) u
  join public.profiles p on p.id = u
  on conflict do nothing;
  perform public.log_audit('update', 'project', p_project, p_project, 'Changed project members',
    jsonb_build_object('members', p_users));
end $$;

create or replace function public.save_cost_code(p_id uuid, p_code text, p_name text, p_sort int, p_active boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public.require_permission('settings.manage');
  if p_id is null then
    insert into public.cost_codes (code, name, sort_order, is_active)
    values (trim(p_code), trim(p_name), coalesce(p_sort, 0), coalesce(p_active, true)) returning id into v_id;
  else
    update public.cost_codes set code = trim(p_code), name = trim(p_name), sort_order = coalesce(p_sort, sort_order),
      is_active = coalesce(p_active, is_active) where id = p_id returning id into v_id;
    if v_id is null then raise exception 'Cost code not found'; end if;
  end if;
  perform public.log_audit(case when p_id is null then 'create' else 'update' end, 'cost_code', v_id, null,
    'Saved cost code ' || trim(p_code));
  return v_id;
end $$;

create or replace function public.save_vendor(p_id uuid, p_name text, p_category text, p_contact_name text,
  p_phone text, p_email text, p_billing_address text, p_payment_terms text, p_is_active boolean default true,
  p_notes text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public.require_permission('vendor.manage');
  if p_id is null then
    insert into public.vendors (name, category, contact_name, phone, email, billing_address, payment_terms,
                                is_active, notes, created_by)
    values (trim(p_name), nullif(trim(p_category), ''), nullif(trim(p_contact_name), ''), nullif(trim(p_phone), ''),
            nullif(lower(trim(p_email)), ''), nullif(trim(p_billing_address), ''),
            coalesce(nullif(trim(p_payment_terms), ''), 'Net 30'), coalesce(p_is_active, true),
            nullif(trim(p_notes), ''), auth.uid())
    returning id into v_id;
  else
    update public.vendors set name = trim(p_name), category = nullif(trim(p_category), ''),
      contact_name = nullif(trim(p_contact_name), ''), phone = nullif(trim(p_phone), ''),
      email = nullif(lower(trim(p_email)), ''), billing_address = nullif(trim(p_billing_address), ''),
      payment_terms = coalesce(nullif(trim(p_payment_terms), ''), payment_terms),
      is_active = coalesce(p_is_active, is_active), notes = nullif(trim(p_notes), '')
    where id = p_id returning id into v_id;
    if v_id is null then raise exception 'Vendor not found'; end if;
  end if;
  perform public.log_audit(case when p_id is null then 'create' else 'update' end, 'vendor', v_id, null,
    'Saved vendor ' || trim(p_name));
  return v_id;
exception when unique_violation then
  raise exception 'A vendor with this name already exists';
end $$;

create or replace function public.save_vendor_tax_info(p_vendor uuid, p_tax_id text, p_w9_received_on date,
  p_insurance_expires_on date) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_permission('vendor.manage');
  insert into public.vendor_tax_info (vendor_id, tax_id, w9_received_on, insurance_expires_on, updated_by)
  values (p_vendor, nullif(trim(p_tax_id), ''), p_w9_received_on, p_insurance_expires_on, auth.uid())
  on conflict (vendor_id) do update set tax_id = excluded.tax_id, w9_received_on = excluded.w9_received_on,
    insurance_expires_on = excluded.insurance_expires_on, updated_at = now(), updated_by = auth.uid();
  perform public.log_audit('update', 'vendor', p_vendor, null, 'Updated vendor tax details');
end $$;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.cost_codes enable row level security;
alter table public.vendors enable row level security;
alter table public.vendor_tax_info enable row level security;

create policy projects_read on public.projects for select to authenticated using (public.can_view_project(id));
create policy project_members_read on public.project_members for select to authenticated
  using (public.can_view_project(project_id));
create policy cost_codes_read on public.cost_codes for select to authenticated using (public.is_active_user());
create policy vendors_read on public.vendors for select to authenticated using (public.is_active_user());
create policy vendor_tax_info_read on public.vendor_tax_info for select to authenticated
  using (public.has_permission('vendor.manage'));
