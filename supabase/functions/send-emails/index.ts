// Supabase Edge Function: send queued notification emails through the Gmail account
// Supabase Auth also uses. The logic is in core.js.
// Deployed with verify_jwt off: only pg_cron calls it, with the shared secret in x-cron-secret.
// Port 465 (SSL): Supabase Edge Functions can't connect out on ports 25 or 587.
import nodemailer from "npm:nodemailer@6.9.16";
import { Buffer } from "node:buffer";
import { handle } from "./core.js";

const get = (k: string) => Deno.env.get(k) || "";
const user = get("SMTP_USER"), pass = get("SMTP_PASS");
const env = {
  url: get("SUPABASE_URL"),
  serviceKey: get("SUPABASE_SERVICE_ROLE_KEY"),
  cronSecret: get("EMAIL_CRON_SECRET"),
  from: get("EMAIL_FROM") || user,
  smtpReady: Boolean(user && pass),
};
const transport = env.smtpReady
  ? nodemailer.createTransport({ host: get("SMTP_HOST") || "smtp.gmail.com", port: Number(get("SMTP_PORT") || 465), secure: true, auth: { user, pass } })
  : null;

// Attachments arrive as bytes; nodemailer wants Buffers.
type Mail = { attachments?: { content: Uint8Array }[] };
const toNode = (m: Mail) => ({ ...m, attachments: (m.attachments || []).map((a) => ({ ...a, content: Buffer.from(a.content) })) });
Deno.serve((req) => handle(req, env, { sendMail: (m: Mail) => transport!.sendMail(toNode(m)) }));
