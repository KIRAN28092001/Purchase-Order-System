// Supabase Edge Function: invite someone to MCA Procurement. The logic is in core.js.
// Deployed with verify_jwt off: it checks the caller's token itself, and the database checks
// they may manage users before anything is sent.
import { handle } from "./core.js";

const env = {
  url: Deno.env.get("SUPABASE_URL")!,
  anonKey: Deno.env.get("SUPABASE_ANON_KEY")!,
  serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
};

Deno.serve((req) => handle(req, env));
