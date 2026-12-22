// MCA Procurement connector logic. Plain JavaScript with no imports, so the same file runs on
// Supabase (index.ts) and under Node in tests.
//
// Transport: MCP "streamable HTTP" without a server-sent event stream. Every request is a
// POST of one JSON-RPC message (or a batch), answered with plain JSON. No sessions are kept.
//
// Auth: each POST needs "Authorization: Bearer <access token>" for a user of this project,
// normally an OAuth token Claude got from Supabase Auth after the user approved on the
// app's consent page. Without one the answer is 401 with a WWW-Authenticate header that
// points at the protected resource metadata, which names Supabase Auth as the issuer.

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "mca-procurement", title: "MCA Procurement", version: "1.0.0" };
const INSTRUCTIONS = `MCA Procurement is MC Aquatic Construction's purchase order and cost control system.
Everything you do here runs as the signed-in user, with their role and permissions. The system enforces its own rules (approval levels, budgets, separation of duties); when it refuses, report its message as is.
- Projects are named by job number (for example 26-204). POs are numbered <job>-<seq> (26-204-0004); invoices add -INV01, credit notes -CN01.
- Amounts are US dollars. Dates are YYYY-MM-DD in the company time zone.
- Before you approve, reject, issue, release or receive anything, say what you are about to do and wait for the user to confirm, unless they already asked for that exact action.
- get_purchase_order lists "can" (the actions this user may take on the PO right now). Check it before trying an action.`;

class ToolError extends Error {}

export async function handle(req, env) {
  const base = env.url.replace(/\/$/, "");
  const resource = `${base}/functions/v1/mcp`;
  const metaUrl = `${resource}/.well-known/oauth-protected-resource`;
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
    "access-control-expose-headers": "www-authenticate, mcp-session-id",
  };
  const json = (status, body, extra = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors, ...extra } });
  const path = new URL(req.url).pathname;

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (path.includes("/.well-known/oauth-protected-resource")) {
    return json(200, { resource, authorization_servers: [`${base}/auth/v1`], bearer_methods_supported: ["header"],
      resource_name: "MCA Procurement", resource_documentation: "https://kiran28092001.github.io/Purchase-Order-System/" });
  }
  if (req.method !== "POST") return json(405, { error: "Use POST" }, { allow: "POST, OPTIONS" });

  const challenge = (why) => json(401, { error: "invalid_token", error_description: why },
    { "www-authenticate": `Bearer resource_metadata="${metaUrl}"${why ? `, error="invalid_token", error_description="${why}"` : ""}` });
  const token = (req.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return challenge("");
  const who = await fetch(`${base}/auth/v1/user`, { headers: { apikey: env.anonKey, authorization: `Bearer ${token}` } });
  if (!who.ok) return challenge("The access token is missing, expired or revoked");
  const user = await who.json();

  let body;
  try { body = await req.json(); } catch { return json(400, rpcError(null, -32700, "Parse error")); }
  const ctx = { base, anon: env.anonKey, token, user };
  const batch = Array.isArray(body);
  const out = [];
  for (const msg of batch ? body : [body]) {
    const r = await dispatch(ctx, msg);
    if (r) out.push(r);
  }
  if (out.length === 0) return new Response(null, { status: 202, headers: cors });
  return json(200, batch ? out : out[0]);
}

const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

async function dispatch(ctx, msg) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id ?? null, -32600, "Invalid request");
  const isNote = msg.id === undefined || msg.id === null;
  const ok = (result) => (isNote ? null : { jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return ok({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER, instructions: INSTRUCTIONS });
    }
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return isNote ? null : rpcError(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
      try {
        const result = await tool.run(ctx, msg.params?.arguments || {});
        return ok({ content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 1) }] });
      } catch (e) {
        const text = e instanceof ToolError ? e.message : `Something went wrong: ${e?.message || e}`;
        return ok({ content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      if (msg.method.startsWith("notifications/")) return null;
      return isNote ? null : rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

// ---- database access, always as the signed-in user ----------------------------------------
async function call(ctx, method, path, body) {
  const r = await fetch(`${ctx.base}/rest/v1/${path}`, {
    method, headers: { apikey: ctx.anon, authorization: `Bearer ${ctx.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) throw new ToolError(data?.message || (typeof data === "string" && data) || `The database answered ${r.status}`);
  return data;
}
const get = (ctx, path) => call(ctx, "GET", path);
const rpc = (ctx, fn, args = {}) => call(ctx, "POST", `rpc/${fn}`, args);
const enc = (v) => encodeURIComponent(String(v).trim());
const like = (v) => enc(`*${String(v).trim().replace(/[*,()]/g, " ")}*`);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Drop internal ids so answers stay short; Claude works with numbers and names.
function clean(v) {
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (k !== "id" && !k.endsWith("_id") && x !== null && !UUID.test(String(x))) o[k] = clean(x);
    return o;
  }
  return v;
}

// Numbers may carry a company prefix (MCA-26-204-0004); accept them with or without it.
async function byNumber(ctx, table, col, number, what) {
  const n = String(number || "").trim();
  if (!n) throw new ToolError(`Give the ${what} number.`);
  let rows = await get(ctx, `${table}?${col}=eq.${enc(n)}&select=*`);
  if (!rows.length && /^[\w-]+$/.test(n)) rows = await get(ctx, `${table}?${col}=ilike.${enc(`*-${n}`)}&select=*&limit=2`);
  if (rows.length !== 1) throw new ToolError(`No ${what} numbered ${n} that you can see.`);
  return rows[0];
}
const findPo = (ctx, number) => byNumber(ctx, "po_summary", "po_number", number, "PO");
async function findProject(ctx, job) {
  if (!job) throw new ToolError("Give the job number, for example 26-204.");
  const rows = await get(ctx, `projects?job_number=eq.${enc(job)}&select=id,job_number,name,client_name,location,status,contract_value,start_date,end_date,budget_locked_at`);
  if (!rows.length) throw new ToolError(`No project with job number ${job} that you can see.`);
  return rows[0];
}
async function findVendor(ctx, name) {
  if (!name) throw new ToolError("Give the vendor's name.");
  const rows = await get(ctx, `vendors?name=ilike.${like(name)}&is_active=eq.true&select=id,name,payment_terms,contact_name,phone,email&order=name`);
  const exact = rows.find((v) => v.name.toLowerCase() === String(name).trim().toLowerCase());
  if (exact) return exact;
  if (rows.length === 1) return rows[0];
  if (!rows.length) throw new ToolError(`No active vendor matches "${name}". Use list_vendors to see the names.`);
  throw new ToolError(`"${name}" matches more than one vendor: ${rows.map((v) => v.name).join("; ")}. Use the full name.`);
}
async function costCodes(ctx) { return get(ctx, "cost_codes?select=id,code,name&is_active=eq.true&order=sort_order"); }
function pickCode(codes, want, where) {
  if (want === undefined || want === null || String(want).trim() === "") throw new ToolError(`${where}: give a cost code (code or name).`);
  const w = String(want).trim().toLowerCase();
  const c = codes.find((x) => x.code.toLowerCase() === w) || codes.find((x) => x.name.toLowerCase() === w)
    || codes.find((x) => `${x.code} ${x.name}`.toLowerCase() === w);
  if (!c) throw new ToolError(`${where}: no cost code "${want}". The codes are ${codes.map((x) => `${x.code} ${x.name}`).join(", ")}.`);
  return c.id;
}
const num = (v, what) => {
  const s = String(v ?? "").replace(/[$,\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new ToolError(`${what} must be a number.`);
  return s;
};

// ---- tools -----------------------------------------------------------------------------------
const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DECIDE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

const TOOLS = [
  {
    name: "whoami", title: "Who am I",
    description: "The signed-in user's name, roles and permissions in MCA Procurement.",
    inputSchema: obj({}), annotations: READ,
    run: async (ctx) => {
      const a = await rpc(ctx, "my_access");
      return { name: a.full_name, email: a.email, active: a.is_active, roles: a.roles, permissions: a.permissions };
    },
  },
  {
    name: "list_projects", title: "List projects",
    description: "Projects (jobs) the user can see, with contract value and committed, pending, received, invoiced and paid amounts.",
    inputSchema: obj({ status: str("Only this status", { enum: ["planning", "active", "on_hold", "completed", "closed"] }) }), annotations: READ,
    run: async (ctx, a) => clean(await get(ctx, `project_summary?select=*${a.status ? `&status=eq.${enc(a.status)}` : ""}&order=job_number`)),
  },
  {
    name: "project_budget", title: "Project budget",
    description: "A project's budget by cost code: budget, adjustments, committed, pending, received, invoiced, remaining and percent used.",
    inputSchema: obj({ job_number: str("Job number, for example 26-204") }, ["job_number"]), annotations: READ,
    run: async (ctx, a) => {
      const p = await findProject(ctx, a.job_number);
      const lines = await rpc(ctx, "budget_summary", { p_project: p.id });
      return { project: clean(p), budget_locked: !!p.budget_locked_at, cost_codes: clean(lines) };
    },
  },
  {
    name: "search_purchase_orders", title: "Search purchase orders",
    description: "Find POs by text (number, vendor or description), status, job number or vendor. Newest first.",
    inputSchema: obj({
      query: str("Text to look for in the PO number, vendor name or description"),
      status: str("Only this status", { enum: ["draft", "under_review", "approved", "issued", "partially_received", "received", "closed", "rejected", "revision_requested", "on_hold", "voided"] }),
      job_number: str("Only this job"),
      vendor: str("Only vendors whose name contains this"),
      limit: { type: "integer", minimum: 1, maximum: 100, description: "How many to return (default 25)" },
    }), annotations: READ,
    run: async (ctx, a) => {
      let p = "po_summary?select=po_number,job_number,vendor_name,description,status,original_amount,current_amount,committed_amount,pending_amount,received_amount,invoiced_amount,on_hold_amount,paid_amount,open_revision_no,open_revision_status,created_at";
      if (a.status) p += `&status=eq.${enc(a.status)}`;
      if (a.job_number) p += `&job_number=eq.${enc(a.job_number)}`;
      if (a.vendor) p += `&vendor_name=ilike.${like(a.vendor)}`;
      if (a.query) { const t = like(a.query); p += `&or=(po_number.ilike.${t},vendor_name.ilike.${t},description.ilike.${t})`; }
      p += `&order=created_at.desc&limit=${Math.min(Math.max(Number(a.limit) || 25, 1), 100)}`;
      return clean(await get(ctx, p));
    },
  },
  {
    name: "get_purchase_order", title: "Get a purchase order",
    description: "Everything about one PO: header, the current revision and its lines, approval steps, what was received, invoices, and the actions the user can take on it now.",
    inputSchema: obj({ po_number: str("PO number, for example 26-204-0004") }, ["po_number"]), annotations: READ,
    run: async (ctx, a) => {
      const s = await findPo(ctx, a.po_number);
      const revs = await get(ctx, `po_revisions?po_id=eq.${s.id}&select=id,revision_no,status,description,po_date,required_date,payment_terms,ship_to,delivery_instructions,vendor_contact_name,vendor_phone,vendor_email,request_reason,change_reason,freight,additional_charges,subtotal,tax_total,grand_total,submitted_at,approved_at&order=revision_no.desc&limit=1`);
      const rev = revs[0];
      const [lines, steps, recv, invoices, actions] = await Promise.all([
        rev ? get(ctx, `po_lines?revision_id=eq.${rev.id}&select=line_no,item_code,description,quantity,unit,unit_price,discount_percent,tax_percent,line_total,cost_codes(code,name)&order=line_no`) : [],
        rev ? get(ctx, `po_approval_steps?revision_id=eq.${rev.id}&select=round,level,approver_kind,approver_role_id,status,decided_at,comment&order=round,level`) : [],
        get(ctx, `po_receiving?po_id=eq.${s.id}&select=line_no,item_code,description,unit,ordered_qty,received_qty,returned_qty,net_qty,remaining_qty&order=line_no`),
        get(ctx, `vendor_invoices?po_id=eq.${s.id}&select=number,kind,vendor_ref,status,invoice_date,due_date,total,retainage_amount,payable_amount,exceptions&order=number`).catch(() => []),
        rpc(ctx, "po_actions", { p_po: s.id }).catch(() => null),
      ]);
      const can = actions && typeof actions === "object" ? Object.entries(actions).filter(([, v]) => v === true).map(([k]) => k) : [];
      return { po: clean(s), revision: clean(rev), lines: clean(lines), approvals: clean(steps), receiving: clean(recv), invoices: clean(invoices), can };
    },
  },
  {
    name: "my_approvals", title: "My approval queue",
    description: "POs whose current approval level is the user's to decide, oldest first.",
    inputSchema: obj({}), annotations: READ,
    run: async (ctx) => {
      const ids = await rpc(ctx, "my_approval_queue");
      if (!ids.length) return "Nothing is waiting for your approval.";
      return clean(await get(ctx, `po_summary?id=in.(${ids.join(",")})&select=po_number,job_number,vendor_name,description,status,current_amount,open_revision_no,created_at&order=created_at`));
    },
  },
  {
    name: "decide_purchase_order", title: "Approve or reject a PO",
    description: "Decide the user's approval step on a PO (or its open revision): approve, reject, or send it back for changes. A comment is required to reject or request changes. The system checks the user may decide this level.",
    inputSchema: obj({
      po_number: str("PO number"),
      decision: str("What to do", { enum: ["approve", "reject", "request_revision"] }),
      comment: str("Why. Required for reject and request_revision"),
    }, ["po_number", "decision"]), annotations: DECIDE,
    run: async (ctx, a) => {
      const s = await findPo(ctx, a.po_number);
      await rpc(ctx, "decide_po", { p_po: s.id, p_decision: a.decision, p_comment: a.comment?.trim() || null });
      const after = await findPo(ctx, a.po_number);
      return `${after.po_number}: ${a.decision.replace("_", " ")} recorded. Status is now ${after.status.replace(/_/g, " ")}.`;
    },
  },
  {
    name: "create_purchase_order", title: "Create a purchase order",
    description: "Create a PO on a project for a vendor, requested by the user. It is saved as a draft unless submit is true, which also sends it for approval. Each line needs a description, quantity, unit, unit price and cost code.",
    inputSchema: obj({
      job_number: str("Job number of the project"),
      vendor: str("Vendor name (an active vendor)"),
      description: str("What the PO is for"),
      lines: { type: "array", minItems: 1, items: obj({
        description: str("Line description"), quantity: { type: "number" }, unit: str("Unit, for example EA, LF, SF, CY, LOT"),
        unit_price: { type: "number" }, cost_code: str("Cost code, by code (09) or name (Equipment)"),
        item_code: str("Vendor item code"), discount_percent: { type: "number" }, tax_percent: { type: "number" },
      }, ["description", "quantity", "unit", "unit_price", "cost_code"]) },
      required_date: str("When it's needed, YYYY-MM-DD"),
      reason: str("Why it's needed"),
      payment_terms: str("Defaults to the vendor's terms"),
      ship_to: str("Delivery address"),
      delivery_instructions: str("Delivery notes"),
      freight: { type: "number", description: "Freight amount" },
      freight_cost_code: str("Cost code for the freight"),
      submit: { type: "boolean", description: "Also submit it for approval" },
    }, ["job_number", "vendor", "description", "lines"]), annotations: WRITE,
    run: async (ctx, a) => {
      const [p, v, codes, today] = await Promise.all([findProject(ctx, a.job_number), findVendor(ctx, a.vendor), costCodes(ctx), rpc(ctx, "company_today")]);
      const lines = a.lines.map((l, i) => ({
        line_key: null, item_code: l.item_code || "", description: l.description, quantity: num(l.quantity, `Line ${i + 1} quantity`), unit: l.unit,
        unit_price: num(l.unit_price, `Line ${i + 1} unit price`), discount_percent: l.discount_percent ? num(l.discount_percent, "Discount") : "0",
        tax_percent: l.tax_percent ? num(l.tax_percent, "Tax") : "0", cost_code_id: pickCode(codes, l.cost_code, `Line ${i + 1}`),
      }));
      const freight = a.freight ? num(a.freight, "Freight") : "0";
      const header = {
        description: a.description, po_date: today, required_date: a.required_date || "", requested_by: ctx.user.id,
        payment_terms: a.payment_terms || v.payment_terms || "", ship_to: a.ship_to || "", delivery_instructions: a.delivery_instructions || "",
        vendor_contact_name: v.contact_name || "", vendor_phone: v.phone || "", vendor_email: v.email || "", request_reason: a.reason || "",
        change_reason: "", freight, freight_cost_code_id: Number(freight) ? pickCode(codes, a.freight_cost_code ?? a.lines[0].cost_code, "Freight") : "",
        additional_charges: "0", additional_charges_note: "", additional_cost_code_id: "",
      };
      const r = await rpc(ctx, "create_po", { p_client_key: crypto.randomUUID(), p_project: p.id, p_vendor: v.id, p_department: null, p_header: header, p_lines: lines });
      if (a.submit) {
        try { await rpc(ctx, "submit_po", { p_po: r.id }); }
        catch (e) { throw new ToolError(`${r.po_number} was saved as a draft, but submitting it failed: ${e.message}`); }
      }
      const s = await findPo(ctx, r.po_number);
      return `${r.po_number} created for ${v.name} on ${p.job_number}, total ${s.current_amount}. Status: ${s.status.replace(/_/g, " ")}.`;
    },
  },
  {
    name: "submit_purchase_order", title: "Submit a PO for approval",
    description: "Send a draft PO, or a PO's open revision, for approval.",
    inputSchema: obj({ po_number: str("PO number") }, ["po_number"]), annotations: WRITE,
    run: async (ctx, a) => {
      const s = await findPo(ctx, a.po_number);
      await rpc(ctx, "submit_po", { p_po: s.id });
      return `${s.po_number} submitted. Status is now ${(await findPo(ctx, a.po_number)).status.replace(/_/g, " ")}.`;
    },
  },
  {
    name: "issue_purchase_order", title: "Issue a PO",
    description: "Mark an approved PO as issued to the vendor. This doesn't send anything to the vendor.",
    inputSchema: obj({ po_number: str("PO number") }, ["po_number"]), annotations: DECIDE,
    run: async (ctx, a) => {
      const s = await findPo(ctx, a.po_number);
      await rpc(ctx, "issue_po", { p_po: s.id });
      return `${s.po_number} issued.`;
    },
  },
  {
    name: "receive_goods", title: "Record a receipt or return",
    description: "Record goods received on an issued PO (or returned to the vendor). Either list lines by item code or line number with quantities, or set everything_remaining to receive all that is still open.",
    inputSchema: obj({
      po_number: str("PO number"),
      kind: str("receipt (default) or return", { enum: ["receipt", "return"] }),
      lines: { type: "array", items: obj({ item_code: str("Item code on the PO line"), line_no: { type: "integer" }, quantity: { type: "number" }, condition_note: str("Condition notes") }, ["quantity"]) },
      everything_remaining: { type: "boolean", description: "Receive the full remaining quantity of every line" },
      received_on: str("Date, YYYY-MM-DD. Defaults to today"),
      delivery_ref: str("Delivery slip or ticket number"),
      notes: str("Notes"),
      reason: str("Required for a return"),
    }, ["po_number"]), annotations: WRITE,
    run: async (ctx, a) => {
      const s = await findPo(ctx, a.po_number);
      const rows = await get(ctx, `po_receiving?po_id=eq.${s.id}&select=line_key,line_no,item_code,description,remaining_qty,net_qty&order=line_no`);
      let lines;
      if (a.everything_remaining) {
        lines = rows.filter((r) => Number(r.remaining_qty) > 0).map((r) => ({ line_key: r.line_key, quantity: String(r.remaining_qty), condition_note: null }));
        if (!lines.length) throw new ToolError(`Nothing is left to receive on ${s.po_number}.`);
      } else {
        if (!a.lines?.length) throw new ToolError("List the lines and quantities, or set everything_remaining.");
        lines = a.lines.map((l, i) => {
          const r = rows.find((x) => (l.item_code && x.item_code?.toLowerCase() === String(l.item_code).toLowerCase()) || (l.line_no && x.line_no === l.line_no));
          if (!r) throw new ToolError(`Line ${i + 1}: no PO line with ${l.item_code ? `item code ${l.item_code}` : `line number ${l.line_no}`}. Lines: ${rows.map((x) => `${x.line_no} ${x.item_code || x.description}`).join("; ")}.`);
          return { line_key: r.line_key, quantity: num(l.quantity, `Line ${i + 1} quantity`), condition_note: l.condition_note || null };
        });
      }
      const today = await rpc(ctx, "company_today");
      const r = await rpc(ctx, "record_goods_receipt", { p_client_key: crypto.randomUUID(), p_po: s.id, p_kind: a.kind || "receipt",
        p_received_on: a.received_on || today, p_delivery_ref: a.delivery_ref || null, p_notes: a.notes || null, p_reason: a.reason || null, p_lines: lines });
      return `${r.grn_number} recorded on ${s.po_number}. Status is now ${(await findPo(ctx, a.po_number)).status.replace(/_/g, " ")}.`;
    },
  },
  {
    name: "list_invoices", title: "List vendor invoices",
    description: "Vendor invoices and credit notes, with status (on_hold, approved, rejected, voided), totals, retainage and any match exceptions.",
    inputSchema: obj({
      status: str("Only this status", { enum: ["on_hold", "approved", "rejected", "voided"] }),
      po_number: str("Only this PO"),
      limit: { type: "integer", minimum: 1, maximum: 100 },
    }), annotations: READ,
    run: async (ctx, a) => {
      let p = "vendor_invoices?select=number,kind,vendor_ref,status,invoice_date,due_date,total,retainage_amount,payable_amount,exceptions,decision_reason,purchase_orders(po_number),vendors(name)";
      if (a.status) p += `&status=eq.${enc(a.status)}`;
      if (a.po_number) p += `&po_id=eq.${(await findPo(ctx, a.po_number)).id}`;
      p += `&order=created_at.desc&limit=${Math.min(Math.max(Number(a.limit) || 50, 1), 100)}`;
      return clean(await get(ctx, p));
    },
  },
  {
    name: "decide_invoice", title: "Release or reject an invoice on hold",
    description: "Release an invoice that is on hold (it becomes payable) or reject it. A reason is required. The person who recorded it can't release it.",
    inputSchema: obj({
      invoice_number: str("Invoice number, for example 26-204-0002-INV01"),
      decision: str("release or reject", { enum: ["release", "reject"] }),
      reason: str("Why"),
    }, ["invoice_number", "decision", "reason"]), annotations: DECIDE,
    run: async (ctx, a) => {
      const inv = await byNumber(ctx, "vendor_invoices", "number", a.invoice_number, "invoice");
      await rpc(ctx, "decide_vendor_invoice", { p_id: inv.id, p_decision: a.decision, p_reason: a.reason });
      return `${inv.number} ${a.decision === "release" ? "released for payment" : "rejected"}.`;
    },
  },
  {
    name: "list_vendors", title: "List vendors",
    description: "Vendors with contact details, payment terms and totals.",
    inputSchema: obj({ query: str("Text in the vendor's name or category"), include_inactive: { type: "boolean" } }), annotations: READ,
    run: async (ctx, a) => {
      let p = "vendor_summary?select=vendor_code,name,category,contact_name,phone,email,payment_terms,is_active,po_count,committed_amount,invoiced_amount,paid_amount";
      if (!a.include_inactive) p += "&is_active=eq.true";
      if (a.query) { const t = like(a.query); p += `&or=(name.ilike.${t},category.ilike.${t})`; }
      return clean(await get(ctx, `${p}&order=name`));
    },
  },
  {
    name: "run_report", title: "Run a report",
    description: "Reports: projects (cost position of every job), vendors (spend by vendor, optionally for one job), ap_aging (open payables by age), payments (payments in a date range).",
    inputSchema: obj({
      report: str("Which report", { enum: ["projects", "vendors", "ap_aging", "payments"] }),
      job_number: str("For vendors: only this job"),
      from: str("For payments: start date YYYY-MM-DD"),
      to: str("For payments: end date YYYY-MM-DD"),
    }, ["report"]), annotations: READ,
    run: async (ctx, a) => {
      if (a.report === "projects") return clean(await rpc(ctx, "report_projects"));
      if (a.report === "ap_aging") return clean(await rpc(ctx, "report_ap_aging"));
      if (a.report === "vendors") return clean(await rpc(ctx, "report_vendors", { p_project: a.job_number ? (await findProject(ctx, a.job_number)).id : null }));
      const today = await rpc(ctx, "company_today");
      return clean(await rpc(ctx, "report_payments", { p_from: a.from || `${today.slice(0, 4)}-01-01`, p_to: a.to || today, p_vendor: null }));
    },
  },
  {
    name: "list_notifications", title: "My notifications",
    description: "The user's recent notifications in the app.",
    inputSchema: obj({ unread_only: { type: "boolean" }, limit: { type: "integer", minimum: 1, maximum: 100 } }), annotations: READ,
    run: async (ctx, a) => clean(await get(ctx, `notifications?select=title,body,is_read,created_at${a.unread_only ? "&is_read=eq.false" : ""}&order=created_at.desc&limit=${Math.min(Math.max(Number(a.limit) || 20, 1), 100)}`)),
  },
];
