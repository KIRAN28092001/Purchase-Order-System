// Supabase Edge Function: the MCA Procurement connector for Claude (a remote MCP server).
//
// Claude signs people in through Supabase Auth's OAuth 2.1 server: the user approves on the
// app's /oauth/consent page and Claude gets a normal access token for that user. Every tool
// below calls the same database functions and views as the web app, with that token, so row
// level security, roles, approval limits and separation of duties apply exactly as on screen.
// The service key is never used here.
//
// Deploy with JWT verification off: this function checks the token itself, so it can answer
// a missing or expired token with the 401 and WWW-Authenticate header MCP clients expect.
import { handle } from "./core.js";

Deno.serve((req) => handle(req, {
  url: Deno.env.get("SUPABASE_URL")!,
  anonKey: Deno.env.get("SUPABASE_ANON_KEY")!,
}));
