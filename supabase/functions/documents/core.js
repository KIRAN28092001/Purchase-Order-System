// Documents Edge Function logic. Plain JavaScript with no imports, so the same code runs on
// Supabase (index.ts passes in pdf-lib) and in the local browser test (web/e2e/server.mjs).
//
// POST multipart/form-data  file, entity_type, entity_id, category, title?, expires_on?
//   Attach a file. Only PDF, PNG, JPEG and WebP, judged by the file's first bytes.
// POST application/json     { "action": "po_pdf", "po_id": "...", "revision_no"?: n }
//   Return the stored PDF for a PO revision, making and storing it the first time.
//
// The signed-in user's own token is used for every permission check. The service key is used
// only to write the file to storage and to mark it stored.

const BUCKET = "procurement-docs";
const HARD_MAX = 16 * 1024 * 1024; // the database setting (15 MB by default) is the real limit
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function handle(req, env, lib) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return reply(405, { message: "Use POST" });
  try {
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const user = await getUser(env, token);
    const type = req.headers.get("content-type") || "";
    if (type.startsWith("multipart/form-data")) return reply(200, await upload(req, env, token, lib));
    if (type.startsWith("application/json")) {
      const body = await req.json().catch(() => ({}));
      if (body.action === "po_pdf") return reply(200, await poPdf(env, lib, token, user, body));
    }
    return reply(400, { message: "Unknown request" });
  } catch (e) {
    if (e instanceof Fail) return reply(e.status, { message: e.message });
    console.error(e);
    return reply(500, { message: "Something went wrong storing the document" });
  }
}

async function getUser(env, token) {
  if (!token || token.split(".").length !== 3) throw new Fail(401, "Sign in again");
  const r = await fetch(`${env.url}/auth/v1/user`, { headers: { apikey: env.anonKey, authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Fail(401, "Sign in again");
  const u = await r.json();
  if (!u?.id) throw new Fail(401, "Sign in again");
  return u;
}

// PostgREST call. As the user (their token) or as the service role.
async function rpc(env, fn, args, token) {
  const key = token ? env.anonKey : env.serviceKey;
  const r = await fetch(`${env.url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${token || env.serviceKey}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  const data = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Fail(r.status === 401 ? 401 : 400, data?.message || "The request was refused");
  return data;
}

async function store(env, path, bytes, mime) {
  const r = await fetch(`${env.url}/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    headers: { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}`, "content-type": mime, "x-upsert": "false",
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

async function sha256(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

// What the file really is, from its first bytes. The browser's content type is ignored.
export function sniff(b) {
  const at = (i, ...xs) => xs.every((x, k) => b[i + k] === x);
  if (b.length >= 5 && at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

// There is no malware scanner yet, so refuse PDFs that ask to run anything when opened.
export function pdfLooksActive(b) {
  const s = new TextDecoder("latin1").decode(b);
  return /\/(JavaScript|JS|Launch|RichMedia|XFA)\b/.test(s);
}

async function upload(req, env, token, lib) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > HARD_MAX + 64 * 1024) throw new Fail(413, "The file is too large");
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") throw new Fail(400, "Choose a file to attach");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) throw new Fail(400, "The file is empty");
  if (bytes.length > HARD_MAX) throw new Fail(413, "The file is too large");
  const mime = sniff(bytes);
  if (!mime) throw new Fail(400, "Only PDF, PNG, JPEG and WebP files can be attached. This file isn't one of those.");
  if (mime === "application/pdf" && pdfLooksActive(bytes)) {
    throw new Fail(400, "This PDF contains scripts or embedded actions, so it can't be attached. Print it to a new PDF and try again.");
  }
  const s = (k) => { const v = form.get(k); return typeof v === "string" && v.trim() ? v.trim() : null; };
  if (s("category") === "signing_document") {
    // It gets signed, page by page, so it has to be a PDF that opens without a password.
    if (mime !== "application/pdf") throw new Fail(400, "The document to sign must be a PDF.");
    try { if ((await lib.PDFDocument.load(bytes, { updateMetadata: false })).getPageCount() < 1) throw new Error("no pages"); }
    catch { throw new Fail(400, "This PDF is password protected or damaged, so it can't be signed. Save it again without a password and try again."); }
  }
  const doc = await rpc(env, "begin_document", {
    p_entity: s("entity_type"), p_entity_id: s("entity_id"), p_category: s("category"),
    p_file_name: (file.name || "file").slice(0, 200), p_mime: mime, p_size: bytes.length,
    p_title: s("title"), p_expires_on: s("expires_on"),
  }, token);
  await store(env, doc.path, bytes, mime);
  await rpc(env, "complete_document", { p_id: doc.id, p_size: bytes.length, p_sha256: await sha256(bytes) });
  return { id: doc.id, path: doc.path, mime_type: mime, size_bytes: bytes.length };
}

async function poPdf(env, lib, token, user, body) {
  if (typeof body.po_id !== "string") throw new Fail(400, "Which PO?");
  // As the user: checks they can see the PO, and gets what to print.
  const data = await rpc(env, "po_document_data", { p_po: body.po_id, p_revision_no: body.revision_no ?? null }, token);
  const revNo = data.revision.revision_no;
  const bytes = await renderPoPdf(data, lib);
  const doc = await rpc(env, "begin_po_pdf", { p_po: body.po_id, p_revision_no: revNo, p_user: user.id, p_size: bytes.length });
  if (doc.existing && doc.status === "active") return { id: doc.id, path: doc.path, existing: true };
  // A new row, or one left pending by a request that stopped part way. Whatever bytes are
  // stored first are the record: if a file is already there, it is kept and described as is.
  let stored = bytes;
  if (!(await store(env, doc.path, bytes, "application/pdf"))) stored = await fetchStored(env, doc.path);
  await rpc(env, "complete_document", { p_id: doc.id, p_size: stored.length, p_sha256: await sha256(stored) });
  return { id: doc.id, path: doc.path, existing: doc.existing };
}

// ---------------------------------------------------------------------------
// The PO PDF
// ---------------------------------------------------------------------------
const MAP = { "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u2026": "...", "\u00a0": " ", "\u2022": "-" };
// Standard PDF fonts only cover Latin-1. Anything else prints as "?".
export const clean = (v) => String(v ?? "").replace(/[^\n\x20-\x7e\xa0-\xff]/g, (c) => MAP[c] ?? "?").replace(/\t/g, " ");

const money = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (n) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 4 });
const pct = (n) => (Number(n || 0) ? `${Number(n).toLocaleString("en-US", { maximumFractionDigits: 3 })}%` : "");
const date = (d) => {
  if (!d) return "";
  const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};

export async function renderPoPdf(data, { PDFDocument, StandardFonts, rgb }) {
  const pdf = await PDFDocument.create();
  const r = data.revision, po = data.po, co = data.company || {};
  const revLabel = r.revision_no === 0 ? "Original" : `Rev ${String(r.revision_no).padStart(2, "0")}`;
  pdf.setTitle(`${po.po_number} ${revLabel}`);
  pdf.setAuthor(clean(co.name || ""));
  pdf.setSubject("Purchase order");
  pdf.setProducer("MCA Procurement");
  pdf.setCreationDate(new Date(r.approved_at || Date.now()));
  pdf.setModificationDate(new Date(r.approved_at || Date.now()));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.07, 0.09, 0.15), mute = rgb(0.38, 0.42, 0.5), line = rgb(0.85, 0.87, 0.9), band = rgb(0.95, 0.96, 0.97);
  const W = 612, H = 792, M = 42, BOTTOM = 56;
  let page, y;
  const pages = [];
  const newPage = () => { page = pdf.addPage([W, H]); pages.push(page); y = H - M; };
  const width = (t, f, s) => f.widthOfTextAtSize(clean(t), s);
  const text = (t, x, yy, { f = font, s = 9, c = ink, right = false } = {}) => {
    const v = clean(t); page.drawText(v, { x: right ? x - f.widthOfTextAtSize(v, s) : x, y: yy, size: s, font: f, color: c });
  };
  const wrap = (t, f, s, w) => {
    const out = [];
    for (const para of clean(t).split("\n")) {
      let cur = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        let wd = word;
        while (f.widthOfTextAtSize(wd, s) > w) { // a word longer than the column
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

  newPage();
  // Header: company on the left, PO on the right
  text(co.name || "", M, y - 14, { f: bold, s: 15 });
  let cy = y - 30;
  for (const l of [...wrap(co.address || "", font, 9, 280), [co.phone, co.email].filter(Boolean).join("  |  ")].filter(Boolean)) {
    text(l, M, cy, { s: 9, c: mute }); cy -= 12;
  }
  text("PURCHASE ORDER", W - M, y - 14, { f: bold, s: 15, right: true });
  text(po.po_number, W - M, y - 32, { f: bold, s: 12, right: true });
  const meta = [["Revision", revLabel], ["PO date", date(r.po_date)], ["Required by", r.required_date ? date(r.required_date) : "Not set"],
    ["Payment terms", r.payment_terms || ""]];
  let my = y - 48;
  for (const [k, v] of meta) { text(v, W - M, my, { right: true }); text(k, W - M - 150, my, { c: mute }); my -= 12; }
  y = Math.min(cy, my) - 14;

  // Vendor and ship to
  const colW = (W - 2 * M - 16) / 2;
  const v = data.vendor || {};
  const vendorLines = [...wrap(v.address || "", font, 9, colW - 16),
    ...[r.vendor_contact_name, r.vendor_phone, r.vendor_email].filter(Boolean).map((x) => clean(x))];
  const shipLines = wrap(r.ship_to || "", font, 9, colW - 16);
  const boxH = 34 + 12 * Math.max(vendorLines.length, shipLines.length, 1);
  for (const [i, title, name, lines] of [[0, "VENDOR", v.name, vendorLines], [1, "SHIP TO", data.project?.name, shipLines]]) {
    const x = M + i * (colW + 16);
    page.drawRectangle({ x, y: y - boxH, width: colW, height: boxH, borderColor: line, borderWidth: 1 });
    text(title, x + 8, y - 13, { f: bold, s: 7.5, c: mute });
    text(name || "", x + 8, y - 26, { f: bold, s: 10 });
    lines.forEach((l, k) => text(l, x + 8, y - 39 - 12 * k));
  }
  y -= boxH + 18;

  // Project line
  const proj = data.project || {};
  const facts = [["Project", `${proj.job_number || ""} ${proj.name || ""}`.trim()], ["Requested by", po.requested_by || ""],
    ["Project manager", po.project_manager || ""]].filter((f) => f[1]);
  let fx = M;
  for (const [k, val] of facts) {
    text(k.toUpperCase(), fx, y, { f: bold, s: 7, c: mute }); text(val, fx, y - 12, { s: 9 });
    fx += Math.max(width(val, font, 9), width(k.toUpperCase(), bold, 7)) + 28;
  }
  y -= 26;
  if (r.description) { for (const l of wrap(r.description, bold, 10, W - 2 * M)) { text(l, M, y - 4, { f: bold, s: 10 }); y -= 13; } y -= 4; }

  // Lines
  const cols = [ // [label, x of left edge or right edge, right aligned, width for wrapping]
    ["#", M + 4, false], ["ITEM / DESCRIPTION", M + 22, false], ["CODE", 300, false], ["QTY", 360, true], ["UNIT", 366, false],
    ["UNIT PRICE", 440, true], ["DISC", 474, true], ["TAX", 512, true], ["TOTAL", W - M - 4, true]];
  const descW = 300 - (M + 22) - 8;
  const head = () => {
    page.drawRectangle({ x: M, y: y - 16, width: W - 2 * M, height: 16, color: band });
    for (const [l, x, right] of cols) text(l, x, y - 11, { f: bold, s: 7, c: mute, right });
    y -= 29;
  };
  head();
  for (const l of data.lines || []) {
    const desc = wrap([l.item_code, l.description].filter(Boolean).join("  "), font, 8.5, descW);
    const h = 11 * desc.length + 9;
    if (need(h)) head();
    const vals = [String(l.line_no), null, l.cost_code || "", qty(l.quantity), l.unit || "", money(l.unit_price),
      pct(l.discount_percent), pct(l.tax_percent), money(l.line_total)];
    cols.forEach(([, x, right], k) => { if (k !== 1) text(vals[k], x, y, { s: 8.5, right, f: k === 8 ? bold : font }); });
    desc.forEach((d, k) => text(d, M + 22, y - 11 * k, { s: 8.5 }));
    const under = y - 11 * (desc.length - 1) - 5;
    page.drawLine({ start: { x: M, y: under }, end: { x: W - M, y: under }, thickness: 0.5, color: line });
    y -= h;
  }

  // Totals
  const tot = [["Subtotal", money(r.subtotal)]];
  if (Number(r.discount_total)) tot.push(["Discounts", `-${money(r.discount_total)}`]);
  tot.push(["Tax", money(r.tax_total)]);
  if (Number(r.freight)) tot.push(["Freight", money(r.freight)]);
  if (Number(r.additional_charges)) tot.push([r.additional_charges_note ? `Other: ${r.additional_charges_note}` : "Other charges", money(r.additional_charges)]);
  need(16 * tot.length + 30);
  y -= 6;
  for (const [k, val] of tot) { text(k, W - M - 190, y, { c: mute }); text(val, W - M - 4, y, { right: true }); y -= 14; }
  page.drawLine({ start: { x: W - M - 190, y: y + 8 }, end: { x: W - M, y: y + 8 }, thickness: 1, color: ink });
  y -= 6;
  text("Total", W - M - 190, y, { f: bold, s: 11 }); text(money(r.grand_total), W - M - 4, y, { f: bold, s: 11, right: true });
  y -= 24;

  const section = (title, body, s = 8.5) => {
    if (!body) return;
    const ls = wrap(body, font, s, W - 2 * M);
    need(24 + Math.min(ls.length, 3) * (s + 3));
    text(title.toUpperCase(), M, y, { f: bold, s: 7.5, c: mute }); y -= 13;
    for (const l of ls) { need(s + 3); text(l, M, y, { s }); y -= s + 3; }
    y -= 10;
  };
  if (r.revision_no > 0) section("Change in this revision", `${revLabel} replaces all earlier versions of this PO.${r.change_reason ? ` ${r.change_reason}` : ""}`);
  section("Delivery instructions", r.delivery_instructions);
  const appr = (data.approved_by || []).map((a) => `Level ${a.level}: ${a.name}, ${date(a.at)}`).join("    ");
  section("Approved", appr || (r.approved_at ? `Approved ${date(r.approved_at)}` : ""));
  section("Please note", `Put ${po.po_number} on every packing slip and invoice. Invoices are matched to this PO and to what is received.`);
  section("Terms and conditions", data.terms, 7.5);

  // Footer on every page
  pages.forEach((p, i) => {
    page = p;
    page.drawLine({ start: { x: M, y: 40 }, end: { x: W - M, y: 40 }, thickness: 0.5, color: line });
    text(`${po.po_number} ${revLabel}`, M, 28, { s: 7.5, c: mute });
    text(`Page ${i + 1} of ${pages.length}`, W - M, 28, { s: 7.5, c: mute, right: true });
  });
  return await pdf.save({ useObjectStreams: false });
}
