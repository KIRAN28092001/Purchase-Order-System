-- pg_net was first installed in the public schema. Its functions live in the "net" schema
-- either way; this moves the extension itself to "extensions" as the security advisor asks.
-- pg_net can't be moved in place, so it is dropped and created again where it is installed there.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_net' and extnamespace = 'public'::regnamespace) then
    drop extension pg_net;
    create extension pg_net with schema extensions;
  end if;
end $$;
