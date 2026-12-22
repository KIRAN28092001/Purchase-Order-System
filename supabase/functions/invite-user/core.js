// Invite someone to the app. Plain JavaScript with no imports, so the same code runs on
// Supabase (index.ts) and in the local browser test (web/e2e/server.mjs).
//
// POST application/json { "email", "full_name", "roles": [..], "job_title"?, "department_id"? }
//   As the signed-in user: the database checks they may manage users and records the invite.
//   Then, with the service key, Supabase Auth makes the account and emails the invitation.
//   Sending again to someone who hasn't accepted resends it.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });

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
    if (!(req.headers.get("content-type") || "").startsWith("application/json")) throw new Fail(400, "Unknown request");
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== "object") throw new Fail(400, "Unknown request");
    const str = (v) => (typeof v === "string" ? v : null);

    const inv = await rpc(env, "begin_user_invite", {
      p_email: str(b.email), p_full_name: str(b.full_name), p_roles: Array.isArray(b.roles) ? b.roles.filter((r) => typeof r === "string") : [],
      p_job_title: str(b.job_title), p_department: str(b.department_id) || null,
    }, token);

    const base = await appUrl(env);
    const r = await fetch(`${env.url}/auth/v1/invite${base ? `?redirect_to=${encodeURIComponent(base + "/")}` : ""}`, {
      method: "POST",
      headers: { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify({ email: inv.email, data: { full_name: inv.full_name } }),
    });
    if (!r.ok) {
      const t = await r.text();
      let e = {}; try { e = JSON.parse(t); } catch { /* not JSON */ }
      const code = e.error_code || e.code || "";
      const why = code === "email_exists" || /already been registered/i.test(t) ? `${inv.email} already has an account. Find them in the list and edit their roles there.`
        : r.status === 429 || /rate limit/i.test(t) ? "Too many emails went out in the last hour. Try again later."
        : "The invitation email couldn't be sent. Try again in a minute.";
      console.error("invite", r.status, t.slice(0, 300));
      await rpc(env, "finish_user_invite", { p_invite: inv.invite_id, p_error: why }).catch(() => {});
      throw new Fail(400, why);
    }
    await rpc(env, "finish_user_invite", { p_invite: inv.invite_id, p_error: null });
    return reply(200, { invited: true, email: inv.email, again: inv.again });
  } catch (e) {
    if (e instanceof Fail) return reply(e.status, { message: e.message });
    console.error(e);
    return reply(500, { message: "Something went wrong sending the invitation" });
  }
}

// PostgREST call, as the user (their token) or with the service key.
async function rpc(env, fn, args, token) {
  const key = token ? env.anonKey : env.serviceKey;
  const r = await fetch(`${env.url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${token || env.serviceKey}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) throw new Fail(r.status === 401 ? 401 : 400, data?.message || "The request was refused");
  return data;
}

// Where the invitation link should land: the app's own address, from settings.
async function appUrl(env) {
  const r = await fetch(`${env.url}/rest/v1/app_settings?key=eq.app_url&select=value`, {
    headers: { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}` },
  });
  if (!r.ok) return "";
  const rows = await r.json().catch(() => []);
  const v = String(rows?.[0]?.value ?? "").replace(/\/+$/, "");
  return /^https?:\/\/[^\s"'<>]+$/.test(v) ? v : "";
}
