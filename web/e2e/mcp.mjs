// Claude connector (supabase/functions/mcp) test: the MCP protocol, the sign-in challenge,
// and every tool, run as real seeded users against the local database. The app's own rules
// must still hold: a requester can't approve their own PO, an inactive user sees nothing.
import { execFileSync } from "node:child_process";

const BASE = "http://localhost:4173", MCP = BASE + "/functions/v1/mcp", PW = "test-password-123";
const step = (s) => console.log("STEP", s);
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const token = async (email) => (await (await fetch(BASE + "/auth/v1/token?grant_type=password", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PW }) })).json()).access_token;
let n = 0;
const post = (tok, body) => fetch(MCP, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream",
  ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) });
const rpc = async (tok, method, params) => { const r = await post(tok, { jsonrpc: "2.0", id: ++n, method, params }); return r.json(); };
const tool = async (tok, name, args = {}) => {
  const r = await rpc(tok, "tools/call", { name, arguments: args });
  must(!r.error, `${name}: protocol error ${JSON.stringify(r.error)}`);
  const text = r.result.content[0].text;
  let data = text; try { data = JSON.parse(text); } catch { /* plain sentence */ }
  return { error: !!r.result.isError, text, data };
};
const ok = async (tok, name, args) => { const r = await tool(tok, name, args); must(!r.error, `${name} failed: ${r.text}`); return r; };
const refused = async (tok, name, args, why) => { const r = await tool(tok, name, args); must(r.error, `${name} should have been refused (${why}): ${r.text}`); return r.text; };

// A user who signed up but was never activated, made here so the browser walkthrough can't change it.
execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "mca_e2e"], { env: { ...process.env, PGUSER: "postgres" },
  input: "insert into auth.users (id, email, raw_user_meta_data) values ('00000000-0000-0000-0000-0000000000a9','idle@example.test','{\"full_name\":\"Ida Idle\"}') on conflict do nothing;" });

// Discovery and the sign-in challenge.
const meta = await (await fetch(MCP + "/.well-known/oauth-protected-resource")).json();
must(meta.resource === MCP && meta.authorization_servers[0] === BASE + "/auth/v1", "protected resource metadata: " + JSON.stringify(meta));
const anon = await post(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
must(anon.status === 401 && /resource_metadata=".*oauth-protected-resource"/.test(anon.headers.get("www-authenticate")), "no token must get a 401 challenge");
must((await post("not-a-token", { jsonrpc: "2.0", id: 1, method: "ping" })).status === 401, "a bad token must get a 401");
must((await fetch(MCP, { method: "GET" })).status === 405, "GET must be refused");
step("connector: discovery and sign-in challenge");

const coord = await token("coord@example.test"), pm = await token("pm@example.test"), proc = await token("proc@example.test"), fresh = await token("idle@example.test");
const init = await rpc(coord, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
must(init.result.protocolVersion === "2025-06-18" && init.result.capabilities.tools && init.result.instructions, "initialize: " + JSON.stringify(init));
must((await post(coord, { jsonrpc: "2.0", method: "notifications/initialized" })).status === 202, "a notification must get 202");
const list = (await rpc(coord, "tools/list")).result.tools;
must(list.length === 16 && list.every((t) => t.description && t.inputSchema?.type === "object" && t.annotations), "tools/list: " + list.length);
must((await rpc(coord, "nope")).error?.code === -32601, "unknown method must be -32601");
must((await rpc(coord, "tools/call", { name: "nope" })).error?.code === -32602, "unknown tool must be -32602");
const batch = await (await post(coord, [{ jsonrpc: "2.0", id: 91, method: "ping" }, { jsonrpc: "2.0", id: 92, method: "ping" }])).json();
must(Array.isArray(batch) && batch.length === 2, "batch");
step("connector: protocol");

// Read tools.
const me = (await ok(coord, "whoami")).data;
must(me.name === "Casey Coordinator" && me.roles.includes("project_coordinator"), "whoami: " + JSON.stringify(me));
const projects = (await ok(coord, "list_projects")).data;
must(projects.some((p) => p.job_number === "24-117"), "coordinator should see 24-117");
const budget = (await ok(pm, "project_budget", { job_number: "24-117" })).data;
must(budget.project.job_number === "24-117" && Array.isArray(budget.cost_codes), "project_budget");
must((await ok(coord, "list_vendors", { query: "rebar" })).data.length === 1, "list_vendors query");
for (const report of ["projects", "vendors", "ap_aging", "payments"]) await ok(proc, "run_report", { report });
await ok(pm, "list_invoices"); await ok(pm, "list_notifications", { unread_only: true });
must((await ok(fresh, "whoami")).data.active === false, "an unactivated user should be inactive");
const blind = await tool(fresh, "search_purchase_orders", {});
must(blind.error || (Array.isArray(blind.data) && blind.data.length === 0), "an inactive user must see no POs: " + blind.text);
step("connector: read tools, inactive user sees nothing");

// Create, submit, approve, issue, receive: the whole PO path through Claude.
must((await refused(coord, "create_purchase_order", { job_number: "24-117", vendor: "Pacific", description: "x", lines: [{ description: "a", quantity: 1, unit: "EA", unit_price: 1, cost_code: "99" }] }, "bad cost code")).includes("no cost code"), "bad cost code message");
const made = await ok(coord, "create_purchase_order", {
  job_number: "24-117", vendor: "Pacific Pool Supply", description: "Pump room equipment from Claude", required_date: "2027-03-01", reason: "Pump room rough-in",
  lines: [{ description: "Variable speed pump 5 HP", item_code: "VSP-5", quantity: 2, unit: "EA", unit_price: 1450, cost_code: "Equipment" },
          { description: "Cartridge filter", item_code: "CF-420", quantity: 1, unit: "EA", unit_price: 980, cost_code: "09" }],
  freight: 120, submit: true,
});
const poNo = made.text.match(/^\S*24-117-\d{4}/)?.[0];
const shortNo = poNo?.match(/24-117-\d{4}/)[0];
must(poNo && /under review/.test(made.text), "create_purchase_order: " + made.text);
const got = (await ok(coord, "get_purchase_order", { po_number: shortNo })).data;
must(got.po.po_number === poNo, "lookup without the company prefix");
must(got.lines.length === 2 && got.po.current_amount === 4000 && got.approvals.length >= 2, "get_purchase_order: " + JSON.stringify(got.po) + " " + got.approvals.length);
must((await refused(coord, "decide_purchase_order", { po_number: poNo, decision: "approve" }, "requester can't approve")).length > 0, "self approval");
must((await ok(pm, "my_approvals")).text.includes(poNo), "PO should be in the PM's queue");
must((await refused(pm, "decide_purchase_order", { po_number: poNo, decision: "reject" }, "reject needs a comment")).length > 0, "reject without comment");
must(/approve recorded/.test((await ok(pm, "decide_purchase_order", { po_number: poNo, decision: "approve" })).text), "PM approval");
must(/approved/.test((await ok(proc, "decide_purchase_order", { po_number: poNo, decision: "approve" })).text), "procurement approval");
must((await ok(proc, "get_purchase_order", { po_number: poNo })).data.can.includes("issue"), "procurement should be able to issue");
await ok(proc, "issue_purchase_order", { po_number: poNo });
const part = await ok(pm, "receive_goods", { po_number: poNo, lines: [{ item_code: "VSP-5", quantity: 1 }], delivery_ref: "DS-1" });
must(/partially received/.test(part.text), "partial receipt: " + part.text);
must(/ received/.test((await ok(pm, "receive_goods", { po_number: poNo, everything_remaining: true })).text), "receive the rest");
must((await refused(pm, "receive_goods", { po_number: poNo, everything_remaining: true }, "nothing left")).includes("Nothing is left"), "nothing left message");
const found = (await ok(pm, "search_purchase_orders", { query: "pump room", status: "received" })).data;
must(found.length === 1 && found[0].po_number === poNo && found[0].received_amount === 3880, "search: " + JSON.stringify(found));
step("connector: create, approve, issue and receive a PO as different users");
