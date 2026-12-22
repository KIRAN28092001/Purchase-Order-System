// Browser walkthrough of the main PO flow against the local e2e server. Fake users only.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const BASE = "http://localhost:4173";
const PW = "test-password-123";
const SHOTS = process.env.SHOTS || "shots";
const out = (n) => `${SHOTS}/${n}.png`;
const errors = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Pacific/Honolulu", reducedMotion: process.env.REDUCED ? "reduce" : "no-preference" });
const page = await ctx.newPage();
// Screenshots wait for any screen transition to finish, so they show the settled screen.
const rawShot = page.screenshot.bind(page);
page.screenshot = async (o) => {
  await page.waitForFunction(() => !document.documentElement.dataset.vt, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(800);
  if (process.env.AXE) await axeCheck(page, o?.path);
  return rawShot(o);
};
// Optional accessibility scan (set AXE to the path of axe.min.js): runs axe on every
// screen the walkthrough photographs and prints a summary at the end.
const axeSeen = new Map();
async function axeCheck(pg, label) {
  const fs = await import("node:fs");
  // Evaluated through the browser's debugging protocol, which the page's security policy
  // doesn't apply to (it rightly refuses injected script tags).
  if (!(await pg.evaluate(() => Boolean(window.axe)))) await pg.evaluate(fs.readFileSync(process.env.AXE, "utf8") + ";0");
  const res = await pg.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"], runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations
    .map((v) => ({ id: v.id, impact: v.impact, help: v.help, n: v.nodes.length, where: v.nodes.slice(0, 3).map((x) => x.target.join(" ")) }))).catch((e) => [{ id: "axe-error", help: String(e), n: 0, where: [] }]);
  for (const v of res) { const k = v.id; const e = axeSeen.get(k) || { ...v, screens: [] }; e.screens.push(String(label || "").split("/").pop()); axeSeen.set(k, e); }
}
process.on("exit", () => { if (process.env.AXE) console.log("AXE", JSON.stringify([...axeSeen.values()], null, 1)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });

const field = (scope, label) => scope.locator(".f").filter({ has: page.locator(`label:text-matches("^${label}", "i")`) }).first();
async function login(email) {
  await page.goto(BASE + "/");
  // Wait until the page shows either the sign-in form or a signed-in header before deciding.
  await page.waitForSelector("#em, .avatar");
  if (await page.locator(".avatar").count()) await logout();
  await page.fill("#em", email); await page.fill("#pw", PW);
  await page.click("button:has-text('Sign in')");
  await page.waitForSelector(".side");
}
async function logout() {
  await page.click(".avatar"); await page.click("text=Sign out"); await page.waitForSelector("#em");
}
const step = (s) => console.log("STEP", s);

// bad password
await page.goto(BASE + "/");
await page.fill("#em", "pm@example.test"); await page.fill("#pw", "wrong");
await page.click("button:has-text('Sign in')");
await page.waitForSelector("text=Email or password is wrong.");
step("bad password rejected");

// inactive user
await page.fill("#pw", PW); await page.fill("#em", "new@example.test");
await page.click("button:has-text('Sign in')");
await page.waitForSelector("text=Waiting for approval");
await page.screenshot({ path: out("01-pending") });
await page.click("text=Sign out"); await page.waitForSelector("#em");
step("inactive user sees waiting screen");

// PM drafts a budget for 24-117, can't lock it; VP locks it
async function openProject(job) {
  await page.click("a[href='/projects']"); await page.click(`a:has-text('${job}')`); await page.waitForSelector("text=Contract value");
}
await login("pm@example.test");
await openProject("24-117");
await page.waitForSelector("text=No budget yet");
await page.click("button:has-text('Set budget')");
await page.fill(".modal input[aria-label='01 budget']", "10000");
await page.fill(".modal input[aria-label='08 budget']", "2,500.5");
await page.screenshot({ path: out("02a-budget-draft") });
await page.click(".modal button:has-text('Save draft')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector("text=Draft budget.");
if (await page.locator("button:has-text('Lock budget')").count()) throw new Error("PM sees Lock budget");
const draftTotal = await page.locator(".t tfoot td").nth(1).innerText();
if (draftTotal !== "$12,501") throw new Error("draft budget total " + draftTotal);
await login("vp@example.test");
await openProject("24-117");
await page.click("button:has-text('Lock budget')");
await page.click(".modal button:has-text('Lock at $12,501')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector("text=Changes go through budget adjustments.");
if (await page.locator("button:has-text('Edit draft')").count()) throw new Error("draft still editable after lock");
step("PM drafted the budget, VP locked it");

// coordinator creates and submits a PO
await login("coord@example.test");
await page.screenshot({ path: out("02-dashboard-coord") });
await page.click("text=New PO");
await page.waitForSelector("text=New purchase order");
await field(page, "Project").locator("select").selectOption({ label: "24-117 · Kapolei Community Pool" });
await field(page, "Vendor").locator("select").selectOption({ label: "Pacific Pool Supply" });
await field(page, "Description").locator("input").fill("Main pool filtration equipment");
const l1 = page.locator(".li").nth(0);
await field(l1, "Description").locator("input").fill("Sand filter, 48 in");
await field(l1, "Cost code").locator("select").selectOption({ index: 1 });
await field(l1, "Qty").locator("input").fill("2");
await field(l1, "Unit price").locator("input").fill("2450.50");
await field(l1, "Tax %").locator("input").fill("4.712");
await page.click("button:has-text('Add line')");
const l2 = page.locator(".li").nth(1);
await field(l2, "Description").locator("input").fill("Variable speed pump");
await field(l2, "Cost code").locator("select").selectOption({ index: 1 });
await field(l2, "Qty").locator("input").fill("1.5");
await field(l2, "Unit price").locator("input").fill("1999.99");
await field(l2, "Disc %").locator("input").fill("5");
await field(page, "Freight").locator("input").fill("185");
await page.screenshot({ path: out("03-po-form"), fullPage: true });
const previewTotal = await page.locator(".sum .tot .num").innerText();
// freight without cost code must be refused before saving
await page.click("button:has-text('Save and submit')");
await page.waitForSelector("text=Choose a cost code for freight.");
await field(page, "Freight cost code").locator("select").selectOption({ index: 1 });
await page.click("button:has-text('Save and submit')");
await page.waitForURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
await page.waitForSelector("h1.num");
const poNo = await page.locator("h1.num").innerText();
const dbTotal = await page.locator(".sum .tot .num").innerText();
console.log("PO", poNo, "preview", previewTotal, "db", dbTotal);
if (previewTotal !== dbTotal) throw new Error("preview total differs from database total");
await page.screenshot({ path: out("04-po-submitted"), fullPage: true });
// coordinator can't approve own
if (await page.locator("button:has-text('Approve')").count()) throw new Error("coordinator sees Approve");
if (await page.locator("h2:has-text('Budget check')").count()) throw new Error("coordinator sees the budget check");
step("coordinator created and submitted " + poNo);

// PM approves L1
await login("pm@example.test");
await page.waitForSelector("text=Waiting for your approval");
await page.screenshot({ path: out("05-dashboard-pm") });
await page.click(`a:has-text("${poNo}")`);
await page.waitForSelector("h2:has-text('Budget check')");
await page.waitForSelector("text=Within budget");
await page.screenshot({ path: out("05a-po-budget-check"), fullPage: true });
await page.click("button:has-text('Approve')");
await page.click(".modal button:has-text('Approve')");
await page.waitForSelector("text=Approved", { state: "attached" });
await page.waitForSelector(".modal", { state: "detached" });
step("PM approved level 1");

// procurement manager: reject without reason is blocked, then approves L2
await login("proc@example.test");
await page.click("a[href='/approvals']");
await page.click(`a:has-text("${poNo}")`);
await page.click("button:has-text('Reject')");
if (!(await page.locator(".modal button:has-text('Reject')").isDisabled())) throw new Error("reject without reason allowed");
await page.click(".modal button:has-text('Cancel')");
await page.click("button:has-text('Approve')");
await page.click(".modal button:has-text('Approve')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector("button:has-text('Mark as issued')");
const committed = await page.locator(".strip > div").nth(1).locator(".v .sr").innerText();
console.log("committed after approval", committed);
if (committed !== dbTotal) throw new Error("committed should equal approved total");
await page.click("button:has-text('Mark as issued')");
await page.click(".modal button:has-text('Mark as issued')");
await page.waitForSelector(".modal", { state: "detached" });
await page.screenshot({ path: out("06-po-issued"), fullPage: true });
step("procurement approved and issued");

// coordinator receives part of the order, hits the over-receipt guard, then returns one
await login("coord@example.test");
await page.click("a[href='/receiving']");
await page.waitForSelector("text=Waiting for delivery");
await page.screenshot({ path: out("06b-receiving-page") });
await page.locator("tr", { hasText: poNo }).locator("a:has-text('Receive')").click();
await page.waitForSelector(".modal >> text=Receive goods on");
await page.fill(".modal input[aria-label='Line 1 quantity']", "5");
await page.click(".modal button:has-text('Record receipt')");
await page.waitForSelector(".modal .err:has-text('over-received')");
await page.fill(".modal input[aria-label='Line 1 quantity']", "1");
await page.fill(".modal input[aria-label='Line 2 quantity']", "1.5");
await page.fill(".modal input[aria-label='Line 2 condition']", "Box dented, pump fine");
await page.screenshot({ path: out("06c-receive-modal") });
await page.click(".modal button:has-text('Record receipt')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector(`.list .t1:has-text("${poNo}-R01")`);
if (!(await page.locator(".b:has-text('Partially Received')").count())) throw new Error("status should be partially received");
await page.click("button:has-text('Record return')");
await page.fill(".modal input[aria-label='Line 2 quantity']", "0.5");
if (!(await page.locator(".modal button:has-text('Record return')").isEnabled())) throw new Error("return button disabled");
await page.click(".modal button:has-text('Record return')");
await page.waitForSelector(".modal .err:has-text('reason')");
await page.fill(".modal input[placeholder^='Damaged']", "Half a case was the wrong model");
await page.click(".modal button:has-text('Record return')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector(`.list .t1:has-text("${poNo}-RT01")`);
const recv = await page.locator(".strip > div").nth(3).locator(".v .sr").innerText();
console.log("received value after receipt and return", recv);
if (recv !== "$4,465.96") throw new Error("received value should be $4,465.96, got " + recv);
await page.screenshot({ path: out("06d-po-receiving"), fullPage: true });
step("coordinator received part, over-receipt blocked, return recorded");

// accounting records a matched invoice, then one that bills goods not yet received
await login("acct@example.test");
await page.click("a[href='/invoices']"); await page.waitForSelector("text=No invoices yet");
await page.click("a[href='/purchase-orders']"); await page.click(`a:has-text("${poNo}")`);
await page.click("button:has-text('Record invoice')");
await page.fill(".modal input[maxlength='60']", "PPS-5521");
await page.click(".modal button:has-text('Fill received, not yet billed')");
const invPreview = await page.locator(".modal .mf .num").innerText();
console.log("invoice preview", invPreview);
if (invPreview !== "Total $4,465.96") throw new Error("invoice preview should match received value");
if (await page.locator(".modal .callout.amber").count()) throw new Error("clean invoice warns");
await page.screenshot({ path: out("06e-invoice-modal") });
await page.click(".modal button:has-text('Record invoice')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector(`li:has-text("${poNo}-INV01") >> text=Approved`);
await page.click("button:has-text('Record invoice')");
await page.fill(".modal input[maxlength='60']", "PPS-5521");
await page.fill(".modal input[aria-label='Line 1 quantity']", "1");
await page.waitForSelector(".modal .callout.amber:has-text('This will go on hold')");
await page.click(".modal button:has-text('Record invoice')");
await page.waitForSelector(".modal .err:has-text('already has invoice PPS-5521')");
await page.fill(".modal input[maxlength='60']", "PPS-5522");
await page.click(".modal button:has-text('Record invoice')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector(`li:has-text("${poNo}-INV02") >> text=On Hold`);
await page.waitForSelector("text=Line 1 bills 1, but 1 received and 1 already billed");
if (await page.locator(`li:has-text("${poNo}-INV02") button:has-text('Release')`).count()) throw new Error("recorder can release own invoice");
const invoiced = await page.locator(".strip > div").nth(4).locator(".v .sr").innerText();
console.log("invoiced", invoiced);
if (invoiced !== "$7,031.93") throw new Error("invoiced should be $7,031.93, got " + invoiced);
await page.screenshot({ path: out("06f-po-invoices"), fullPage: true });
step("accounting recorded INV01 (matched) and INV02 (on hold)");

// admin releases the held invoice
await login("admin@example.test");
await page.click("a[href='/invoices']"); await page.waitForSelector(`text=${poNo}-INV02`);
await page.screenshot({ path: out("06g-invoices-page") });
await page.click(`a:has-text("${poNo}-INV02")`);
await page.locator(`li:has-text("${poNo}-INV02")`).locator("button:has-text('Release')").click();
await page.fill(".modal textarea", "Second filter delivered Friday, confirmed by PM");
await page.click(".modal button:has-text('Release')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector("text=Released by Alex Admin");
step("admin released INV02");

// accounting can't pay invoices it recorded; admin pays both by check
await login("acct@example.test");
await page.click("a[href='/payments']"); await page.click("button:has-text('Record payment')");
await page.waitForSelector(".modal >> text=You recorded it");
await page.click(".modal button:has-text('Cancel')");
await login("admin@example.test");
await page.click("a[href='/payments']"); await page.waitForSelector("text=No payments yet");
await page.click("button:has-text('Record payment')");
await page.click(".modal button:has-text('Pay everything open, use credits')");
const payAmt = await page.locator(".modal .mf .num").innerText();
console.log("payment", payAmt);
if (payAmt !== "Amount paid $7,031.93") throw new Error("payment should cover both invoices");
await page.click(".modal button:has-text('Record payment')");
await page.waitForSelector(".modal .err:has-text('check number')");
await field(page.locator(".modal"), "Check number").locator("input").fill("5001");
await page.screenshot({ path: out("06h-payment-modal") });
await page.click(".modal button:has-text('Record payment')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector("a:has-text('PAY-')");
await page.screenshot({ path: out("06i-payments-page") });
await page.click("a[href='/purchase-orders']"); await page.click(`a:has-text("${poNo}")`);
await page.waitForSelector(`li:has-text("${poNo}-INV01") >> text=Paid`);
const paid = await page.locator(".strip > div").nth(5).locator(".v .sr").innerText();
console.log("paid", paid);
if (paid !== "$7,031.93") throw new Error("PO paid should be $7,031.93, got " + paid);
if (await page.locator(`li:has-text("${poNo}-INV01") button:has-text('Void')`).count()) throw new Error("paid invoice can be voided");
step("admin paid both invoices by check");

// Reconciliation: the four figures for the PO and the vendor ledger check
await page.click("a[href='/reconciliation']");
await page.waitForSelector("h1:has-text('Reconciliation')");
const openItems = await page.locator(".kpi").nth(0).locator(".v .sr").innerText(); // the exact value; the visible figure rolls up to it
console.log("open reconciliation items", openItems);
await page.screenshot({ path: out("06j-reconciliation"), fullPage: true });
await page.click("button[role='tab']:has-text('Purchase orders')");
const reconRow = page.locator("tr", { hasText: poNo });
const reconPaid = await reconRow.locator("td[data-l='Paid']").innerText();
if (reconPaid !== "$7,031.93") throw new Error("reconciliation paid " + reconPaid);
await page.screenshot({ path: out("06k-reconciliation-pos"), fullPage: true });
await page.click("button[role='tab']:has-text('Vendor balances')");
await page.waitForSelector("text=Balanced");
if (await page.locator("text=Off by").count()) throw new Error("vendor ledger is off");
await page.screenshot({ path: out("06l-reconciliation-vendors") });
step("reconciliation shows the PO paid and the vendor ledger balanced");

// Documents: company details, the stored PO PDF, attaching a file and refusing a fake one
await page.click("a[href='/settings']"); await page.click("a:has-text('Company')");
await field(page, "Phone").locator("input").fill("808-555-0100");
await page.fill("textarea[placeholder='Printed at the end of every PO PDF']", "Deliver to site between 7 am and 3 pm.");
await page.click("button:has-text('Save')"); await page.waitForSelector("text=Company details saved");
await page.click("a[href='/purchase-orders']"); await page.click(`a:has-text("${poNo}")`);
await page.waitForSelector("h2:has-text('Documents')");
// Headless Chromium downloads a PDF rather than showing it, so watch for the signed file request.
const [signed] = await Promise.all([
  ctx.waitForEvent("request", { predicate: (r) => r.method() === "GET" && r.url().includes("/storage/v1/object/sign/"), timeout: 30000 }),
  page.click("button:has-text('PO PDF')")]);
const pdfHead = await (await fetch(signed.url())).arrayBuffer();
if (new TextDecoder().decode(pdfHead.slice(0, 5)) !== "%PDF-") throw new Error("PO PDF isn't a PDF");
console.log("PO PDF bytes", pdfHead.byteLength);
for (const p of ctx.pages()) if (p !== page) await p.close();
await page.reload(); await page.waitForSelector(".list li:has-text('PO PDF')");
if (await page.locator(".list li:has-text('PO PDF') button:has-text('Remove')").count()) throw new Error("PO PDF can be removed");
const fs = await import("node:fs");
fs.writeFileSync(`${SHOTS}/slip.pdf`, "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
fs.writeFileSync(`${SHOTS}/fake.pdf`, "MZ this is not a pdf");
await page.click("button:has-text('Attach file')");
await page.setInputFiles(".modal input[type=file]", `${SHOTS}/fake.pdf`);
await page.click(".modal button:has-text('Attach')");
await page.waitForSelector(".modal .err:has-text(\"isn't one of those\")");
await page.setInputFiles(".modal input[type=file]", `${SHOTS}/slip.pdf`);
await page.locator(".modal select").first().selectOption({ label: `${poNo}-R01 (receipt)` });
await page.screenshot({ path: out("06m-attach") });
await page.click(".modal button:has-text('Attach')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector(".list li:has-text('slip.pdf'):has-text('Delivery slip')");
await page.screenshot({ path: out("06n-documents"), fullPage: true });
step("PO PDF stored, delivery slip attached, fake PDF refused");

// Reports: the same figures as the PO, a CSV export, and the monthly chart
await page.click("a[href='/reports']"); await page.waitForSelector("table.rpt");
const projRow = page.locator("table.rpt tbody tr", { hasText: "24-117" });
const repPaid = await projRow.locator("td[data-l='Paid']").innerText();
if (repPaid !== "$7,031.93") throw new Error("projects report paid " + repPaid);
await page.screenshot({ path: out("06o-report-projects"), fullPage: true });
const [dl] = await Promise.all([page.waitForEvent("download"), page.click("button:has-text('Export CSV')")]);
const csv = fs.readFileSync(await dl.path(), "utf8");
if (!csv.includes('"24-117"') || !csv.includes("7031.93")) throw new Error("CSV export is missing the project");
console.log("CSV", dl.suggestedFilename(), csv.split("\r\n").length - 1, "rows");
await page.click(".tabs a:has-text('PO register')"); await page.waitForSelector(`table.rpt a:has-text("${poNo}")`);
await page.click(".tabs a:has-text('Payables aging')"); await page.waitForSelector("text=Owed on invoices");
await page.screenshot({ path: out("06p-report-aging"), fullPage: true });
await page.click(".tabs a:has-text('Monthly')"); await page.waitForSelector(".lc-plot svg polyline");
// Hover only once the tab change has finished animating; during a view transition the page underneath doesn't take the pointer.
await page.waitForFunction(() => !document.documentElement.dataset.vt); await page.waitForTimeout(650);
const box = await page.locator(".lc-plot").boundingBox();
await page.mouse.move(box.x + box.width - 30, box.y + 100); await page.waitForSelector(".lc-tip");
const tip = await page.locator(".lc-tip").innerText();
if (!tip.includes("$7,031.93")) throw new Error("monthly tooltip " + tip);
await page.screenshot({ path: out("06q-report-monthly"), fullPage: true });
await page.click(".tabs a:has-text('Cost codes')"); await page.waitForSelector("table.rpt th:has-text('On projects with no budget')");
await page.screenshot({ path: out("06r-report-costcodes"), fullPage: true });
step("reports match the PO, CSV exported, monthly chart drawn");

// Notifications: the full list, a setting that sticks, and mark all read clears the bell
await page.click(".iconbtn[aria-label^='Notifications']"); await page.click(".notif-f a:has-text('See all')");
await page.waitForSelector(".nlist li");
const listed = await page.locator(".nlist li").count();
console.log("notifications listed", listed);
await page.screenshot({ path: out("06s-notifications"), fullPage: true });
await page.click(".tabs a:has-text('Settings')"); await page.waitForSelector(".pref");
if (!(await page.locator("input[aria-label='Approvals in the app']").isDisabled())) throw new Error("approvals can be turned off");
await page.uncheck("input[aria-label='Reconciliation in the app']"); await page.waitForSelector("text=Notifications turned off");
await page.uncheck("input[aria-label='Budgets by email']"); await page.waitForSelector("text=Email turned off");
await page.waitForSelector("h2:has-text('Email sending')");
await page.reload(); await page.waitForSelector(".pref");
if (await page.locator("input[aria-label='Reconciliation in the app']").isChecked()) throw new Error("setting didn't stick");
if (await page.locator("input[aria-label='Budgets by email']").isChecked()) throw new Error("email setting didn't stick");
await page.screenshot({ path: out("06t-notification-settings"), fullPage: true });
await page.click(".tabs a:has-text('Unread')");
await page.click("button:has-text('Mark all read')"); await page.waitForSelector("text=You're all caught up.");
await page.waitForFunction(() => !document.querySelector(".iconbtn[aria-label^='Notifications'] .dot"));
step("notifications listed, a setting saved, all marked read");

// PM starts a revision that raises the amount
await login("pm@example.test");
await page.click("a[href='/purchase-orders']");
await page.click(`a:has-text("${poNo}")`);
await page.click("button:has-text('Start revision')");
await page.fill(".modal textarea", "Owner added a second filter");
await page.click(".modal button:has-text('Start revision')");
await page.waitForURL(/\/edit$/);
await field(page.locator(".li").nth(0), "Qty").locator("input").fill("3");
await page.click("button:has-text('Save and submit')");
await page.waitForURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
await page.waitForSelector("text=Rev 01");
const stillCommitted = await page.locator(".strip > div").nth(1).locator(".v .sr").innerText();
const pending = await page.locator(".strip > div").nth(2).locator(".v .sr").innerText();
console.log("during revision: committed", stillCommitted, "pending", pending);
if (stillCommitted !== dbTotal) throw new Error("commitment changed before revision approval");
await page.screenshot({ path: out("07-revision-review"), fullPage: true });
step("revision submitted; commitment unchanged");

// The project budget shows the committed PO, the revision as pending, and takes an adjustment
await openProject("24-117");
await page.waitForSelector("#sec-budget td[data-l='Budget']"); // the budget table loads after the page
const row01 = page.locator("#sec-budget .t tbody tr", { hasText: "01 " }).first();
const c01 = await row01.locator("td[data-l='Committed']").innerText();
const p01 = await row01.locator("td[data-l='Pending']").innerText();
console.log("budget 01: committed", c01, "pending", p01);
if (c01 !== "$8,167") throw new Error("budget committed " + c01);
if (!p01) throw new Error("revision not shown as pending");
await page.click("button:has-text('Request adjustment')");
await page.locator(".modal select[aria-label='Row 1 cost code']").selectOption({ index: 1 });
await page.fill(".modal input[aria-label='Row 1 change']", "1500");
await page.locator(".modal select[aria-label='Row 2 cost code']").selectOption({ label: "08 Plumbing" });
await page.fill(".modal input[aria-label='Row 2 change']", "-500.50");
await page.fill(".modal textarea", "Second filter added by owner");
await page.screenshot({ path: out("09a-budget-adjustment") });
await page.click(".modal button:has-text('Request adjustment')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector(".list .t1:has-text('24-117-BA01')");
if (await page.locator("li", { hasText: "24-117-BA01" }).locator("button:has-text('Approve')").count()) throw new Error("PM can approve own adjustment");
step("PM requested budget adjustment 24-117-BA01");

// list, projects, vendors, settings
await page.click("a[href='/purchase-orders']"); await page.waitForSelector("table.t");
await page.screenshot({ path: out("08-po-list") });
await page.click("a[href='/projects']"); await page.click("a:has-text('24-117')"); await page.waitForSelector("text=Contract value");
await page.screenshot({ path: out("09-project"), fullPage: true });
await page.click("a[href='/vendors']"); await page.waitForSelector("text=Pacific Pool Supply");
await page.screenshot({ path: out("10-vendors") });
if (await page.locator("a[href='/settings']").count()) throw new Error("PM sees settings");

// VP approves the adjustment
await login("vp@example.test");
await openProject("24-117");
await page.locator("li", { hasText: "24-117-BA01" }).locator("button:has-text('Approve')").click();
await page.click(".modal button:has-text('Approve')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector("text=Approved by Val President");
const b01 = await page.locator(".t tbody tr", { hasText: "01 " }).first().locator("td[data-l='Budget']").innerText();
const tot = await page.locator(".t tfoot td").nth(1).innerText();
console.log("after adjustment: 01 budget", b01, "total", tot);
if (b01 !== "$11,500" || tot !== "$13,500") throw new Error("adjustment not applied");
await page.screenshot({ path: out("09b-budget-after"), fullPage: true });
step("VP approved the adjustment");

// admin activates the new user
await login("admin@example.test");
await page.click("a[href='/settings']");
await page.waitForSelector("text=Nico Newhire");
await page.locator("tr", { hasText: "Nico Newhire" }).locator("button:has-text('Edit')").click();
await page.click(".modal label:has-text('Active. Inactive')");
await page.click(".modal label:has-text('Project Coordinator')");
await page.screenshot({ path: out("11-settings-user") });
await page.click(".modal button:has-text('Save user')");
await page.waitForSelector(".modal", { state: "detached" });
await page.click("a:has-text('Approval rules')"); await page.waitForSelector("text=Approval levels");
await page.screenshot({ path: out("12-settings-rules") });
await page.click("a:has-text('PO numbering')"); await page.waitForSelector("text=PO number format");
await page.click("a:has-text('Cost codes')"); await page.waitForSelector("text=Add cost code");
step("admin settings work");

// mobile
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(BASE + "/"); await page.waitForSelector(".kpi");
await page.screenshot({ path: out("13-mobile-dashboard"), fullPage: true });
await page.click(".mbar a[href='/purchase-orders']"); await page.waitForSelector("table.t");
await page.click(`a:has-text("${poNo}")`); await page.waitForSelector("h1.num");
await page.screenshot({ path: out("14-mobile-po"), fullPage: true });
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
console.log("mobile horizontal overflow px", overflow);
await page.goto(BASE + "/projects"); await page.click("a:has-text('24-117')"); await page.waitForSelector("text=Budget adjustments");
await page.screenshot({ path: out("15-mobile-project"), fullPage: true });
const overflowP = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
await page.goto(BASE + "/invoices"); await page.waitForSelector("text=Open to pay");
await page.screenshot({ path: out("16-mobile-invoices"), fullPage: true });
const overflow3 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
console.log("mobile invoices overflow px", overflow3, "project", overflowP);
await page.goto(BASE + "/reconciliation"); await page.waitForSelector("text=Ready to close");
await page.click("button[role='tab']:has-text('Purchase orders')");
await page.screenshot({ path: out("17-mobile-reconciliation"), fullPage: true });
console.log("mobile reconciliation overflow px", await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth));
await page.goto(BASE + "/reports?r=monthly"); await page.waitForSelector(".lc-plot svg");
await page.screenshot({ path: out("18-mobile-reports"), fullPage: true });
console.log("mobile reports overflow px", await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth));
await page.goto(BASE + "/notifications?tab=settings"); await page.waitForSelector(".pref");
await page.screenshot({ path: out("19-mobile-notifications"), fullPage: true });
console.log("mobile notifications overflow px", await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth));
const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
console.log("mobile project overflow px", overflow2);

// Hardening: the page carries its own security policy and won't run inside another site's frame.
await page.goto(BASE + "/"); await page.waitForSelector(".avatar");
const policy = await page.locator("meta[http-equiv='Content-Security-Policy']").getAttribute("content");
if (!policy || !policy.includes("script-src 'self'") || !policy.includes("object-src 'none'")) throw new Error("no security policy: " + policy);
const framer = await ctx.newPage();
await framer.setContent(`<iframe src="${BASE}/" width="800" height="400"></iframe>`);
const frame = await (await framer.waitForSelector("iframe")).contentFrame();
await frame.waitForSelector("text=Open MCA Procurement in its own window");
if (await frame.locator(".side, #em").count()) throw new Error("the app ran inside a frame");
await framer.close();
step("security policy present, framing refused");

// Notification emails: the queued copies go out through the fake mailbox, once, with app links.
const kick = (secret) => fetch(BASE + "/functions/v1/send-emails", { method: "POST", headers: { "x-cron-secret": secret } });
if ((await kick("wrong")).status !== 401) throw new Error("send-emails accepted a wrong secret");
let mailed = 0;
for (let i = 0; i < 20; i++) { const r = await (await kick("e2e-cron-secret")).json(); mailed += r.sent; if (r.failed) throw new Error("emails failed"); if (!r.sent) break; }
const outbox = await (await fetch(BASE + "/__test/outbox")).json();
const appr = outbox.find((m) => m.subject === `Approval needed: ${poNo}`);
if (!mailed || outbox.length !== mailed || !appr) throw new Error(`emails: sent ${mailed}, outbox ${outbox.length}`);
if (!appr.text.includes("/purchase-orders/") || !appr.html.includes("Open in MCA Procurement")) throw new Error("email has no link to the PO");
if ((await (await kick("e2e-cron-secret")).json()).sent !== 0) throw new Error("emails sent twice");
console.log("emails sent", mailed, "to", [...new Set(outbox.map((m) => m.to))].length, "people");
step("notification emails sent once, with links");

console.log("ERRORS", errors.length ? errors : "none");
await browser.close();
