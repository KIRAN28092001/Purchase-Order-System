-- One line per table column, constraint, index, function (body hash and grants), policy, grant,
-- trigger, view, enum, setting key, bucket and scheduled job. Run it on two databases and diff
-- the output to prove they match. The cron line needs pg_cron; delete it for a local copy.
select line from (
select 'col ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '') line
from pg_attribute a join pg_class c on c.oid = a.attrelid left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p') and a.attnum > 0 and not a.attisdropped
union all select 'con ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace
union all select 'idx ' || indexname || ' ' || indexdef from pg_indexes where schemaname = 'public'
union all select 'fn ' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || md5(p.prosrc) || ' def=' || p.prosecdef || ' cfg=' || coalesce(array_to_string(p.proconfig, ','), '') || ' vol=' || p.provolatile::text
  || ' anon=' || has_function_privilege('anon', p.oid, 'execute') || ' auth=' || has_function_privilege('authenticated', p.oid, 'execute') || ' svc=' || has_function_privilege('service_role', p.oid, 'execute')
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname <> 'rls_auto_enable'
union all select 'pol ' || tablename || ' ' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ',') || ' ' || coalesce(qual, '') || ' | ' || coalesce(with_check, '') from pg_policies where schemaname in ('public', 'storage') and policyname like 'procurement%' or schemaname = 'public'
union all select 'grant ' || table_name || ' ' || grantee || ' ' || privilege_type from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role')
union all select 'trg ' || tgrelid::regclass || ' ' || tgname || ' ' || md5(pg_get_triggerdef(oid)) from pg_trigger where not tgisinternal and tgrelid in (select oid from pg_class where relnamespace = 'public'::regnamespace)
union all select 'view ' || c.relname || ' ' || coalesce(array_to_string(c.reloptions, ','), '') from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
union all select 'enum ' || t.typname || ' ' || string_agg(e.enumlabel, ',' order by e.enumsortorder) from pg_type t join pg_enum e on e.enumtypid = t.oid where t.typnamespace = 'public'::regnamespace group by t.typname
union all select 'rls ' || relname || ' ' || relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
union all select 'setting ' || key from public.app_settings
union all select 'bucket ' || id || ' ' || public || ' ' || coalesce(file_size_limit::text, '') || ' ' || coalesce(array_to_string(allowed_mime_types, ','), '') from storage.buckets
union all select 'cron ' || jobname || ' ' || schedule || ' ' || command from cron.job
) x order by 1;
