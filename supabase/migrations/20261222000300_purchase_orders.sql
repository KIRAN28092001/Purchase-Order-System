-- MCA Procurement: PO numbering, purchase orders, revisions, line items, approvals
--
-- Money rules (see docs/phase-1-architecture-assessment.md, section 4):
--   line gross    = round(quantity x unit_price, 2)
--   line discount = round(gross x discount_percent / 100, 2)
--   line net      = gross - discount
--   line tax      = round(net x tax_percent / 100, 2)
--   line total    = net + tax
--   grand total   = sum(gross) - sum(discount) + sum(tax) + freight + additional charges
-- Freight and additional charges are not taxed. round() on numeric rounds halves away
-- from zero, which for these non-negative amounts is half-up.
--
-- Commitment rules:
--   * A PO's money lives on its revisions. Revision 0 is the original.
--   * purchase_orders.approved_total is the grand total of the latest APPROVED revision.
--     Only that figure counts as a commitment, so revisions are never double-counted.
--   * Drafts and POs under review are not commitments. Voided POs are excluded.

-- ---------------------------------------------------------------------------
-- Numbering
-- ---------------------------------------------------------------------------
create type public.numbering_scope as enum ('global', 'year', 'job');

create table public.numbering_schemes (
  id uuid primary key default gen_random_uuid(),
  template text not null check (length(template) <= 80 and template like '%{SEQ}%'),
  scope public.numbering_scope not null,
  sequence_length int not null default 4 check (sequence_length between 1 and 8),
  is_active boolean not null default false,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check (scope <> 'job' or template like '%{JOB}%'),
  check (scope <> 'year' or template like '%{YEAR}%' or template like '%{YY}%')
);
create unique index numbering_schemes_one_active on public.numbering_schemes (is_active) where is_active;
insert into public.numbering_schemes (template, scope, sequence_length, is_active)
values ('MCA-{JOB}-{SEQ}', 'job', 4, true);

create table public.po_sequences (
  scope_key text primary key,
  last_value bigint not null check (last_value > 0)
);

create or replace function public.format_po_number(p_template text, p_job text, p_dept text, p_seq bigint,
  p_len int, p_date date) returns text
language sql immutable set search_path = public as $$
  select replace(replace(replace(replace(replace(replace(p_template,
    '{JOB}', coalesce(p_job, '')),
    '{YEAR}', to_char(p_date, 'YYYY')),
    '{YY}', to_char(p_date, 'YY')),
    '{MONTH}', to_char(p_date, 'MM')),
    '{DEPT}', coalesce(p_dept, '')),
    '{SEQ}', lpad(p_seq::text, greatest(p_len, length(p_seq::text)), '0'))
$$;

-- Atomic: the upsert locks the counter row, so concurrent callers queue and each
-- gets the next value. Numbers are never reused, even when a draft is voided.
create or replace function public.allocate_po_number(p_project uuid, p_department uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  s public.numbering_schemes;
  v_job text;
  v_dept text;
  v_key text;
  v_seq bigint;
  v_date date := (now() at time zone coalesce((select value #>> '{}' from public.app_settings where key = 'timezone'), 'UTC'))::date;
begin
  select * into s from public.numbering_schemes where is_active;
  if not found then raise exception 'No active PO numbering scheme'; end if;
  select job_number into v_job from public.projects where id = p_project;
  select upper(left(regexp_replace(name, '[^A-Za-z]', '', 'g'), 4)) into v_dept from public.departments where id = p_department;
  v_key := case s.scope when 'global' then 'global'
                        when 'year' then 'year:' || to_char(v_date, 'YYYY')
                        else 'job:' || v_job end;
  insert into public.po_sequences as q (scope_key, last_value) values (v_key, 1)
  on conflict (scope_key) do update set last_value = q.last_value + 1
  returning last_value into v_seq;
  return public.format_po_number(s.template, v_job, v_dept, v_seq, s.sequence_length, v_date);
end $$;

create or replace function public.set_numbering_scheme(p_template text, p_scope public.numbering_scope,
  p_sequence_length int) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public.require_permission('numbering.configure');
  if p_template !~ '^[A-Za-z0-9{}_./ -]+$' then
    raise exception 'The template may only contain letters, numbers, separators and tokens';
  end if;
  if exists (select 1 from regexp_matches(p_template, '\{([A-Z]+)\}', 'g') m
             where m[1] not in ('JOB', 'YEAR', 'YY', 'MONTH', 'DEPT', 'SEQ')) then
    raise exception 'Unknown token. Use {JOB}, {YEAR}, {YY}, {MONTH}, {DEPT} and {SEQ}';
  end if;
  update public.numbering_schemes set is_active = false where is_active;
  insert into public.numbering_schemes (template, scope, sequence_length, is_active, created_by)
  values (p_template, p_scope, p_sequence_length, true, auth.uid()) returning id into v_id;
  perform public.log_audit('update', 'numbering_scheme', v_id, null, 'Changed PO numbering to ' || p_template,
    jsonb_build_object('scope', p_scope, 'sequence_length', p_sequence_length));
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- Purchase orders
-- ---------------------------------------------------------------------------
create type public.po_status as enum ('draft', 'under_review', 'approved', 'issued', 'partially_received', 'received',
  'closed', 'rejected', 'revision_requested', 'on_hold', 'voided');
create type public.revision_status as enum ('draft', 'under_review', 'approved', 'rejected', 'revision_requested',
  'superseded', 'cancelled');

create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  po_number text not null unique,
  project_id uuid not null references public.projects(id),
  vendor_id uuid not null references public.vendors(id),
  department_id uuid references public.departments(id),
  requested_by uuid not null references public.profiles(id),
  project_manager_id uuid references public.profiles(id),
  status public.po_status not null default 'draft',
  approved_revision_no int,                                   -- latest approved revision
  original_total numeric(14,2),                               -- revision 0 total once approved
  approved_total numeric(14,2) not null default 0 check (approved_total >= 0),
  issued_at timestamptz,
  closed_at timestamptz,
  close_reason text,
  voided_at timestamptz,
  void_reason text,
  client_key uuid not null,                                   -- idempotency key from the client
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (created_by, client_key)
);
create index purchase_orders_project_idx on public.purchase_orders(project_id, created_at desc);
create index purchase_orders_vendor_idx on public.purchase_orders(vendor_id, created_at desc);
create index purchase_orders_status_idx on public.purchase_orders(status);
create trigger purchase_orders_updated_at before update on public.purchase_orders
  for each row execute function public.set_updated_at();

create table public.po_revisions (
  id uuid primary key default gen_random_uuid(),
  po_id uuid not null references public.purchase_orders(id),
  revision_no int not null check (revision_no >= 0),
  status public.revision_status not null default 'draft',
  version int not null default 1,                             -- bumps on every save, for edit conflicts
  description text not null check (length(trim(description)) between 2 and 300),
  po_date date not null,
  required_date date,
  payment_terms text check (payment_terms is null or length(payment_terms) <= 40),
  delivery_instructions text check (delivery_instructions is null or length(delivery_instructions) <= 1000),
  ship_to text check (ship_to is null or length(ship_to) <= 500),
  vendor_contact_name text check (vendor_contact_name is null or length(vendor_contact_name) <= 120),
  vendor_phone text check (vendor_phone is null or length(vendor_phone) <= 40),
  vendor_email text check (vendor_email is null or length(vendor_email) <= 200),
  request_date date,
  request_reason text check (request_reason is null or length(request_reason) <= 2000),
  change_reason text check (change_reason is null or length(change_reason) <= 2000),
  freight numeric(14,2) not null default 0 check (freight >= 0),
  freight_cost_code_id uuid references public.cost_codes(id),
  additional_charges numeric(14,2) not null default 0 check (additional_charges >= 0),
  additional_charges_note text check (additional_charges_note is null or length(additional_charges_note) <= 200),
  additional_cost_code_id uuid references public.cost_codes(id),
  subtotal numeric(14,2) not null default 0,
  discount_total numeric(14,2) not null default 0,
  tax_total numeric(14,2) not null default 0,
  grand_total numeric(14,2) not null default 0 check (grand_total >= 0),
  approval_round int not null default 0,
  submitted_by uuid references public.profiles(id),
  submitted_at timestamptz,
  approved_at timestamptz,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (po_id, revision_no)
);
-- At most one revision being worked on per PO.
create unique index po_revisions_one_open on public.po_revisions (po_id)
  where status in ('draft', 'under_review', 'revision_requested');
create trigger po_revisions_updated_at before update on public.po_revisions
  for each row execute function public.set_updated_at();

create table public.po_lines (
  id uuid primary key default gen_random_uuid(),
  revision_id uuid not null references public.po_revisions(id) on delete cascade,
  line_no int not null check (line_no between 1 and 500),
  item_code text check (item_code is null or length(item_code) <= 60),
  description text not null check (length(trim(description)) between 1 and 500),
  quantity numeric(14,4) not null check (quantity > 0),
  unit text not null check (length(unit) between 1 and 12),
  unit_price numeric(14,4) not null check (unit_price >= 0),
  discount_percent numeric(7,4) not null default 0 check (discount_percent between 0 and 100),
  tax_percent numeric(7,4) not null default 0 check (tax_percent between 0 and 100),
  cost_code_id uuid not null references public.cost_codes(id),
  gross_amount numeric(14,2) not null,
  discount_amount numeric(14,2) not null,
  net_amount numeric(14,2) not null,
  tax_amount numeric(14,2) not null,
  line_total numeric(14,2) not null,
  unique (revision_id, line_no),
  check (net_amount = gross_amount - discount_amount and line_total = net_amount + tax_amount)
);
create index po_lines_cost_code_idx on public.po_lines(cost_code_id);

-- ---------------------------------------------------------------------------
-- Approval rules and steps
-- ---------------------------------------------------------------------------
create type public.approver_kind as enum ('project_manager', 'role', 'user');
create type public.step_status as enum ('pending', 'approved', 'rejected', 'revision_requested', 'skipped', 'cancelled');

create table public.approval_rules (
  id uuid primary key default gen_random_uuid(),
  level int not null check (level between 1 and 10),
  min_amount numeric(14,2) not null check (min_amount >= 0),   -- applies when PO total >= min_amount
  approver_kind public.approver_kind not null,
  approver_role_id text references public.roles(id),
  approver_user_id uuid references public.profiles(id),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check ((approver_kind = 'role') = (approver_role_id is not null)),
  check ((approver_kind = 'user') = (approver_user_id is not null))
);
create unique index approval_rules_level_active on public.approval_rules (level) where is_active;
-- Bands from the brief: up to $2,500 PM only; to $10,000 adds Procurement Manager;
-- to $25,000 adds Vice President; above $25,000 adds President.
insert into public.approval_rules (level, min_amount, approver_kind, approver_role_id) values
  (1, 0, 'project_manager', null),
  (2, 2500.01, 'role', 'procurement_manager'),
  (3, 10000.01, 'role', 'vice_president'),
  (4, 25000.01, 'role', 'president');

create table public.po_approval_steps (
  id uuid primary key default gen_random_uuid(),
  revision_id uuid not null references public.po_revisions(id),
  round int not null,
  level int not null,
  approver_kind public.approver_kind not null,
  approver_role_id text references public.roles(id),
  approver_user_id uuid references public.profiles(id),
  status public.step_status not null default 'pending',
  note text,
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  comment text check (comment is null or length(comment) <= 2000),
  unique (revision_id, round, level)
);
create index po_approval_steps_pending_idx on public.po_approval_steps(status) where status = 'pending';

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
create or replace function public.parse_decimal(p_value jsonb, p_scale int, p_label text, p_default numeric default null)
returns numeric language plpgsql immutable set search_path = public as $$
declare
  v_text text;
  v numeric;
begin
  if p_value is null or p_value = 'null'::jsonb or p_value #>> '{}' = '' then
    if p_default is null then raise exception '% is required', p_label; end if;
    return p_default;
  end if;
  v_text := trim(p_value #>> '{}');
  if v_text !~ '^\d{1,10}(\.\d+)?$' then
    raise exception '% must be a number of zero or more', p_label;
  end if;
  v := v_text::numeric;
  if v <> round(v, p_scale) then
    raise exception '% allows at most % decimal places', p_label, p_scale;
  end if;
  return v;
end $$;

create or replace function public.can_edit_po(p_po uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.purchase_orders po
    where po.id = p_po and public.has_permission('po.edit', po.project_id)
      and (po.created_by = auth.uid() or po.requested_by = auth.uid()
           or po.project_manager_id = auth.uid() or public.is_company_wide()))
$$;

-- Replace the lines of a revision and recompute every total from scratch.
create or replace function public.write_po_lines(p_revision uuid, p_lines jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  l jsonb;
  i int := 0;
  q numeric; pr numeric; dp numeric; tp numeric;
  g numeric; d numeric; n numeric; t numeric;
  v_cc uuid;
  v_default_tax numeric := coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'default_tax_percent'), 0);
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'A PO needs at least one line item';
  end if;
  if jsonb_array_length(p_lines) > 500 then raise exception 'A PO can have at most 500 lines'; end if;
  delete from public.po_lines where revision_id = p_revision;
  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    q  := public.parse_decimal(l -> 'quantity', 4, format('Line %s quantity', i));
    pr := public.parse_decimal(l -> 'unit_price', 4, format('Line %s unit price', i));
    dp := public.parse_decimal(l -> 'discount_percent', 4, format('Line %s discount', i), 0);
    tp := public.parse_decimal(l -> 'tax_percent', 4, format('Line %s tax', i), v_default_tax);
    if q <= 0 then raise exception 'Line % quantity must be more than zero', i; end if;
    if dp > 100 or tp > 100 then raise exception 'Line % percentages must be 100 or less', i; end if;
    v_cc := nullif(l ->> 'cost_code_id', '')::uuid;
    if v_cc is null or not exists (select 1 from public.cost_codes where id = v_cc and is_active) then
      raise exception 'Line % needs an active cost code', i;
    end if;
    g := round(q * pr, 2);
    d := round(g * dp / 100, 2);
    n := g - d;
    t := round(n * tp / 100, 2);
    insert into public.po_lines (revision_id, line_no, item_code, description, quantity, unit, unit_price,
      discount_percent, tax_percent, cost_code_id, gross_amount, discount_amount, net_amount, tax_amount, line_total)
    values (p_revision, i, nullif(trim(l ->> 'item_code'), ''), trim(coalesce(l ->> 'description', '')), q,
      upper(coalesce(nullif(trim(l ->> 'unit'), ''), 'EA')), pr, dp, tp, v_cc, g, d, n, t, n + t);
  end loop;
  update public.po_revisions r set
    subtotal = s.g, discount_total = s.d, tax_total = s.t,
    grand_total = s.g - s.d + s.t + r.freight + r.additional_charges
  from (select coalesce(sum(gross_amount), 0) g, coalesce(sum(discount_amount), 0) d, coalesce(sum(tax_amount), 0) t
        from public.po_lines where revision_id = p_revision) s
  where r.id = p_revision;
end $$;

-- Apply header fields from JSON to a revision (anything not given keeps its value).
create or replace function public.write_po_header(p_revision uuid, h jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_fr numeric; v_ad numeric;
begin
  h := coalesce(h, '{}'::jsonb);
  -- Fields not present keep their saved value, freight and charges included.
  if h ? 'freight' then v_fr := public.parse_decimal(h -> 'freight', 2, 'Freight', 0); end if;
  if h ? 'additional_charges' then v_ad := public.parse_decimal(h -> 'additional_charges', 2, 'Additional charges', 0); end if;
  update public.po_revisions set
    description = coalesce(nullif(trim(h ->> 'description'), ''), description),
    po_date = coalesce(nullif(h ->> 'po_date', '')::date, po_date),
    required_date = case when h ? 'required_date' then nullif(h ->> 'required_date', '')::date else required_date end,
    payment_terms = case when h ? 'payment_terms' then nullif(trim(h ->> 'payment_terms'), '') else payment_terms end,
    delivery_instructions = case when h ? 'delivery_instructions' then nullif(trim(h ->> 'delivery_instructions'), '') else delivery_instructions end,
    ship_to = case when h ? 'ship_to' then nullif(trim(h ->> 'ship_to'), '') else ship_to end,
    vendor_contact_name = case when h ? 'vendor_contact_name' then nullif(trim(h ->> 'vendor_contact_name'), '') else vendor_contact_name end,
    vendor_phone = case when h ? 'vendor_phone' then nullif(trim(h ->> 'vendor_phone'), '') else vendor_phone end,
    vendor_email = case when h ? 'vendor_email' then nullif(lower(trim(h ->> 'vendor_email')), '') else vendor_email end,
    request_date = case when h ? 'request_date' then nullif(h ->> 'request_date', '')::date else request_date end,
    request_reason = case when h ? 'request_reason' then nullif(trim(h ->> 'request_reason'), '') else request_reason end,
    change_reason = case when h ? 'change_reason' then nullif(trim(h ->> 'change_reason'), '') else change_reason end,
    freight = coalesce(v_fr, freight),
    freight_cost_code_id = case when h ? 'freight_cost_code_id' then nullif(h ->> 'freight_cost_code_id', '')::uuid else freight_cost_code_id end,
    additional_charges = coalesce(v_ad, additional_charges),
    additional_charges_note = case when h ? 'additional_charges_note' then nullif(trim(h ->> 'additional_charges_note'), '') else additional_charges_note end,
    additional_cost_code_id = case when h ? 'additional_cost_code_id' then nullif(h ->> 'additional_cost_code_id', '')::uuid else additional_cost_code_id end
  where id = p_revision;
end $$;

-- Who may decide a given approval step?
create or replace function public.can_decide_step(p_step uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.po_approval_steps s
    join public.po_revisions r on r.id = s.revision_id
    join public.purchase_orders po on po.id = r.po_id
    join public.profiles u on u.id = p_user and u.is_active
    where s.id = p_step and s.status = 'pending'
      -- requester and submitter can never approve their own PO
      and p_user <> po.requested_by and p_user is distinct from r.submitted_by
      -- one person approves at most one level per submission
      and not exists (select 1 from public.po_approval_steps o where o.revision_id = s.revision_id
                      and o.round = s.round and o.decided_by = p_user and o.status = 'approved')
      -- must hold po.approve with access to the project
      and exists (select 1 from public.user_roles ur join public.roles ro on ro.id = ur.role_id
                  join public.role_permissions rp on rp.role_id = ur.role_id and rp.permission_key = 'po.approve'
                  where ur.user_id = p_user
                    and (ro.company_wide
                         or exists (select 1 from public.project_members pm where pm.project_id = po.project_id and pm.user_id = p_user)
                         or po.project_manager_id = p_user))
      and (
        exists (select 1 from public.user_roles where user_id = p_user and role_id = 'administrator')
        or (s.approver_kind = 'project_manager' and s.approver_user_id = p_user)
        or (s.approver_kind = 'user' and s.approver_user_id = p_user)
        or (s.approver_kind = 'role' and exists (select 1 from public.user_roles where user_id = p_user and role_id = s.approver_role_id))
      ))
$$;

-- Notify everyone who can decide the lowest pending step of a revision.
create or replace function public.notify_next_approvers(p_revision uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  s public.po_approval_steps;
  po public.purchase_orders;
  r public.po_revisions;
  u record;
begin
  select * into s from public.po_approval_steps where revision_id = p_revision and status = 'pending'
  order by round desc, level limit 1;
  if not found then return; end if;
  select * into r from public.po_revisions where id = p_revision;
  select * into po from public.purchase_orders where id = r.po_id;
  for u in select id from public.profiles where is_active loop
    if public.can_decide_step(s.id, u.id) then
      perform public.notify(u.id, 'po_approval_assigned', 'Approval needed: ' || po.po_number,
        format('%s for $%s', r.description, to_char(r.grand_total, 'FM999,999,999,990.00')),
        '/purchase-orders/' || po.id, 'purchase_order', po.id,
        format('approve:%s:%s:%s', s.revision_id, s.round, s.level), true);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- PO API
-- ---------------------------------------------------------------------------
create or replace function public.create_po(p_client_key uuid, p_project uuid, p_vendor uuid, p_department uuid,
  p_header jsonb, p_lines jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_existing public.purchase_orders;
  v_project public.projects;
  v_po uuid;
  v_rev uuid;
  v_no text;
  v_req uuid;
  v_vendor public.vendors;
begin
  perform public.require_permission('po.create', p_project);
  if p_client_key is null then raise exception 'client_key is required'; end if;
  -- Same key from the same user: return the PO already created (double-click, retry).
  select * into v_existing from public.purchase_orders where created_by = auth.uid() and client_key = p_client_key;
  if found then return jsonb_build_object('id', v_existing.id, 'po_number', v_existing.po_number, 'created', false); end if;

  select * into v_project from public.projects where id = p_project;
  if not found then raise exception 'Project not found'; end if;
  if v_project.status not in ('planning', 'active') then raise exception 'POs can only be created on planning or active projects'; end if;
  select * into v_vendor from public.vendors where id = p_vendor;
  if not found or not v_vendor.is_active then raise exception 'Choose an active vendor'; end if;
  if trim(coalesce(p_header ->> 'description', '')) = '' then raise exception 'Description is required'; end if;

  v_req := coalesce(nullif(p_header ->> 'requested_by', '')::uuid, auth.uid());
  if not exists (select 1 from public.profiles where id = v_req and is_active) then
    raise exception 'Requested by must be an active user';
  end if;

  v_no := public.allocate_po_number(p_project, p_department);
  insert into public.purchase_orders (po_number, project_id, vendor_id, department_id, requested_by,
    project_manager_id, client_key, created_by)
  values (v_no, p_project, p_vendor, p_department, v_req, v_project.project_manager_id, p_client_key, auth.uid())
  returning id into v_po;

  insert into public.po_revisions (po_id, revision_no, description, po_date, payment_terms, vendor_contact_name,
    vendor_phone, vendor_email, ship_to, created_by)
  values (v_po, 0, trim(p_header ->> 'description'), coalesce(nullif(p_header ->> 'po_date', '')::date, current_date),
    v_vendor.payment_terms, v_vendor.contact_name, v_vendor.phone, v_vendor.email,
    concat_ws(E'\n', v_project.name, v_project.location), auth.uid())
  returning id into v_rev;

  perform public.write_po_header(v_rev, p_header);
  perform public.write_po_lines(v_rev, p_lines);
  perform public.log_audit('create', 'purchase_order', v_po, p_project, 'Created draft ' || v_no);
  return jsonb_build_object('id', v_po, 'po_number', v_no, 'created', true);
end $$;

-- Save the open revision (draft or revision requested). p_version must match the
-- version the user loaded, so two people can't overwrite each other.
create or replace function public.save_po_draft(p_po uuid, p_version int, p_vendor uuid, p_department uuid,
  p_header jsonb, p_lines jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  r public.po_revisions;
  v_req uuid;
begin
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'PO not found'; end if;
  if not public.can_edit_po(p_po) then raise exception 'You do not have permission to edit this PO' using errcode = '42501'; end if;
  select * into r from public.po_revisions where po_id = p_po and status in ('draft', 'revision_requested') for update;
  if not found then raise exception 'This PO has no editable draft. It may be under review or already approved.'; end if;
  if r.version <> p_version then
    raise exception 'Someone else saved this PO after you opened it. Reload it and make your changes again.' using errcode = '40001';
  end if;

  if r.revision_no = 0 then
    if p_vendor is not null and p_vendor <> po.vendor_id then
      if not exists (select 1 from public.vendors where id = p_vendor and is_active) then raise exception 'Choose an active vendor'; end if;
      update public.purchase_orders set vendor_id = p_vendor where id = p_po;
    end if;
    v_req := nullif(p_header ->> 'requested_by', '')::uuid;
    if v_req is not null and v_req <> po.requested_by then
      if not exists (select 1 from public.profiles where id = v_req and is_active) then raise exception 'Requested by must be an active user'; end if;
      update public.purchase_orders set requested_by = v_req where id = p_po;
    end if;
    update public.purchase_orders set department_id = coalesce(p_department, department_id) where id = p_po;
  elsif p_vendor is not null and p_vendor <> po.vendor_id then
    raise exception 'The vendor cannot change on a revision. Void the PO and create a new one.';
  end if;

  perform public.write_po_header(r.id, p_header);
  perform public.write_po_lines(r.id, p_lines);
  update public.po_revisions set version = version + 1 where id = r.id;
  perform public.log_audit('update', 'purchase_order', p_po, po.project_id,
    format('Saved %s revision %s', po.po_number, r.revision_no));
  return r.version + 1;
end $$;

create or replace function public.submit_po(p_po uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  r public.po_revisions;
  rule record;
  v_round int;
  v_levels int;
  v_pm_skip boolean;
begin
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'PO not found'; end if;
  perform public.require_permission('po.submit', po.project_id);
  if not public.can_edit_po(p_po) then raise exception 'You do not have permission to submit this PO' using errcode = '42501'; end if;
  select * into r from public.po_revisions where po_id = p_po and status in ('draft', 'revision_requested') for update;
  if not found then raise exception 'Nothing to submit. The PO is already under review or approved.'; end if;
  if not exists (select 1 from public.po_lines where revision_id = r.id) then raise exception 'A PO needs at least one line item'; end if;
  if r.revision_no > 0 and coalesce(trim(r.change_reason), '') = '' then
    raise exception 'A revision needs a reason for the change';
  end if;
  if r.freight > 0 and r.freight_cost_code_id is null then raise exception 'Choose a cost code for freight'; end if;
  if r.additional_charges > 0 and r.additional_cost_code_id is null then raise exception 'Choose a cost code for additional charges'; end if;

  v_round := r.approval_round + 1;
  select count(*) into v_levels from public.approval_rules where is_active and min_amount <= r.grand_total;
  -- The project manager can't approve a PO they requested. If level 1 is theirs, skip it when
  -- higher levels exist, otherwise hand it to the Procurement Manager role.
  v_pm_skip := po.project_manager_id is null or po.project_manager_id = po.requested_by or po.project_manager_id = auth.uid();

  for rule in select * from public.approval_rules where is_active and min_amount <= r.grand_total order by level loop
    if rule.approver_kind = 'project_manager' and v_pm_skip then
      if v_levels > 1 then
        insert into public.po_approval_steps (revision_id, round, level, approver_kind, status, note)
        values (r.id, v_round, rule.level, 'project_manager', 'skipped',
                'Skipped: the project manager requested or submitted this PO, or the project has no PM');
      else
        insert into public.po_approval_steps (revision_id, round, level, approver_kind, approver_role_id, note)
        values (r.id, v_round, rule.level, 'role', 'procurement_manager',
                'Routed to Procurement Manager: the project manager requested or submitted this PO, or the project has no PM');
      end if;
    else
      insert into public.po_approval_steps (revision_id, round, level, approver_kind, approver_role_id, approver_user_id)
      values (r.id, v_round, rule.level, rule.approver_kind, rule.approver_role_id,
              case when rule.approver_kind = 'project_manager' then po.project_manager_id else rule.approver_user_id end);
    end if;
  end loop;
  if not exists (select 1 from public.po_approval_steps where revision_id = r.id and round = v_round and status = 'pending') then
    raise exception 'No approval rule applies. An administrator must set up approval rules.';
  end if;

  update public.po_revisions set status = 'under_review', approval_round = v_round, submitted_by = auth.uid(),
    submitted_at = now(), version = version + 1 where id = r.id;
  if r.revision_no = 0 then
    update public.purchase_orders set status = 'under_review' where id = p_po;
  end if;
  perform public.log_audit('submit', 'purchase_order', p_po, po.project_id,
    format('Submitted %s revision %s for approval', po.po_number, r.revision_no),
    jsonb_build_object('grand_total', r.grand_total, 'round', v_round));
  perform public.notify_next_approvers(r.id);
end $$;

create or replace function public.decide_po(p_po uuid, p_decision text, p_comment text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  r public.po_revisions;
  s public.po_approval_steps;
  v_label text;
begin
  if p_decision not in ('approve', 'reject', 'request_revision') then raise exception 'Unknown decision'; end if;
  if p_decision <> 'approve' and coalesce(trim(p_comment), '') = '' then
    raise exception 'Give a reason when rejecting or asking for a revision';
  end if;
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'PO not found'; end if;
  perform public.require_permission('po.approve', po.project_id);
  select * into r from public.po_revisions where po_id = p_po and status = 'under_review' for update;
  if not found then raise exception 'This PO is not waiting for approval'; end if;
  select * into s from public.po_approval_steps where revision_id = r.id and round = r.approval_round and status = 'pending'
  order by level limit 1 for update;
  if not found then raise exception 'No approval step is pending'; end if;
  if not public.can_decide_step(s.id, auth.uid()) then
    raise exception 'You are not an approver for the current step, or you requested, submitted or already approved this PO'
      using errcode = '42501';
  end if;

  update public.po_approval_steps set status = case p_decision when 'approve' then 'approved'
      when 'reject' then 'rejected' else 'revision_requested' end::public.step_status,
    decided_by = auth.uid(), decided_at = now(), comment = nullif(trim(p_comment), '')
  where id = s.id;

  if p_decision = 'approve' then
    if exists (select 1 from public.po_approval_steps where revision_id = r.id and round = r.approval_round and status = 'pending') then
      perform public.log_audit('approve_step', 'purchase_order', p_po, po.project_id,
        format('Level %s approved %s', s.level, po.po_number));
      perform public.notify_next_approvers(r.id);
      return;
    end if;
    -- Fully approved: this revision becomes the commitment.
    update public.po_revisions set status = 'superseded' where po_id = p_po and status = 'approved';
    update public.po_revisions set status = 'approved', approved_at = now(), version = version + 1 where id = r.id;
    update public.purchase_orders set
      approved_total = r.grand_total,
      approved_revision_no = r.revision_no,
      original_total = case when r.revision_no = 0 then r.grand_total else original_total end,
      status = case when r.revision_no = 0 then 'approved'::public.po_status else status end
    where id = p_po;
    v_label := 'approved';
  else
    update public.po_approval_steps set status = 'cancelled'
    where revision_id = r.id and round = r.approval_round and status = 'pending';
    if p_decision = 'reject' then
      update public.po_revisions set status = 'rejected',
        version = version + 1 where id = r.id;
      if r.revision_no = 0 then update public.purchase_orders set status = 'rejected' where id = p_po; end if;
      v_label := 'rejected';
    else
      update public.po_revisions set status = 'revision_requested', version = version + 1 where id = r.id;
      if r.revision_no = 0 then update public.purchase_orders set status = 'revision_requested' where id = p_po; end if;
      v_label := 'sent back for changes';
    end if;
  end if;

  perform public.log_audit(p_decision, 'purchase_order', p_po, po.project_id,
    format('%s revision %s %s', po.po_number, r.revision_no, v_label),
    jsonb_build_object('level', s.level, 'comment', p_comment, 'grand_total', r.grand_total));
  perform public.notify(po.requested_by, 'po_' || replace(p_decision, 'request_', '') ,
    format('%s %s', po.po_number, v_label), nullif(trim(p_comment), ''), '/purchase-orders/' || po.id,
    'purchase_order', po.id, format('decided:%s:%s', r.id, r.approval_round), true);
end $$;

-- Start a revision (change order) on an approved PO. The approved revision stays the
-- commitment until the new one is approved.
create or replace function public.start_po_revision(p_po uuid, p_change_reason text) returns int
language plpgsql security definer set search_path = public as $$
declare
  po public.purchase_orders;
  cur public.po_revisions;
  v_new uuid;
  v_no int;
begin
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'PO not found'; end if;
  perform public.require_permission('po.revise', po.project_id);
  if po.status not in ('approved', 'issued', 'partially_received', 'received') then
    raise exception 'Only approved or issued POs can be revised';
  end if;
  if coalesce(trim(p_change_reason), '') = '' then raise exception 'Give a reason for the revision'; end if;
  if exists (select 1 from public.po_revisions where po_id = p_po and status in ('draft', 'under_review', 'revision_requested')) then
    raise exception 'This PO already has a revision in progress';
  end if;
  select * into cur from public.po_revisions where po_id = p_po and status = 'approved';
  select max(revision_no) + 1 into v_no from public.po_revisions where po_id = p_po;
  insert into public.po_revisions (po_id, revision_no, description, po_date, required_date, payment_terms,
    delivery_instructions, ship_to, vendor_contact_name, vendor_phone, vendor_email, request_date, request_reason,
    change_reason, freight, freight_cost_code_id, additional_charges, additional_charges_note, additional_cost_code_id,
    subtotal, discount_total, tax_total, grand_total, created_by)
  select po_id, v_no, description, current_date, required_date, payment_terms, delivery_instructions, ship_to,
    vendor_contact_name, vendor_phone, vendor_email, request_date, request_reason, trim(p_change_reason), freight,
    freight_cost_code_id, additional_charges, additional_charges_note, additional_cost_code_id,
    subtotal, discount_total, tax_total, grand_total, auth.uid()
  from public.po_revisions where id = cur.id
  returning id into v_new;
  insert into public.po_lines (revision_id, line_no, item_code, description, quantity, unit, unit_price,
    discount_percent, tax_percent, cost_code_id, gross_amount, discount_amount, net_amount, tax_amount, line_total)
  select v_new, line_no, item_code, description, quantity, unit, unit_price, discount_percent, tax_percent,
    cost_code_id, gross_amount, discount_amount, net_amount, tax_amount, line_total
  from public.po_lines where revision_id = cur.id;
  perform public.log_audit('revise', 'purchase_order', p_po, po.project_id,
    format('Started revision %s of %s', v_no, po.po_number), jsonb_build_object('reason', trim(p_change_reason)));
  return v_no;
end $$;

create or replace function public.issue_po(p_po uuid) returns void
language plpgsql security definer set search_path = public as $$
declare po public.purchase_orders;
begin
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'PO not found'; end if;
  perform public.require_permission('po.issue', po.project_id);
  if po.status <> 'approved' then raise exception 'Only approved POs can be issued'; end if;
  update public.purchase_orders set status = 'issued', issued_at = now() where id = p_po;
  perform public.log_audit('issue', 'purchase_order', p_po, po.project_id, 'Issued ' || po.po_number);
  perform public.notify(po.requested_by, 'po_issued', po.po_number || ' issued to vendor', null,
    '/purchase-orders/' || po.id, 'purchase_order', po.id, 'issued:' || po.id, false);
end $$;

create or replace function public.void_po(p_po uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare po public.purchase_orders;
begin
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'PO not found'; end if;
  perform public.require_permission('po.void', po.project_id);
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for voiding'; end if;
  if po.status in ('voided', 'closed', 'partially_received', 'received') then
    raise exception 'A % PO cannot be voided', replace(po.status::text, '_', ' ');
  end if;
  update public.po_revisions set status = 'cancelled' where po_id = p_po and status in ('draft', 'under_review', 'revision_requested');
  update public.po_approval_steps s set status = 'cancelled' from public.po_revisions r
  where r.id = s.revision_id and r.po_id = p_po and s.status = 'pending';
  update public.purchase_orders set status = 'voided', voided_at = now(), void_reason = trim(p_reason) where id = p_po;
  perform public.log_audit('void', 'purchase_order', p_po, po.project_id, 'Voided ' || po.po_number,
    jsonb_build_object('reason', trim(p_reason), 'approved_total', po.approved_total, 'previous_status', po.status));
end $$;

create or replace function public.close_po(p_po uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare po public.purchase_orders;
begin
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'PO not found'; end if;
  perform public.require_permission('po.close', po.project_id);
  if po.status not in ('approved', 'issued', 'partially_received', 'received') then
    raise exception 'Only approved, issued or received POs can be closed';
  end if;
  if exists (select 1 from public.po_revisions where po_id = p_po and status in ('draft', 'under_review', 'revision_requested')) then
    raise exception 'Finish or cancel the open revision before closing';
  end if;
  update public.purchase_orders set status = 'closed', closed_at = now(), close_reason = nullif(trim(p_reason), '')
  where id = p_po;
  perform public.log_audit('close', 'purchase_order', p_po, po.project_id, 'Closed ' || po.po_number,
    jsonb_build_object('reason', p_reason));
end $$;

create or replace function public.save_approval_rule(p_level int, p_min_amount numeric, p_kind public.approver_kind,
  p_role text default null, p_user uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public.require_permission('settings.manage');
  if p_min_amount is null or p_min_amount < 0 or p_min_amount <> round(p_min_amount, 2) then
    raise exception 'Minimum amount must be zero or more, with at most 2 decimals';
  end if;
  update public.approval_rules set is_active = false where level = p_level and is_active;
  insert into public.approval_rules (level, min_amount, approver_kind, approver_role_id, approver_user_id, created_by)
  values (p_level, p_min_amount, p_kind, case when p_kind = 'role' then p_role end,
          case when p_kind = 'user' then p_user end, auth.uid())
  returning id into v_id;
  perform public.log_audit('update', 'approval_rule', v_id, null, format('Set approval level %s', p_level),
    jsonb_build_object('min_amount', p_min_amount, 'kind', p_kind, 'role', p_role, 'user', p_user));
  return v_id;
end $$;

create or replace function public.remove_approval_rule(p_level int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_permission('settings.manage');
  update public.approval_rules set is_active = false where level = p_level and is_active;
  perform public.log_audit('update', 'approval_rule', null, null, format('Removed approval level %s', p_level));
end $$;

-- ---------------------------------------------------------------------------
-- Read model: commitments per PO (never double-counts revisions)
-- ---------------------------------------------------------------------------
create view public.po_summary with (security_invoker = true) as
select po.id, po.po_number, po.project_id, p.job_number, po.vendor_id, v.name as vendor_name,
       po.status, po.requested_by, po.project_manager_id, po.created_at,
       coalesce(po.original_total, r0.grand_total) as original_amount,
       case when po.approved_revision_no is not null then po.approved_total else open_r.grand_total end as current_amount,
       po.approved_revision_no,
       case when po.status in ('approved', 'issued', 'partially_received', 'received', 'closed')
            then po.approved_total else 0 end as committed_amount,
       case when open_r.status = 'under_review' then open_r.grand_total else 0 end as pending_amount,
       open_r.revision_no as open_revision_no, open_r.status as open_revision_status,
       coalesce(open_r.description, appr.description) as description
from public.purchase_orders po
join public.projects p on p.id = po.project_id
join public.vendors v on v.id = po.vendor_id
left join public.po_revisions r0 on r0.po_id = po.id and r0.revision_no = 0
left join public.po_revisions appr on appr.po_id = po.id and appr.status = 'approved'
left join public.po_revisions open_r on open_r.po_id = po.id and open_r.status in ('draft', 'under_review', 'revision_requested');

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.numbering_schemes enable row level security;
alter table public.po_sequences enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.po_revisions enable row level security;
alter table public.po_lines enable row level security;
alter table public.approval_rules enable row level security;
alter table public.po_approval_steps enable row level security;

create policy numbering_schemes_read on public.numbering_schemes for select to authenticated using (public.is_active_user());
create policy approval_rules_read on public.approval_rules for select to authenticated using (public.is_active_user());
create policy purchase_orders_read on public.purchase_orders for select to authenticated
  using (public.can_view_project(project_id));
create policy po_revisions_read on public.po_revisions for select to authenticated
  using (exists (select 1 from public.purchase_orders po where po.id = po_id and public.can_view_project(po.project_id)));
create policy po_lines_read on public.po_lines for select to authenticated
  using (exists (select 1 from public.po_revisions r join public.purchase_orders po on po.id = r.po_id
                 where r.id = revision_id and public.can_view_project(po.project_id)));
create policy po_approval_steps_read on public.po_approval_steps for select to authenticated
  using (exists (select 1 from public.po_revisions r join public.purchase_orders po on po.id = r.po_id
                 where r.id = revision_id and public.can_view_project(po.project_id)));
-- po_sequences: no policy, so no direct reads. Only allocate_po_number touches it.
