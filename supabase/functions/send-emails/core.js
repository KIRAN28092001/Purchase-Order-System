// Sends the notification emails the database has queued, and emails to people outside the
// company (a work order to sign goes to the subcontractor). Called every 5 minutes by pg_cron
// (public.kick_notification_emails) with the shared secret in the x-cron-secret header.
// The mail transport is passed in, so tests can use a fake one.
//
// env: { url, serviceKey, cronSecret, from, smtpReady }
// lib: { sendMail({ from, to, subject, text, html }) -> Promise }

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function sameSecret(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function rpc(env, name, args) {
  const r = await fetch(`${env.url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: env.serviceKey, Authorization: `Bearer ${env.serviceKey}` },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name} failed (${r.status}): ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

// One line, no control characters, so nothing can be added to the mail headers.
const oneLine = (s, max = 200) => String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// Links stay inside the app: a path starting with one slash, nothing else.
const appLink = (base, link) => (typeof link === "string" && /^\/(?!\/)[\w\-./?=&%]*$/.test(link) ? base + link : base + "/notifications");

export function buildEmail(n, from) {
  const base = String(n.app_url || "").replace(/\/+$/, "");
  const open = appLink(base, n.link);
  const settings = base + "/notifications?tab=settings";
  const name = oneLine(n.to_name, 80);
  const title = oneLine(n.title, 200);
  const body = String(n.body ?? "").slice(0, 2000);
  const text = [
    name ? `Hi ${name},` : "Hi,", "", title, ...(body ? [body] : []), "", `Open it: ${open}`, "",
    "MCA Procurement", `Choose which emails you get: ${settings}`,
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#18212f">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e3e6eb;border-radius:10px;padding:24px">
<p style="margin:0 0 12px;font-size:14px;color:#5b6676">${name ? `Hi ${esc(name)},` : "Hi,"}</p>
<p style="margin:0 0 8px;font-size:17px;font-weight:bold">${esc(title)}</p>
${body ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;white-space:pre-line">${esc(body)}</p>` : ""}
<p style="margin:16px 0"><a href="${esc(open)}" style="display:inline-block;background:#2457c5;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:7px;font-size:14px">Open in MCA Procurement</a></p>
</div>
<p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#8a94a3">MCA Procurement. <a href="${esc(settings)}" style="color:#8a94a3">Choose which emails you get</a>.</p>
</body></html>`;
  return { from, to: oneLine(n.to_email, 254), subject: title, text, html };
}

// A full link to the app's own site, nothing else.
const okLink = (base, link) => typeof link === "string" && base.length > 8 && link.startsWith(base + "/") && /^https?:\/\/[^\s"'<>\\]+$/.test(link);

// Files that go with an email to a subcontractor: the documents to sign, or the signed copy.
// Each must still match its fingerprint. Together they stay under Gmail's size limit; past
// that, none are attached and the signing page is where they are.
const ATTACH_MAX = 15 * 1024 * 1024;
async function attachmentsFor(env, list) {
  const files = Array.isArray(list) ? list : [];
  if (!files.length || files.reduce((a, f) => a + Number(f.size || 0), 0) > ATTACH_MAX) return [];
  const out = [];
  for (const f of files) {
    const r = await fetch(`${env.url}/storage/v1/object/procurement-docs/${String(f.path).split("/").map(encodeURIComponent).join("/")}`, {
      headers: { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}` } });
    if (!r.ok) throw new Error(`attachment ${r.status}`);
    const content = new Uint8Array(await r.arrayBuffer());
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", content));
    if (f.sha256 && Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("") !== f.sha256) throw new Error("attachment fingerprint mismatch");
    out.push({ filename: oneLine(f.file_name, 120).replace(/[\\/:*?"<>|]+/g, "-") || "document.pdf", content, contentType: "application/pdf" });
  }
  return out;
}

// An email to someone outside the company. No notification settings footer: they have no account.
export function buildOutboundEmail(e, from, base) {
  const name = oneLine(e.to_name, 80);
  const subject = oneLine(e.subject, 200);
  const company = oneLine(e.company, 120) || "MCA Procurement";
  const body = String(e.body ?? "").slice(0, 4000);
  const link = okLink(String(base || "").replace(/\/+$/, ""), e.link) ? e.link : null;
  const label = oneLine(e.link_label, 60) || "Open";
  const text = [name ? `Hi ${name},` : "Hi,", "", ...(body ? [body] : []), ...(link ? ["", `${label}: ${link}`] : []), "", company].join("\n");
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#18212f">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e3e6eb;border-radius:10px;padding:24px">
<p style="margin:0 0 12px;font-size:14px;color:#5b6676">${name ? `Hi ${esc(name)},` : "Hi,"}</p>
${body ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;white-space:pre-line">${esc(body)}</p>` : ""}
${link ? `<p style="margin:16px 0"><a href="${esc(link)}" style="display:inline-block;background:#2457c5;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:7px;font-size:14px">${esc(label)}</a></p>` : ""}
</div>
<p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#8a94a3">${esc(company)}</p>
</body></html>`;
  return { from, to: oneLine(e.to_email, 254), subject, text, html };
}

export async function handle(req, env, lib) {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  if (!sameSecret(req.headers.get("x-cron-secret") || "", env.cronSecret || "")) return json(401, { error: "Not allowed" });
  // Until the mail password is saved, leave everything queued.
  if (!env.smtpReady) return json(200, { sent: 0, failed: 0, note: "SMTP isn't configured yet. Emails stay queued." });

  const batch = (await rpc(env, "claim_notification_emails", {})) || [];
  const sent = [], failed = [];
  for (const n of batch) {
    try {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(n.to_email || "")) throw new Error("No valid email address");
      await lib.sendMail(buildEmail(n, env.from));
      sent.push(n.id);
    } catch (e) {
      failed.push({ id: n.id, error: oneLine(e?.message || e, 300) });
    }
  }
  if (batch.length) await rpc(env, "finish_notification_emails", { p_sent: sent, p_failed: failed });

  // Emails to subcontractors. The link must point at the app's own site.
  const out = (await rpc(env, "claim_outbound_emails", {})) || [];
  const oSent = [], oFailed = [];
  for (const e of out) {
    try {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.to_email || "")) throw new Error("No valid email address");
      const base = String(e.app_url || "").replace(/\/+$/, "");
      if (e.link && !okLink(base, e.link)) throw new Error("The link isn't to this app");
      const files = await attachmentsFor(env, e.attachments);
      const tooBig = Array.isArray(e.attachments) && e.attachments.length > 0 && files.length === 0;
      const mail = buildOutboundEmail(tooBig ? { ...e, body: `${e.body || ""}\n\nThe files are too large to attach to this email. Open them from the link below.` } : e, env.from, base);
      if (files.length) mail.attachments = files;
      await lib.sendMail(mail);
      oSent.push(e.id);
    } catch (err) {
      oFailed.push({ id: e.id, error: oneLine(err?.message || err, 300) });
    }
  }
  if (out.length) await rpc(env, "finish_outbound_emails", { p_sent: oSent, p_failed: oFailed });
  return json(200, { sent: sent.length + oSent.length, failed: failed.length + oFailed.length });
}
