-- MCA Procurement: sending notification emails.
-- The send-emails Edge Function sends the email copies that notify() queues, through the same
-- Gmail account Supabase Auth uses. Every 5 minutes pg_cron calls the function with a shared
-- secret kept in Supabase Vault. The function claims a batch, sends it, and reports back.
-- A copy is tried 3 times. A copy still waiting after 2 days is dropped rather than sent late.
-- Each person can turn email off per kind of notification and keep it in the app.

insert into public.app_settings (key, value, description) values
  ('app_url', '"https://kiran28092001.github.io/Purchase-Order-System"'::jsonb, 'Web address used for links in notification emails'),
  ('email_batch_size', '20'::jsonb, 'Most notification emails sent in one run (one run every 5 minutes)')
on conflict (key) do nothing;

alter table public.notifications drop constraint notifications_email_status_check;
alter table public.notifications add constraint notifications_email_status_check
  check (email_status in ('pending', 'sending', 'sent', 'skipped', 'failed'));
alter table public.notifications
  add column email_attempts int not null default 0,
  add column email_claimed_at timestamptz,
  add column emailed_at timestamptz,
  add column email_error text check (email_error is null or length(email_error) <= 500);
create index notifications_email_queue on public.notifications (created_at) where email_status in ('pending', 'sending');

-- Email on or off per kind, beside the in-app setting. Approvals can be in the app only.
alter table public.notification_prefs add column email boolean not null default true;
alter table public.notification_prefs alter column in_app set default true;
alter table public.notification_prefs drop constraint notification_prefs_category_check;
alter table public.notification_prefs add constraint notification_prefs_category_check
  check (category in ('approvals', 'my_pos', 'budgets', 'invoices', 'reconciliation', 'vendors', 'other'));
alter table public.notification_prefs add constraint notification_prefs_approvals_in_app check (category <> 'approvals' or in_app);

create or replace function public.set_notification_email(p_category text, p_email boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_active_user() then raise exception 'Not signed in' using errcode = '28000'; end if;
  if p_category not in ('approvals', 'my_pos', 'budgets', 'invoices', 'reconciliation', 'vendors', 'other') then raise exception 'Unknown notification type'; end if;
  if p_email is null then raise exception 'Choose on or off'; end if;
  insert into public.notification_prefs (user_id, category, in_app, email) values (auth.uid(), p_category, true, p_email)
  on conflict (user_id, category) do update set email = excluded.email, updated_at = now();
end $$;

create or replace function public.notify(p_user uuid, p_type text, p_title text, p_body text, p_link text,
  p_entity_type text default null, p_entity_id uuid default null, p_dedupe_key text default null,
  p_email boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare
  pref public.notification_prefs;
  v_email boolean;
begin
  if p_user is null then return; end if;
  if not exists (select 1 from public.profiles where id = p_user and is_active) then return; end if;
  select * into pref from public.notification_prefs np where np.user_id = p_user and np.category = public.notification_category(p_type);
  if found and not pref.in_app then return; end if;
  v_email := p_email and coalesce(pref.email, true)
    and coalesce((select (value)::text::boolean from public.app_settings where key = 'email_notifications_enabled'), false);
  insert into public.notifications (user_id, type, title, body, link, entity_type, entity_id, dedupe_key,
                                    send_email, email_status)
  values (p_user, p_type, left(p_title, 300), left(p_body, 2000), p_link, p_entity_type, p_entity_id, p_dedupe_key,
          v_email, case when v_email then 'pending' else 'skipped' end)
  on conflict (user_id, dedupe_key) do nothing;
end $$;

-- ---------------------------------------------------------------------------
-- The queue, for the Edge Function only (service_role).
-- ---------------------------------------------------------------------------
create or replace function public.claim_notification_emails(p_limit int default null)
returns table (id uuid, to_email text, to_name text, title text, body text, link text, app_url text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_limit int := least(greatest(coalesce(p_limit, public.setting_int('email_batch_size', 20)), 1), 100);
  v_url text := rtrim(coalesce((select value #>> '{}' from public.app_settings where key = 'app_url'), ''), '/');
begin
  -- Too old to be useful, or the person can no longer sign in: don't send.
  update public.notifications n set email_status = 'skipped', email_error = 'Not sent: older than 2 days'
  where n.email_status in ('pending', 'sending') and n.created_at < now() - interval '2 days';
  update public.notifications n set email_status = 'skipped', email_error = 'Not sent: user inactive'
  from public.profiles p where p.id = n.user_id and not p.is_active and n.email_status = 'pending';

  return query
  with pick as (
    select n.id from public.notifications n
    where (n.email_status = 'pending' or (n.email_status = 'sending' and n.email_claimed_at < now() - interval '15 minutes'))
      and n.email_attempts < 3
    order by n.created_at
    limit v_limit
    for update skip locked
  ), claimed as (
    update public.notifications n set email_status = 'sending', email_claimed_at = now(), email_attempts = n.email_attempts + 1
    from pick where n.id = pick.id
    returning n.id, n.user_id, n.title, n.body, n.link
  )
  select c.id, p.email, p.full_name, c.title, c.body, c.link, v_url
  from claimed c join public.profiles p on p.id = c.user_id;
end $$;

create or replace function public.finish_notification_emails(p_sent uuid[], p_failed jsonb default '[]'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.notifications set email_status = 'sent', emailed_at = now(), email_error = null
  where id = any(coalesce(p_sent, '{}')) and email_status = 'sending';
  update public.notifications n
  set email_status = case when n.email_attempts >= 3 then 'failed' else 'pending' end,
      email_error = left(f.value ->> 'error', 500)
  from jsonb_array_elements(coalesce(p_failed, '[]'::jsonb)) f
  where n.id = (f.value ->> 'id')::uuid and n.email_status = 'sending';
end $$;

-- What a sending administrator sees on the Notifications settings page.
create or replace function public.notification_email_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_permission('settings.manage');
  return jsonb_build_object(
    'enabled', coalesce((select (value)::text::boolean from public.app_settings where key = 'email_notifications_enabled'), false),
    'waiting', (select count(*) from public.notifications where email_status in ('pending', 'sending')),
    'sent_24h', (select count(*) from public.notifications where email_status = 'sent' and emailed_at > now() - interval '1 day'),
    'failed_7d', (select count(*) from public.notifications where email_status = 'failed' and created_at > now() - interval '7 days'),
    'last_sent', (select max(emailed_at) from public.notifications),
    'last_error', (select email_error from public.notifications where email_status in ('failed', 'pending') and email_error is not null
                   order by created_at desc limit 1));
end $$;

-- ---------------------------------------------------------------------------
-- Schedule. The function's address and the shared secret live in Vault, put there once per
-- project (see docs/setup.md); until they are, this does nothing.
-- ---------------------------------------------------------------------------
create or replace function public.kick_notification_emails() returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_url text; v_secret text;
begin
  if not exists (select 1 from public.notifications where email_status in ('pending', 'sending')) then return null; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'send_emails_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'send_emails_secret';
  if v_url is null or v_secret is null then return null; end if;
  return net.http_post(url := v_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    timeout_milliseconds := 60000);
end $$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
    perform cron.schedule('procurement-send-emails', '*/5 * * * *', 'select public.kick_notification_emails()');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function public.set_notification_email(text, boolean), public.claim_notification_emails(int),
  public.finish_notification_emails(uuid[], jsonb), public.notification_email_status(), public.kick_notification_emails()
  from public, anon, authenticated;
grant execute on function public.set_notification_email(text, boolean), public.notification_email_status() to authenticated;
grant execute on function public.claim_notification_emails(int), public.finish_notification_emails(uuid[], jsonb) to service_role;
revoke all on function public.notify(uuid, text, text, text, text, text, uuid, text, boolean) from public, anon, authenticated;
