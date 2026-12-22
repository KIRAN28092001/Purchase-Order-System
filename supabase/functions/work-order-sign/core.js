// Work order signing. Plain JavaScript with no imports, so the same code runs on Supabase
// (index.ts passes in pdf-lib) and in the local browser test (web/e2e/server.mjs).
//
// The signing page in the app calls this without an account. The one-time token from the
// emailed link is the only credential. It is hashed here and the hash is what the database
// knows. Every action goes through the signing functions in the database with the service key.
//
// POST application/json
//   { "action": "view",    "token": "..." }                      what to show
//   { "action": "sign",    "token": "...", "name", "signature", "agree": true }
//   { "action": "decline", "token": "...", "reason" }
//   { "action": "pdf",     "token": "..." }                      the signed PDF (application/pdf)
//   { "action": "document", "token": "...", "document_id" }      a document sent for signing (application/pdf)

const BUCKET = "procurement-docs";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function handle(req, env, lib) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return reply(405, { message: "Use POST" });
  try {
    if (!(req.headers.get("content-type") || "").startsWith("application/json")) throw new Fail(400, "Unknown request");
    const raw = await req.text();
    if (raw.length > 600000) throw new Fail(413, "That's too large");
    let body;
    try { body = JSON.parse(raw); } catch { throw new Fail(400, "Unknown request"); }
    const token = typeof body?.token === "string" ? body.token.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{64}$/.test(token)) throw new Fail(400, "This link isn't valid. Check you copied all of it.");
    const hash = await sha256Hex(new TextEncoder().encode(token));
    const ip = clientIp(req);
    const ua = String(req.headers.get("user-agent") || "").slice(0, 500);

    if (body.action === "view") return reply(200, await rpc(env, "signing_view", { p_hash: hash }));
    if (body.action === "sign") {
      if (body.agree !== true) throw new Fail(400, "Tick the box to agree to sign electronically");
      const sig = checkSignature(body.signature);
      const signed = await rpc(env, "signing_sign", { p_hash: hash, p_name: String(body.name ?? ""), p_signature: sig, p_ip: ip, p_user_agent: ua });
      // The signature is recorded. The PDF and the copy email follow; if either fails, the
      // signer can still download it later and the PDF is made then.
      let pdfReady = false;
      try { await storePdf(env, lib, signed); pdfReady = true; } catch (e) { console.error("signed pdf", e); }
      try { await rpc(env, "signing_queue_copy", { p_token: token }); } catch (e) { console.error("copy email", e); }
      return reply(200, { state: "signed", signed_at: signed.signed_at, pdf_ready: pdfReady });
    }
    if (body.action === "decline") {
      await rpc(env, "signing_decline", { p_hash: hash, p_reason: String(body.reason ?? ""), p_ip: ip, p_user_agent: ua });
      return reply(200, { state: "declined" });
    }
    if (body.action === "pdf") {
      let where = await rpc(env, "signing_pdf", { p_hash: hash });
      if (!where.ready) {
        const data = await rpc(env, "signing_pdf_data", { p_signature: where.signature_id });
        if (!data) throw new Fail(404, "There is no signed copy for this link");
        await storePdf(env, lib, data);
        where = await rpc(env, "signing_pdf", { p_hash: hash });
      }
      const bytes = await fetchStored(env, where.path);
      return new Response(bytes, { status: 200, headers: { ...CORS, "content-type": "application/pdf", "cache-control": "no-store",
        "content-disposition": `attachment; filename="${String(where.file_name).replace(/[^\w.-]+/g, "-")}"` } });
    }
    if (body.action === "document") {
      if (typeof body.document_id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.document_id)) throw new Fail(400, "Which document?");
      const f = await rpc(env, "signing_document_file", { p_hash: hash, p_doc: body.document_id });
      const bytes = await fetchStored(env, f.path);
      // What was sent is what is shown: the file must still match its fingerprint.
      if (f.sha256 && (await sha256Hex(bytes)) !== f.sha256) throw new Error("document fingerprint mismatch");
      return new Response(bytes, { status: 200, headers: { ...CORS, "content-type": "application/pdf", "cache-control": "no-store",
        "content-disposition": `inline; filename="${String(f.file_name).replace(/[^\w.-]+/g, "-")}"` } });
    }
    throw new Fail(400, "Unknown request");
  } catch (e) {
    if (e instanceof Fail) return reply(e.status, { message: e.message });
    console.error(e);
    return reply(500, { message: "Something went wrong. Try again in a minute." });
  }
}

// The first address in X-Forwarded-For is the signer's, as the platform's proxy saw it.
function clientIp(req) {
  const f = String(req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  const ip = f || String(req.headers.get("x-real-ip") || "").trim();
  return /^[0-9a-fA-F:.]{2,64}$/.test(ip) ? ip : null;
}

// A PNG data URL, checked by its bytes, up to 300 KB.
export function checkSignature(v) {
  if (typeof v !== "string" || !v.startsWith("data:image/png;base64,")) throw new Fail(400, "Draw your signature");
  const b64 = v.slice(22);
  if (b64.length < 200 || b64.length > 400000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Fail(400, "Draw your signature");
  const bytes = fromB64(b64.slice(0, 16));
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!png.every((x, i) => bytes[i] === x)) throw new Fail(400, "Draw your signature");
  return v;
}

function fromB64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function rpc(env, fn, args) {
  const r = await fetch(`${env.url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) {
    // Messages the database raises on purpose are written for the signer. Anything else isn't.
    if (data?.code === "P0001" && data.message) throw new Fail(400, data.message);
    throw new Error(`${fn} ${r.status} ${text.slice(0, 300)}`);
  }
  return data;
}

async function store(env, path, bytes) {
  const r = await fetch(`${env.url}/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    headers: { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}`, "content-type": "application/pdf", "x-upsert": "false",
      "cache-control": "max-age=31536000" },
    body: bytes,
  });
  if (r.ok) return true;
  const t = await r.text();
  if (r.status === 409 || /duplicate|already exists/i.test(t)) return false; // stored before; never overwrite
  throw new Error(`storage ${r.status} ${t}`);
}

async function fetchStored(env, path) {
  const r = await fetch(`${env.url}/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, {
    headers: { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}` },
  });
  if (!r.ok) throw new Error(`storage read ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

// Draw the signed PDF and store it once. Whatever was stored first is the record.
async function storePdf(env, lib, signed) {
  const sources = [];
  for (const f of (await rpc(env, "signing_source_files", { p_signature: signed.signature_id })) || []) {
    const bytes = await fetchStored(env, f.path);
    if (f.sha256 && (await sha256Hex(bytes)) !== f.sha256) throw new Error(`fingerprint mismatch on ${f.id}`);
    sources.push({ file_name: f.file_name, sha256: f.sha256, bytes });
  }
  const bytes = await renderSignedWorkOrder(signed, lib, sources);
  const doc = await rpc(env, "begin_work_order_pdf", { p_signature: signed.signature_id, p_size: bytes.length });
  if (doc.existing && doc.status === "active") return doc;
  let stored = bytes;
  if (!(await store(env, doc.path, bytes))) stored = await fetchStored(env, doc.path);
  await rpc(env, "complete_document", { p_id: doc.id, p_size: stored.length, p_sha256: await sha256Hex(stored) });
  return doc;
}

// ---------------------------------------------------------------------------
// The signed work order PDF: the work order as sent, the signature, and a signing record page.
// ---------------------------------------------------------------------------
const MAP = { "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u2026": "...", "\u00a0": " ", "\u2022": "-" };
// Standard PDF fonts only cover Latin-1. Anything else prints as "?".
export const clean = (v) => String(v ?? "").replace(/[^\n\x20-\x7e\xa0-\xff]/g, (c) => MAP[c] ?? "?").replace(/\t/g, " ");
const money = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (n) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 4 });
const date = (d) => {
  if (!d) return "";
  const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const stamp = (t, tz) => (t ? `${new Date(t).toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric",
  hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short" })}` : "");

export async function renderSignedWorkOrder(s, { PDFDocument, StandardFonts, rgb }, sources = []) {
  const d = s.document || {}, wo = d.work_order || {}, co = d.company || {}, sub = d.subcontractor || {}, pr = d.project || {};
  const tz = "Pacific/Honolulu";
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${wo.wo_number} signed`);
  pdf.setAuthor(clean(co.name || ""));
  pdf.setSubject("Work order");
  pdf.setProducer("MCA Procurement");
  pdf.setCreationDate(new Date(s.signed_at || Date.now()));
  pdf.setModificationDate(new Date(s.signed_at || Date.now()));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.07, 0.09, 0.15), mute = rgb(0.38, 0.42, 0.5), line = rgb(0.85, 0.87, 0.9), band = rgb(0.95, 0.96, 0.97);
  const W = 612, H = 792, M = 42, BOTTOM = 56;
  let page, y;
  const pages = [];
  // The documents the subcontractor was asked to sign come first, page for page as uploaded.
  const srcPages = [], srcInfo = [];
  for (const src of sources) {
    const doc = await PDFDocument.load(src.bytes, { updateMetadata: false });
    const copied = await pdf.copyPages(doc, doc.getPageIndices());
    for (const pg of copied) { pdf.addPage(pg); srcPages.push(pg); }
    srcInfo.push({ ...src, pages: copied.length });
  }
  const newPage = () => { page = pdf.addPage([W, H]); pages.push(page); y = H - M; };
  const text = (t, x, yy, { f = font, s = 9, c = ink, right = false } = {}) => {
    const v = clean(t); page.drawText(v, { x: right ? x - f.widthOfTextAtSize(v, s) : x, y: yy, size: s, font: f, color: c });
  };
  const wrap = (t, f, s, w) => {
    const out = [];
    for (const para of clean(t).split("\n")) {
      let cur = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        let wd = word;
        while (f.widthOfTextAtSize(wd, s) > w) {
          let k = wd.length; while (k > 1 && f.widthOfTextAtSize(wd.slice(0, k), s) > w) k--;
          if (cur) { out.push(cur); cur = ""; } out.push(wd.slice(0, k)); wd = wd.slice(k);
        }
        const next = cur ? `${cur} ${wd}` : wd;
        if (f.widthOfTextAtSize(next, s) <= w) cur = next; else { out.push(cur); cur = wd; }
      }
      out.push(cur);
    }
    return out;
  };
  const need = (h) => { if (y - h < BOTTOM) { newPage(); return true; } return false; };
  const section = (title, body, s = 8.5) => {
    if (!body) return;
    const ls = wrap(body, font, s, W - 2 * M);
    need(24 + Math.min(ls.length, 3) * (s + 3));
    text(title.toUpperCase(), M, y, { f: bold, s: 7.5, c: mute }); y -= 13;
    for (const l of ls) { need(s + 3); text(l, M, y, { s }); y -= s + 3; }
    y -= 10;
  };

  newPage();
  text(co.name || "", M, y - 14, { f: bold, s: 15 });
  let cy = y - 30;
  for (const l of [...wrap(co.address || "", font, 9, 280), [co.phone, co.email].filter(Boolean).join("  |  ")].filter(Boolean)) {
    text(l, M, cy, { s: 9, c: mute }); cy -= 12;
  }
  text("WORK ORDER", W - M, y - 14, { f: bold, s: 15, right: true });
  text(wo.wo_number, W - M, y - 32, { f: bold, s: 12, right: true });
  const meta = [["Start", wo.start_date ? date(wo.start_date) : "Not set"], ["Complete by", wo.completion_date ? date(wo.completion_date) : "Not set"],
    ["Payment terms", wo.payment_terms || ""], ["Retainage", Number(wo.retainage_percent) ? `${Number(wo.retainage_percent)}%` : "None"]];
  let my = y - 48;
  for (const [k, v] of meta) { text(v, W - M, my, { right: true }); text(k, W - M - 150, my, { c: mute }); my -= 12; }
  y = Math.min(cy, my) - 14;

  const colW = (W - 2 * M - 16) / 2;
  const subLines = [sub.trade, ...wrap(sub.address || "", font, 9, colW - 16), sub.contact_name, sub.phone, sub.email].filter(Boolean).map((x) => clean(x));
  const jobLines = [...wrap(pr.location || "", font, 9, colW - 16), pr.client_name ? `Client: ${pr.client_name}` : "",
    wo.site_contact ? `Site contact: ${wo.site_contact}` : "", wo.project_manager ? `Project manager: ${wo.project_manager}` : ""].filter(Boolean);
  const boxH = 34 + 12 * Math.max(subLines.length, jobLines.length, 1);
  for (const [i, title, name, lines] of [[0, "SUBCONTRACTOR", sub.name, subLines], [1, "JOB", `${pr.job_number || ""} ${pr.name || ""}`.trim(), jobLines]]) {
    const x = M + i * (colW + 16);
    page.drawRectangle({ x, y: y - boxH, width: colW, height: boxH, borderColor: line, borderWidth: 1 });
    text(title, x + 8, y - 13, { f: bold, s: 7.5, c: mute });
    text(name || "", x + 8, y - 26, { f: bold, s: 10 });
    lines.forEach((l, k) => text(l, x + 8, y - 39 - 12 * k));
  }
  y -= boxH + 18;
  for (const l of wrap(wo.title || "", bold, 11, W - 2 * M)) { text(l, M, y, { f: bold, s: 11 }); y -= 14; }
  y -= 6;
  section("Scope of work", wo.scope_of_work, 9);

  const cols = [["#", M + 4, false], ["DESCRIPTION", M + 22, false], ["CODE", 340, false], ["QTY", 410, true], ["UNIT", 416, false],
    ["UNIT PRICE", 500, true], ["TOTAL", W - M - 4, true]];
  const descW = 340 - (M + 22) - 8;
  const head = () => {
    page.drawRectangle({ x: M, y: y - 16, width: W - 2 * M, height: 16, color: band });
    for (const [l, x, right] of cols) text(l, x, y - 11, { f: bold, s: 7, c: mute, right });
    y -= 29;
  };
  need(60); head();
  for (const l of d.lines || []) {
    const desc = wrap(l.description, font, 8.5, descW);
    const h = 11 * desc.length + 9;
    if (need(h)) head();
    const vals = [String(l.line_no), null, l.cost_code || "", qty(l.quantity), l.unit || "", money(l.unit_price), money(l.line_total)];
    cols.forEach(([, x, right], k) => { if (k !== 1) text(vals[k], x, y, { s: 8.5, right, f: k === 6 ? bold : font }); });
    desc.forEach((t, k) => text(t, M + 22, y - 11 * k, { s: 8.5 }));
    const under = y - 11 * (desc.length - 1) - 5;
    page.drawLine({ start: { x: M, y: under }, end: { x: W - M, y: under }, thickness: 0.5, color: line });
    y -= h;
  }
  need(40);
  y -= 6;
  page.drawLine({ start: { x: W - M - 190, y: y + 8 }, end: { x: W - M, y: y + 8 }, thickness: 1, color: ink });
  y -= 6;
  text("Total", W - M - 190, y, { f: bold, s: 11 }); text(money(wo.total), W - M - 4, y, { f: bold, s: 11, right: true });
  y -= 24;
  if (Number(wo.retainage_percent)) section("Retainage", `${Number(wo.retainage_percent)}% of each payment is held until the work is accepted.`);
  section("Terms and conditions", d.terms, 7.5);

  if (srcInfo.length) {
    need(30 + 12 * srcInfo.length);
    text("DOCUMENTS SIGNED", M, y, { f: bold, s: 7.5, c: mute }); y -= 13;
    for (const f of srcInfo) {
      for (const l of wrap(`${f.file_name}, ${f.pages} ${f.pages === 1 ? "page" : "pages"}, the pages before this one`, font, 9, W - 2 * M)) { need(12); text(l, M, y); y -= 12; }
    }
    y -= 10;
  }

  // Signature block
  need(150);
  text("ACCEPTED AND SIGNED BY THE SUBCONTRACTOR", M, y, { f: bold, s: 7.5, c: mute }); y -= 10;
  const img = await pdf.embedPng(fromB64(String(s.signature_png || "").slice(22)));
  const scale = Math.min(220 / img.width, 70 / img.height, 1);
  page.drawImage(img, { x: M, y: y - img.height * scale, width: img.width * scale, height: img.height * scale });
  y -= 76;
  page.drawLine({ start: { x: M, y }, end: { x: M + 260, y }, thickness: 0.8, color: ink });
  y -= 12;
  text(`${s.signed_name}, for ${sub.name || ""}`, M, y, { s: 9 }); y -= 12;
  text(`Signed electronically ${stamp(s.signed_at, tz)}`, M, y, { s: 8, c: mute }); y -= 12;
  text(`Signer email ${s.signer_email}`, M, y, { s: 8, c: mute }); y -= 18;

  // Signing record
  newPage();
  text("Signing record", M, y - 14, { f: bold, s: 15 }); y -= 34;
  text(`${wo.wo_number}  ${wo.title || ""}`, M, y, { f: bold, s: 10 }); y -= 22;
  const rows = [
    ["Sent by", `${s.sent_by || ""}, ${co.name || ""}`], ["Sent", stamp(s.sent_at, tz)],
    ["Sent to", `${s.signer_name} <${s.signer_email}>`], ["First opened", stamp(s.viewed_at, tz)],
    ["Signed", stamp(s.signed_at, tz)], ["Name typed", s.signed_name], ["IP address", s.ip || "Not recorded"],
    ["Browser", s.user_agent || "Not recorded"], ["Work order fingerprint", `SHA-256 ${s.snapshot_sha256}`],
    ...srcInfo.map((f, i) => [`Document ${i + 1}`, `${f.file_name}, ${f.pages} ${f.pages === 1 ? "page" : "pages"}, SHA-256 ${f.sha256 || "not recorded"}`]),
  ];
  for (const [k, v] of rows) {
    const ls = wrap(v || "", font, 9, W - 2 * M - 130);
    need(12 * ls.length + 6);
    text(k, M, y, { c: mute });
    ls.forEach((l, i) => text(l, M + 130, y - 12 * i));
    y -= 12 * ls.length + 6;
  }
  y -= 10;
  section("How it was signed",
    `The signer opened a one-time link emailed to ${s.signer_email}, reviewed this work order${srcInfo.length ? " and the documents sent with it" : ""}, agreed to sign electronically, typed their name and drew their signature. ` +
    "The fingerprints are of the work order and each document exactly as they were sent. Any change to them would give a different fingerprint.");

  const total = srcPages.length + pages.length;
  const signedLine = `${wo.wo_number}  |  Signed electronically by ${s.signed_name} on ${stamp(s.signed_at, tz)}`;
  srcPages.forEach((p, i) => {
    // A narrow band at the foot of each uploaded page: who signed it and when.
    page = p;
    const { width } = p.getSize();
    const label = clean(`${signedLine}  |  Page ${i + 1} of ${total}`);
    const sz = Math.min(7, ((width - 24) / font.widthOfTextAtSize(label, 7)) * 7);
    p.drawRectangle({ x: 0, y: 0, width, height: 14, color: rgb(1, 1, 1), opacity: 0.92 });
    p.drawText(label, { x: 12, y: 4.5, size: sz, font, color: mute });
  });
  pages.forEach((p, i) => {
    page = p;
    page.drawLine({ start: { x: M, y: 40 }, end: { x: W - M, y: 40 }, thickness: 0.5, color: line });
    text(`${wo.wo_number} signed ${date(String(s.signed_at || "").slice(0, 10))}`, M, 28, { s: 7.5, c: mute });
    text(`Page ${srcPages.length + i + 1} of ${total}`, W - M, 28, { s: 7.5, c: mute, right: true });
  });
  return await pdf.save({ useObjectStreams: false });
}
