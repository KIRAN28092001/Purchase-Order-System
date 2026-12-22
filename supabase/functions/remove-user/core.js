// Remove someone from the app, or restore them. Plain JavaScript with no imports, so the
// same code runs on Supabase (index.ts) and in the local browser test (web/e2e/server.mjs).
//
// POST application/json { "action": "remove", "user_id", "reason" } or { "action": "restore", "user_id" }
//   As the signed-in user: the database checks they may manage users, that nothing still
//   depends on the person, and records it. Then, with the service key, Supabase Auth blocks
//   (or allows again) their sign-in. Removing again after a failed block just retries it.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
// About a hundred years: Supabase Auth has no "forever".
const BAN = "876000h";

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function handle(req, env) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return reply(405, { message: "Use POST" });
  try {
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token || token.split(".").length !== 3) throw new Fail(401, "Sign in again");
    const u = await fetch(`${env.url}/auth/v1/user`, { headers: { apikey: env.anonKey, authorization: `Bearer ${token}` } });
    if (!u.ok) throw new Fail(401, "Sign in again");
    const b = await req.json().catch(() => null);
    const id = typeof b?.user_id === "string" && /^[0-9a-f-]{36}$/i.test(b.user_id) ? b.user_id : null;
    if (!id) throw new Fail(400, "Which user?");

    if (b.action === "remove") {
      const r = await rpc(env, "remove_user", { p_user: id, p_reason: typeof b.reason === "string" ? b.reason : null }, token);
      await setBan(env, id, BAN, "Their access was removed, but blocking their sign-in failed. Try Remove again in a minute.");
      return reply(200, { removed: true, email: r.email });
    }
    if (b.action === "restore") {
      const r = await rpc(env, "restore_user", { p_user: id }, token);
      await setBan(env, id, "none", "They were restored, but their sign-in is still blocked. Try Restore again in a minute.");
      return reply(200, { restored: true, email: r.email });
    }
    throw new Fail(400, "Unknown request");
  } catch (e) {
    if (e instanceof Fail) return reply(e.status, { message: e.message });
    console.error(e);
    return reply(500, { message: "Something went wrong. Try again." });
  }
}

async function setBan(env, id, duration, failMessage) {
  const r = await fetch(`${env.url}/auth/v1/admin/users/${id}`, {
    method: "PUT",
    headers: { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}`, "content-type": "application/json" },
    body: JSON.stringify({ ban_duration: duration }),
  });
  if (!r.ok) { console.error("ban", r.status, (await r.text()).slice(0, 300)); throw new Fail(400, failMessage); }
}

// PostgREST call as the user.
async function rpc(env, fn, args, token) {
  const r = await fetch(`${env.url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: env.anonKey, authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) throw new Fail(r.status === 401 ? 401 : 400, data?.message || "The request was refused");
  return data;
}
