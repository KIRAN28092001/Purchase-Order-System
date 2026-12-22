-- MCA Procurement: notifications.
-- Each person chooses which kinds of notification they get. Approvals can't be turned off.
-- A daily job sends reminders: approvals left waiting, invoices coming due, vendor insurance
-- and licenses running out, and deliveries past their required date. It also clears read
-- notifications after a year. Email copies still queue as before (email_status 'pending');
-- sending them needs a mail provider, which isn't set up yet.

insert into public.app_settings (key, value, description) values
  ('approval_reminder_days', '2'::jsonb, 'Remind approvers when a PO has waited this many days at their level, and again every this many days'),
  ('payables_due_soon_days', '7'::jsonb, 'Tell accounting about approved invoices due within this many days'),
  ('vendor_expiry_warn_days', '30'::jsonb, 'Warn this many days before a vendor''s insurance or license expires'),
  ('notification_retention_days', '365'::jsonb, 'Delete read notifications older than this')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Categories and preferences
-- ---------------------------------------------------------------------------
create or replace function public.notification_category(p_type text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_type in ('po_approval_assigned', 'budget_adjustment', 'approval_reminder') then 'approvals'
    when p_type in ('po_approve', 'po_reject', 'po_revision', 'po_issued', 'po_receipt', 'po_return', 'delivery_overdue') then 'my_pos'
    when p_type in ('budget_alert', 'budget_locked', 'budget_adjustment_decided') then 'budgets'
    when p_type in ('invoice_hold', 'invoice_decided', 'payables_due') then 'invoices'
    when p_type = 'reconciliation' then 'reconciliation'
    when p_type = 'vendor_expiry' then 'vendors'
    else 'other' end
$$;

create table public.notification_prefs (
  user_id uuid not null references public.profiles(id) on delete cascade,
  category text not null check (category in ('my_pos', 'budgets', 'invoices', 'reconciliation', 'vendors', 'other')),
  in_app boolean not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, category)
);
alter table public.notification_prefs enable row level security;
create policy notification_prefs_read on public.notification_prefs for select to authenticated using (user_id = auth.uid());

create or replace function public.set_notification_pref(p_category text, p_in_app boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_active_user() then raise exception 'Not signed in' using errcode = '28000'; end if;
  if p_category = 'approvals' then raise exception 'Approval notifications can''t be turned off'; end if;
  if p_category not in ('my_pos', 'budgets', 'invoices', 'reconciliation', 'vendors', 'other') then raise exception 'Unknown notification type'; end if;
  if p_in_app is null then raise exception 'Choose on or off'; end if;
  insert into public.notification_prefs (user_id, category, in_app) values (auth.uid(), p_category, p_in_app)
  on conflict (user_id, category) do update set in_app = excluded.in_app, updated_at = now();
end $$;

-- Same signature as before. A category the person turned off is skipped, email copy included.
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
  if exists (select 1 from public.notification_prefs np
             where np.user_id = p_user and np.category = public.notification_category(p_type) and not np.in_app) then
    return;
  end if;
  insert into public.notifications (user_id, type, title, body, link, entity_type, entity_id, dedupe_key,
                                    send_email, email_status)
  values (p_user, p_type, left(p_title, 300), left(p_body, 2000), p_link, p_entity_type, p_entity_id, p_dedupe_key,
          v_email, case when v_email then 'pending' else 'skipped' end)
  on conflict (user_id, dedupe_key) do nothing;
end $$;

create or replace function public.mark_all_notifications_read() returns int
language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  update public.notifications set is_read = true, read_at = now() where user_id = auth.uid() and not is_read;
  get diagnostics v = row_count;
  return v;
end $$;

-- ---------------------------------------------------------------------------
-- Daily reminders. Each one has a dedupe key, so running the job twice in a day sends nothing new.
-- ---------------------------------------------------------------------------
create or replace function public.setting_int(p_key text, p_default int) returns int
language sql stable set search_path = public as $$
  select coalesce((select (value #>> '{}')::int from public.app_settings where key = p_key), p_default)
$$;

create or replace function public.run_notification_reminders() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.company_today();
  v_tz text := coalesce((select value #>> '{}' from public.app_settings where key = 'timezone'), 'UTC');
  v_appr int := greatest(public.setting_int('approval_reminder_days', 2), 1);
  v_due int := greatest(public.setting_int('payables_due_soon_days', 7), 0);
  v_warn int := greatest(public.setting_int('vendor_expiry_warn_days', 30), 0);
  v_keep int := greatest(public.setting_int('notification_retention_days', 365), 30);
  v_week text := to_char(v_today, 'IYYY-IW');
  v_before int := (select count(*) from public.notifications);
  v_purged int;
  s record; u record; x record;
begin
  -- 1. Approvals waiting. The wait starts when the revision was submitted or the level before decided.
  for s in
    with cur as (
      select distinct on (st.revision_id) st.id, st.revision_id, st.round, st.level, r.po_id, r.submitted_at, r.grand_total, r.description
      from public.po_approval_steps st
      join public.po_revisions r on r.id = st.revision_id and r.status = 'under_review' and st.round = r.approval_round
      where st.status = 'pending'
      order by st.revision_id, st.level
    )
    select cur.*, po.po_number,
           greatest(cur.submitted_at, (select max(p.decided_at) from public.po_approval_steps p
             where p.revision_id = cur.revision_id and p.round = cur.round and p.level < cur.level)) waiting_since
    from cur join public.purchase_orders po on po.id = cur.po_id
  loop
    continue when s.waiting_since is null or v_today - (s.waiting_since at time zone v_tz)::date < v_appr;
    for u in select id from public.profiles where is_active loop
      if public.can_decide_step(s.id, u.id) then
        perform public.notify(u.id, 'approval_reminder', format('%s is still waiting for your approval', s.po_number),
          format('Waiting %s days. %s for $%s', v_today - (s.waiting_since at time zone v_tz)::date, s.description,
                 to_char(s.grand_total, 'FM999,999,999,990.00')),
          '/purchase-orders/' || s.po_id, 'purchase_order', s.po_id,
          format('remind:%s:%s', s.id, (v_today - (s.waiting_since at time zone v_tz)::date) / v_appr), true);
      end if;
    end loop;
  end loop;

  -- 2. Invoices approved and coming due or past due: one summary per person who can pay them.
  --    Sent when the list changes, and again each Monday while anything is still on it.
  for u in
    with due as (
      select i.id, i.project_id, b.open_payable, i.due_date < v_today past
      from public.vendor_invoices i join public.invoice_balances b on b.invoice_id = i.id
      where i.kind = 'invoice' and i.status = 'approved' and b.open_payable > 0 and i.due_date <= v_today + v_due
    )
    select h.uid, count(*) n, count(*) filter (where due.past) n_past, sum(due.open_payable) amt,
           sum(due.open_payable) filter (where due.past) amt_past,
           md5(string_agg(due.id::text || due.past::text, ',' order by due.id)) sig
    from due cross join lateral public.permission_holders('payment.record', due.project_id) h(uid)
    group by h.uid
  loop
    perform public.notify(u.uid, 'payables_due',
      case when u.n_past > 0 then format('%s %s past due', u.n_past, case when u.n_past = 1 then 'invoice is' else 'invoices are' end)
           else format('%s %s due in the next %s days', u.n, case when u.n = 1 then 'invoice is' else 'invoices are' end, v_due) end,
      format('$%s open in all%s', to_char(u.amt, 'FM999,999,999,990.00'),
        case when u.n_past > 0 then format(', $%s of it past due', to_char(u.amt_past, 'FM999,999,999,990.00')) else '' end),
      '/payments', null, null, format('payables:%s:%s', v_week, u.sig), true);
  end loop;

  -- 3. Vendor insurance and licenses: a warning before they expire and a notice once they have.
  for x in
    select v.id, v.name, 'insurance' what, t.insurance_expires_on exp
    from public.vendors v join public.vendor_tax_info t on t.vendor_id = v.id
    where v.is_active and t.insurance_expires_on <= v_today + v_warn
    union
    select v.id, v.name, d.category::text, d.expires_on
    from public.vendors v join public.documents d on d.entity_type = 'vendor' and d.entity_id = v.id
    where v.is_active and d.status = 'active' and d.category in ('insurance', 'license') and d.expires_on <= v_today + v_warn
      -- A newer document of the same kind that expires later replaces this one.
      and not exists (select 1 from public.documents n where n.entity_type = 'vendor' and n.entity_id = v.id and n.status = 'active'
                      and n.category = d.category and n.expires_on > d.expires_on)
  loop
    continue when x.what = 'insurance' and exists (
      select 1 from public.vendor_tax_info t where t.vendor_id = x.id and t.insurance_expires_on > x.exp);
    for u in select h from public.permission_holders('vendor.manage', null) h loop
      perform public.notify(u.h, 'vendor_expiry',
        case when x.exp < v_today then format('%s''s %s expired', x.name, x.what)
             else format('%s''s %s expires %s', x.name, x.what, to_char(x.exp, 'FMMon FMDD, YYYY')) end,
        'Ask the vendor for a current certificate before issuing new POs.',
        '/vendors/' || x.id, 'vendor', x.id,
        format('vendor_exp:%s:%s:%s:%s', x.id, x.what, x.exp, case when x.exp < v_today then 'expired' else 'soon' end), true);
    end loop;
  end loop;

  -- 4. Deliveries past the required date on POs not fully received, to the requester, then weekly.
  for x in
    select po.id, po.po_number, po.requested_by, r.required_date, v.name vendor
    from public.purchase_orders po
    join public.po_revisions r on r.po_id = po.id and r.revision_no = po.approved_revision_no
    join public.vendors v on v.id = po.vendor_id
    where po.status in ('issued', 'partially_received') and r.required_date < v_today
  loop
    perform public.notify(x.requested_by, 'delivery_overdue', format('%s is past its required date', x.po_number),
      format('%s was due %s and isn''t fully received.', x.vendor, to_char(x.required_date, 'FMMon FMDD, YYYY')),
      '/purchase-orders/' || x.id, 'purchase_order', x.id,
      format('late:%s:%s:%s', x.id, x.required_date, (v_today - x.required_date) / 7), false);
  end loop;

  -- 5. Read notifications past the retention period.
  delete from public.notifications where is_read and created_at < now() - make_interval(days => v_keep);
  get diagnostics v_purged = row_count;

  return jsonb_build_object('sent', (select count(*) from public.notifications) - v_before + v_purged, 'purged', v_purged);
end $$;

-- ---------------------------------------------------------------------------
-- Schedule: every day at 7:00 am Hawaii time (17:00 UTC; Hawaii has no daylight saving).
-- Only where pg_cron can be installed. The local test database has no pg_cron.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('procurement-daily-reminders', '0 17 * * *', 'select public.run_notification_reminders()');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on public.notification_prefs from anon, authenticated;
grant select on public.notification_prefs to authenticated;
revoke all on function public.notification_category(text), public.set_notification_pref(text, boolean),
  public.mark_all_notifications_read(), public.setting_int(text, int), public.run_notification_reminders()
  from public, anon, authenticated;
grant execute on function public.set_notification_pref(text, boolean), public.mark_all_notifications_read(),
  public.notification_category(text) to authenticated;
grant execute on function public.run_notification_reminders() to service_role;
-- notify() was replaced above; keep it internal.
revoke all on function public.notify(uuid, text, text, text, text, text, uuid, text, boolean) from public, anon, authenticated;
