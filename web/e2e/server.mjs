// Local e2e server: serves web/dist, fakes the Supabase auth endpoints the app uses,
// and proxies /rest/v1 to a local PostgREST. Test use only.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { handle } from "../../supabase/functions/documents/core.js";
import { handle as sendEmails } from "../../supabase/functions/send-emails/core.js";
import { handle as mcp } from "../../supabase/functions/mcp/core.js";
import { handle as woSign } from "../../supabase/functions/work-order-sign/core.js";
import { handle as inviteUser } from "../../supabase/functions/invite-user/core.js";
import { handle as removeUser } from "../../supabase/functions/remove-user/core.js";

const pdfLib = createRequire(import.meta.url)("pdf-lib");

const DIST = path.resolve(process.argv[2]);
const SECRET = process.env.JWT_SECRET;
const PORT = 4173, REST = 3001, PASSWORD = "test-password-123";
const b64 = (b) => Buffer.from(b).toString("base64url");
const sign = (claims) => {
  const h = b64(JSON.stringify({ alg: "HS256", typ: "JWT" })), p = b64(JSON.stringify(claims));
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
};
const verify = (t) => {
  const [h, p, s] = (t || "").split(".");
  if (!s || crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url") !== s) return null;
  return JSON.parse(Buffer.from(p, "base64url").toString());
};
const lookup = (email) => {
  const out = execFileSync("psql", ["-X", "-At", "-d", "mca_e2e", "-v", `em=${email}`],
    { input: "select id from auth.users where email = lower(trim(:'em'));", env: { ...process.env, PGUSER: "postgres" } }).toString().trim();
  return out || null;
};
const userObj = (id, email) => ({ id, email, aud: "authenticated", role: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });
const session = (id, email) => {
  const now = Math.floor(Date.now() / 1000);
  return { access_token: sign({ sub: id, email, role: "authenticated", aud: "authenticated", iat: now, exp: now + 3600 }),
    token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: b64(JSON.stringify({ id, email })), user: userObj(id, email) };
};
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((r) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => r(d)); });
const readBuf = (req) => new Promise((r) => { const d = []; req.on("data", (c) => d.push(c)); req.on("end", () => r(Buffer.concat(d))); });
const psql = (sql, vars = {}) => execFileSync("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-d", "mca_e2e",
  ...Object.entries(vars).flatMap(([k, v]) => ["-v", `${k}=${v}`])], { input: sql, env: { ...process.env, PGUSER: "postgres" } }).toString().trim();

// Storage stand-in: files on disk, rows in storage.objects, reads checked against the real
// storage policy by querying as the signed-in user.
const STORE = path.join(path.dirname(DIST), "storage");
const SERVICE = sign({ role: "service_role", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 86400 });
const OUTBOX = [];
const ENV = { url: `http://localhost:${PORT}`, anonKey: "local-test-anon", serviceKey: SERVICE };
const BASE_URL = `http://localhost:${PORT}`;
const objPath = (p) => decodeURIComponent(p).split("/").filter(Boolean);
async function storage(req, res, url) {
  const parts = url.pathname.replace(/^\/storage\/v1\/object\//, "").split("/");
  const claims = verify((req.headers.authorization || "").replace(/^Bearer /, ""));
  if (parts[0] === "sign") {
    const [, bucket, ...rest] = parts; const name = objPath(rest.join("/")).join("/");
    const file = path.join(STORE, bucket, name);
    if (req.method === "GET") {
      const tok = crypto.createHmac("sha256", SECRET).update(`${bucket}/${name}`).digest("base64url");
      if (url.searchParams.get("token") !== tok || !fs.existsSync(file)) return json(res, 400, { error: "InvalidSignature" });
      const mime = psql("select metadata->>'mimetype' from storage.objects where bucket_id = :'b' and name = :'n'", { b: bucket, n: name });
      res.writeHead(200, { "content-type": mime || "application/octet-stream" }); return fs.createReadStream(file).pipe(res);
    }
    if (!claims) return json(res, 400, { statusCode: "403", error: "Unauthorized", message: "invalid jwt" });
    const seen = psql(`begin; set local role authenticated; select set_config('request.jwt.claims', :'c', true) \\g /dev/null
      select count(*) from storage.objects where bucket_id = :'b' and name = :'n'; commit;`, { c: JSON.stringify(claims), b: bucket, n: name });
    if (!seen.split("\n").includes("1")) return json(res, 400, { statusCode: "404", error: "not_found", message: "Object not found" });
    const tok = crypto.createHmac("sha256", SECRET).update(`${bucket}/${name}`).digest("base64url");
    return json(res, 200, { signedURL: `/object/sign/${bucket}/${rest.join("/")}?token=${tok}` });
  }
  if (claims?.role !== "service_role") return json(res, 403, { statusCode: "403", error: "Unauthorized", message: "service role only here" });
  const [bucket, ...rest] = parts; const name = objPath(rest.join("/")).join("/");
  const file = path.join(STORE, bucket, name);
  if (!file.startsWith(STORE)) return json(res, 400, { message: "bad path" });
  if (req.method === "GET") { if (!fs.existsSync(file)) return json(res, 404, { message: "Object not found" }); res.writeHead(200); return fs.createReadStream(file).pipe(res); }
  const body = await readBuf(req);
  if (fs.existsSync(file)) return json(res, 409, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body);
  psql("insert into storage.objects (bucket_id, name, metadata) values (:'b', :'n', jsonb_build_object('mimetype', :'m', 'size', :'s'::bigint))",
    { b: bucket, n: name, m: req.headers["content-type"] || "", s: body.length });
  return json(res, 200, { Key: `${bucket}/${name}` });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/auth/v1/")) {
    const body = await readBody(req);
    const p = url.pathname.slice(9);
    if (p === "token") {
      const b = JSON.parse(body || "{}");
      if (url.searchParams.get("grant_type") === "refresh_token") {
        try { const { id, email } = JSON.parse(Buffer.from(b.refresh_token, "base64url").toString()); return json(res, 200, session(id, email)); }
        catch { return json(res, 400, { error: "invalid_grant", error_description: "Invalid Refresh Token" }); }
      }
      const id = b.password === PASSWORD ? lookup(b.email || "") : null;
      if (id && psql("select count(*) from auth.users where id = :'u' and banned_until > now()", { u: id }) !== "0")
        return json(res, 400, { error: "invalid_grant", error_description: "User is banned", code: "user_banned", msg: "User is banned" });
      if (!id) return json(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials", code: "invalid_credentials", msg: "Invalid login credentials" });
      return json(res, 200, session(id, b.email.toLowerCase()));
    }
    if (p === "user") {
      const c = verify((req.headers.authorization || "").replace(/^Bearer /, ""));
      if (!c) return json(res, 401, { msg: "invalid JWT" });
      // Setting a password from an invitation: the account counts as accepted from here.
      if (req.method === "PUT") psql("update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()), last_sign_in_at = now() where id = :'u'", { u: c.sub });
      return json(res, 200, userObj(c.sub, c.email));
    }
    if (p.startsWith("admin/users/") && req.method === "PUT") {
      // Supabase Auth's ban: service key only. "none" lifts it.
      const c = verify((req.headers.authorization || "").replace(/^Bearer /, ""));
      if (c?.role !== "service_role") return json(res, 401, { msg: "service role only" });
      const b = JSON.parse(body || "{}");
      const id = p.slice("admin/users/".length);
      psql(`update auth.users set banned_until = ${b.ban_duration === "none" ? "null" : "now() + interval '100 years'"} where id = :'u'`, { u: id });
      return json(res, 200, userObj(id, ""));
    }
    if (p === "invite") {
      // Supabase Auth's invite: service key only. Makes the account (the new-user trigger runs)
      // and emails a link that signs them in, with type=invite after #.
      const c = verify((req.headers.authorization || "").replace(/^Bearer /, ""));
      if (c?.role !== "service_role") return json(res, 401, { msg: "service role only" });
      const b = JSON.parse(body || "{}");
      const email = String(b.email || "").toLowerCase();
      if (psql("select count(*) from auth.users where email = :'e' and email_confirmed_at is not null", { e: email }) !== "0")
        return json(res, 422, { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" });
      let id = lookup(email);
      if (!id) id = psql("insert into auth.users (email, raw_user_meta_data) values (:'e', :'m'::jsonb) returning id", { e: email, m: JSON.stringify(b.data || {}) }).split("\n")[0];
      const sess = session(id, email);
      const link = `${BASE_URL}/#access_token=${sess.access_token}&expires_at=${sess.expires_at}&expires_in=3600&refresh_token=${sess.refresh_token}&token_type=bearer&type=invite`;
      OUTBOX.push({ to: email, subject: "You have been invited", text: `You have been invited. Follow this link to accept: ${link}`, invite: true,
        redirect_to: url.searchParams.get("redirect_to") });
      return json(res, 200, userObj(id, email));
    }
    if (p === "logout") { res.writeHead(204); return res.end(); }
    return json(res, 404, { msg: "not faked: " + p });
  }
  if (url.pathname.startsWith("/storage/v1/object/")) return storage(req, res, url);
  if (url.pathname === "/functions/v1/send-emails") {
    // A fake mailbox in place of Gmail. The test reads it back from /__test/outbox.
    const body = req.method === "POST" ? await readBuf(req) : undefined;
    const env = { ...ENV, cronSecret: "e2e-cron-secret", from: "MCA Procurement <procurement@example.test>", smtpReady: true };
    const r = await sendEmails(new Request(ENV.url + url.pathname, { method: req.method, headers: req.headers, body }), env,
      { sendMail: async (m) => { OUTBOX.push({ ...m, attachments: (m.attachments || []).map((a) => ({ filename: a.filename, contentType: a.contentType,
        size: a.content.length, head: Buffer.from(a.content.slice(0, 5)).toString("latin1") })) }); } });
    res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(Buffer.from(await r.arrayBuffer()));
  }
  if (url.pathname.startsWith("/functions/v1/mcp")) {
    const body = req.method === "POST" ? await readBuf(req) : undefined;
    const r = await mcp(new Request(ENV.url + url.pathname, { method: req.method, headers: req.headers, body }), { url: ENV.url, anonKey: ENV.anonKey });
    res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(Buffer.from(await r.arrayBuffer()));
  }
  if (url.pathname === "/__test/outbox") return json(res, 200, OUTBOX);
  if (url.pathname === "/functions/v1/work-order-sign") {
    // The subcontractor's signing page calls this with no account. The address it records
    // comes from x-forwarded-for, which Supabase sets; here it's the test's own.
    const body = req.method === "POST" ? await readBuf(req) : undefined;
    const headers = new Headers(req.headers); headers.set("x-forwarded-for", "203.0.113.7");
    const r = await woSign(new Request(ENV.url + url.pathname, { method: req.method, headers, body }), { url: ENV.url, serviceKey: ENV.serviceKey }, pdfLib);
    res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(Buffer.from(await r.arrayBuffer()));
  }
  if (url.pathname === "/functions/v1/remove-user") {
    const body = req.method === "POST" ? await readBuf(req) : undefined;
    const r = await removeUser(new Request(ENV.url + url.pathname, { method: req.method, headers: req.headers, body }), ENV);
    res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(Buffer.from(await r.arrayBuffer()));
  }
  if (url.pathname === "/functions/v1/invite-user") {
    const body = req.method === "POST" ? await readBuf(req) : undefined;
    const r = await inviteUser(new Request(ENV.url + url.pathname, { method: req.method, headers: req.headers, body }), ENV);
    res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(Buffer.from(await r.arrayBuffer()));
  }
  if (url.pathname === "/functions/v1/documents") {
    const body = req.method === "POST" ? await readBuf(req) : undefined;
    const r = await handle(new Request(ENV.url + url.pathname, { method: req.method, headers: req.headers, body }), ENV, pdfLib);
    res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(Buffer.from(await r.arrayBuffer()));
  }
  if (url.pathname.startsWith("/rest/v1/")) {
    const body = await readBody(req);
    const headers = { ...req.headers }; delete headers.host;
    const auth = (headers.authorization || "").replace(/^Bearer /, "");
    if (!verify(auth)) delete headers.authorization; // anon key: no JWT, anon role
    const up = http.request({ host: "127.0.0.1", port: REST, method: req.method, path: url.pathname.slice(8) + url.search, headers }, (r) => {
      res.writeHead(r.statusCode, r.headers); r.pipe(res);
    });
    up.on("error", (e) => json(res, 502, { message: String(e) }));
    return up.end(body);
  }
  let f = path.join(DIST, decodeURIComponent(url.pathname));
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, "index.html");
  const type = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml" }[path.extname(f)] || "application/octet-stream";
  res.writeHead(200, { "content-type": type }); fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log("e2e server on", PORT));
