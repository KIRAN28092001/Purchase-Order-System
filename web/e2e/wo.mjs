// Work orders, end to end: mark a vendor as a subcontractor, write a work order, have the send
// stopped for missing documents (and the project manager emailed), upload the documents, send
// it, then sign it on the public signing page with no account, and check the signed PDF.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const { chromium } = createRequire(import.meta.url)("playwright");
const { PDFDocument, StandardFonts } = createRequire(import.meta.url)("pdf-lib");
const BASE = "http://localhost:4173";
const PW = "test-password-123";
const SHOTS = process.env.SHOTS || "shots";
const out = (n) => `${SHOTS}/${n}.png`;
const step = (s) => console.log("STEP", s);
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const sql = (q) => execFileSync("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", "mca_e2e", "-c", q],
  { env: { ...process.env, PGUSER: "postgres" } }).toString().trim();
const errors = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Pacific/Honolulu", acceptDownloads: true });
const page = await ctx.newPage();
const axeSeen = new Map();
const rawShot = page.screenshot.bind(page);
page.screenshot = async (o) => {
  await page.waitForFunction(() => !document.documentElement.dataset.vt, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(600);
  if (process.env.AXE) await axeCheck(page, o?.path);
  return rawShot(o);
};
async function axeCheck(pg, label) {
  if (!(await pg.evaluate(() => Boolean(window.axe)))) await pg.evaluate(fs.readFileSync(process.env.AXE, "utf8") + ";0");
  const res = await pg.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"], runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations
    .map((v) => ({ id: v.id, impact: v.impact, help: v.help, n: v.nodes.length, where: v.nodes.slice(0, 3).map((x) => x.target.join(" ")) }))).catch((e) => [{ id: "axe-error", help: String(e), n: 0, where: [] }]);
  for (const v of res) { const e = axeSeen.get(v.id) || { ...v, screens: [] }; e.screens.push(String(label || "").split("/").pop()); axeSeen.set(v.id, e); }
}
process.on("exit", () => { if (process.env.AXE) console.log("AXE wo", JSON.stringify([...axeSeen.values()], null, 1)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/status of 400/.test(m.text())) errors.push("console: " + m.text()); });
const field = (scope, label) => scope.locator(".f").filter({ has: page.locator(`label:text-matches("^${label}", "i")`) }).first();
const kick = async () => { let n = 0; for (let i = 0; i < 10; i++) { const r = await (await fetch(BASE + "/functions/v1/send-emails", { method: "POST", headers: { "x-cron-secret": "e2e-cron-secret" } })).json(); if (r.failed) throw new Error("emails failed"); n += r.sent; if (!r.sent) break; } return n; };
const outbox = async () => (await fetch(BASE + "/__test/outbox")).json();
const before = (await outbox()).length;

async function login(email) {
  await page.goto(BASE + "/");
  await page.waitForSelector("#em, .avatar");
  if (await page.locator(".avatar").count()) { await page.click(".avatar"); await page.click("text=Sign out"); await page.waitForSelector("#em"); }
  await page.fill("#em", email); await page.fill("#pw", PW);
  await page.click("button:has-text('Sign in')");
  await page.waitForSelector(".side");
}

// A project coordinator can write work orders but can't send them, and can't mark subcontractors.
await login("admin@example.test");
await page.click("a[href='/work-orders']"); await page.waitForSelector("h1:has-text('Work orders')");
await page.waitForSelector("text=No work orders yet.");
await page.click("a[href='/vendors']"); await page.waitForSelector("h1:has-text('Vendors')");
await page.click("tr:has-text('Aloha Tile and Stone') a.idlink");
await page.waitForSelector("h1:has-text('Aloha Tile and Stone')");
await page.click("button:has-text('Subcontractor')");
await page.check(".modal input[type=checkbox]");
await field(page.locator(".modal"), "Trade").locator("input").fill("Tile");
await page.click(".modal button:has-text('Save')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector("text=Subcontractor · Tile");
await page.waitForSelector(".card:has-text('Required documents') :text('Not on file')");
await page.screenshot({ path: out("w01-vendor-sub") });
step("vendor marked as a subcontractor, documents shown missing");

// Write the work order, starting from the vendor page.
await page.click("a:has-text('New work order')"); await page.waitForSelector("h1:has-text('New work order')");
await field(page, "Job").locator("select").selectOption({ label: "24-117 · Kapolei Community Pool" });
must(await field(page, "Subcontractor").locator("select").inputValue(), "subcontractor not preset from the vendor page");
await field(page, "Title").locator("input").fill("Waterline tile, main pool");
await field(page, "Scope of work").locator("textarea").fill("Supply and set 6x6 waterline tile around the main pool.\nIncludes setting materials and grout.");
await field(page, "Retainage").locator("input").fill("10");
await field(page, "Signer email").locator("input").fill("Owner@Aloha-Tile.example.test");
await field(page, "Signer name").locator("input").fill("Kai Mahoe");
const line = page.locator(".li").first();
await field(line, "Description").locator("input").fill("Waterline tile, labor and material");
await line.locator("select").selectOption({ index: 1 });
await field(line, "Qty").locator("input").fill("420");
await field(line, "Unit").locator("input").fill("lf");
await field(line, "Unit price").locator("input").fill("38.50");
await page.click("button:has-text('Add line')");
const line2 = page.locator(".li").nth(1);
await field(line2, "Description").locator("input").fill("Mobilization");
await line2.locator("select").selectOption({ index: 1 });
await field(line2, "Unit price").locator("input").fill("750");
await page.waitForSelector(".sum .tot:has-text('$16,920.00')");
// The document the subcontractor signs, a two-page PDF, picked on the form. Sending without one is refused.
const src = await PDFDocument.create();
const f = await src.embedFont(StandardFonts.Helvetica);
for (const t of ["Subcontract agreement, page one", "Subcontract agreement, page two"]) src.addPage([612, 792]).drawText(t, { x: 72, y: 700, size: 16, font: f });
fs.writeFileSync(`${SHOTS}/subcontract.pdf`, await src.save());
fs.writeFileSync(`${SHOTS}/broken.pdf`, "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
await page.click("button:has-text('Save and send for signature')");
await page.waitForSelector(".err:has-text('Add the document to sign')");
must(sql("select count(*) from work_orders") === "0", "saved without a document to sign");
await page.setInputFiles("#wo-sign-file", `${SHOTS}/subcontract.pdf`);
await page.waitForSelector("section:has-text('Document to sign') li:has-text('subcontract.pdf'):has-text('uploads when you save')");
await page.screenshot({ path: out("w02-wo-form"), fullPage: true });
await page.click("button:has-text('Save and send for signature')");
await page.waitForSelector("h1:has-text('WO-24-117-0001')");
await page.waitForSelector(".modal:has-text('Send WO-24-117-0001 for signature'):has-text('subcontract.pdf attached')");
must(sql("select count(*) from documents where category='signing_document' and status='active'") === "1", "the form's PDF wasn't uploaded");
step("work order WO-24-117-0001 saved for $16,920.00 with its document to sign, picked on the form");

// Sending is stopped: no W-9, insurance or license. The project manager is emailed.
await page.click(".modal button:has-text('Send')");
await page.waitForSelector(".modal:has-text(\"wasn't sent\")");
for (const t of ["W-9", "Insurance certificate", "License"]) await page.waitForSelector(`.modal li:has-text('${t}')`);
await page.waitForSelector(".modal:has-text('Pat Manager'):has-text('Val President')");
await page.screenshot({ path: out("w03-send-blocked") });
await page.click(".modal button:has-text('Close')");
must(sql("select status from work_orders where wo_number='WO-24-117-0001'") === "draft", "blocked work order isn't a draft");
must(sql("select count(*) from outbound_emails") === "0", "a blocked send queued a signing email");
// Another PDF can be added on the work order page. A file that isn't a working PDF is refused.
await page.waitForSelector(".card:has-text('Document to sign') a:has-text('subcontract.pdf')");
await page.click("button:has-text('Upload PDF')");
await page.setInputFiles(".modal input[type=file]", `${SHOTS}/broken.pdf`);
await page.click(".modal button:has-text('Attach')");
await page.waitForSelector(".modal .err:has-text('damaged')");
await page.click(".modal button:has-text('Cancel')");
await page.screenshot({ path: out("w02b-doc-to-sign"), fullPage: true });
await kick();
const alerts = (await outbox()).slice(before).filter((m) => /no active documentation/.test(m.subject));
must(alerts.every((m) => m.text.includes("W-9 is missing")) && alerts.map((m) => m.to).sort().join() === "pm@example.test,vp@example.test",
  "the Vice President and PM weren't both emailed: " + alerts.map((m) => m.to));
step("send stopped for missing documents, Vice President and PM emailed");

// Upload the documents on the vendor page. Insurance first with an expired date: still blocked.
fs.writeFileSync(`${SHOTS}/doc.pdf`, "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
await page.click("a:has-text('Aloha Tile and Stone')"); await page.waitForSelector("h1:has-text('Aloha Tile and Stone')");
async function attach(kind, expires) {
  await page.click("button:has-text('Attach file')");
  await page.setInputFiles(".modal input[type=file]", `${SHOTS}/doc.pdf`);
  await field(page.locator(".modal"), "Kind").locator("select").selectOption({ label: kind });
  if (expires) await field(page.locator(".modal"), "Expires on").locator("input").fill(expires);
  await field(page.locator(".modal"), "Title").locator("input").fill(kind);
  await page.click(".modal button:has-text('Attach')");
  await page.waitForSelector(".modal", { state: "detached" });
}
await attach("W-9");
await attach("Insurance certificate", "2020-01-31");
await attach("License", "2031-06-30");
await page.reload(); await page.waitForSelector(".card:has-text('Required documents')");
await page.waitForSelector(".card:has-text('Required documents') li:has-text('Insurance certificate'):has-text('Expired')");
await page.click("tr:has-text('WO-24-117-0001') a"); await page.waitForSelector("h1:has-text('WO-24-117-0001')");
await page.click("button:has-text('Send for signature')");
await page.click(".modal button:has-text('Send')");
await page.waitForSelector(".modal li:has-text('Insurance certificate expired')");
await page.click(".modal button:has-text('Close')");
step("expired insurance still stops the send");

await page.click("a:has-text('Aloha Tile and Stone')"); await page.waitForSelector("h1:has-text('Aloha Tile and Stone')");
await attach("Insurance certificate", "2031-01-31");
await page.reload(); await page.waitForSelector(".card:has-text('Required documents') :text('Ready to send')");
await page.screenshot({ path: out("w04-vendor-ready"), fullPage: true });
await page.click("tr:has-text('WO-24-117-0001') a"); await page.waitForSelector("h1:has-text('WO-24-117-0001')");
const committedBefore = Number(sql("select coalesce(sum(committed_amount),0) from project_budget_position('00000000-0000-0000-0000-0000000000b1')"));
await page.click("button:has-text('Send for signature')");
await page.click(".modal button:has-text('Send')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector(".callout:has-text('Waiting for Kai Mahoe')");
await page.screenshot({ path: out("w05-wo-sent"), fullPage: true });
const committedAfter = Number(sql("select coalesce(sum(committed_amount),0) from project_budget_position('00000000-0000-0000-0000-0000000000b1')"));
must(Math.abs(committedAfter - committedBefore - 16920) < 0.005, `budget committed moved by ${committedAfter - committedBefore}`);
step("sent for signature, $16,920.00 now committed");

// The signer's email, with the private link.
await kick();
const invite = (await outbox()).find((m) => m.subject.startsWith("Work order WO-24-117-0001"));
must(invite && invite.to === "owner@aloha-tile.example.test", "no signing email: " + JSON.stringify(invite));
const link = (invite.text.match(/Review and sign: (\S+)/) || [])[1];
must(link && /\/sign#[0-9a-f]{64}$/.test(link), "signing link looks wrong: " + link);
must(invite.attachments.length === 1 && invite.attachments[0].filename === "subcontract.pdf" && invite.attachments[0].head === "%PDF-",
  "the document to sign wasn't attached: " + JSON.stringify(invite.attachments));
must(/is attached/.test(invite.text), "the email doesn't mention the attachment");
const token = link.split("#")[1];
must(sql("select count(*) from outbound_emails where link_path is not null") === "0", "the link stayed stored after sending");
must(sql(`select count(*) from work_order_signatures where token_hash = encode(sha256(convert_to('${token}','UTF8')),'hex')`) === "1", "token isn't stored hashed");
step("signing email sent, link stored only as a hash");

// The subcontractor, with no account, in a fresh browser.
const sub = await browser.newContext({ viewport: { width: 1100, height: 900 }, timezoneId: "Pacific/Honolulu", acceptDownloads: true });
const sp = await sub.newPage();
sp.on("pageerror", (e) => errors.push("sign pageerror: " + e.message));
sp.on("console", (m) => { if (m.type() === "error" && !/status of 400/.test(m.text())) errors.push("sign console: " + m.text()); });
await sp.goto(BASE + "/sign#" + "0".repeat(64));
await sp.waitForSelector("text=This link can't be opened");
await sp.goto(BASE + "/sign#" + token); await sp.reload();
await sp.waitForSelector("h1:has-text('WO-24-117-0001')");
await sp.waitForSelector("text=Supply and set 6x6 waterline tile");
await sp.waitForSelector(".sum:has-text('$16,920.00')");
await sp.waitForSelector(".signdocs li:has-text('subcontract.pdf')");
const [tab] = await Promise.all([sub.waitForEvent("page"), sp.click(".signdocs button:has-text('Open')")]);
// Headless Chromium has no PDF viewer, so the file arrives as a download there.
const [viewed, saved] = await Promise.all([
  tab.waitForURL(/^blob:/, { timeout: 15000 }).then(() => true, () => false),
  tab.waitForEvent("download", { timeout: 15000 }).then(async (d) => fs.readFileSync(await d.path()).subarray(0, 5).toString() === "%PDF-", () => false),
]);
must(viewed || saved, "the document didn't open: " + tab.url());
await tab.close();
if (await sp.locator(".side, #em").count()) throw new Error("the signing page showed the app or a sign-in form");
// Signing without a signature is refused on the page.
await sp.click("button:has-text('Sign for')");
await sp.waitForSelector(".err:has-text('Draw your signature')");
const pad = await sp.locator("canvas.sigpad").boundingBox();
await sp.mouse.move(pad.x + 30, pad.y + pad.height * 0.6); await sp.mouse.down();
for (let i = 1; i <= 24; i++) await sp.mouse.move(pad.x + 30 + i * 14, pad.y + pad.height * (0.6 + 0.25 * Math.sin(i / 2)));
await sp.mouse.up();
await sp.click("button:has-text('Sign for')");
await sp.waitForSelector(".err:has-text('Tick the box')");
await sp.check(".signform input[type=checkbox]");
const shot = sp.screenshot.bind(sp);
if (process.env.AXE) await axeCheck(sp, "w06-sign-page");
await shot({ path: out("w06-sign-page"), fullPage: true });
await sp.click("button:has-text('Sign for')");
await sp.waitForSelector("text=Signed. Thank you.");
const [dl] = await Promise.all([sp.waitForEvent("download"), sp.click("button:has-text('Download the signed copy')")]);
await dl.saveAs(`${SHOTS}/signed-wo.pdf`);
const pdf = fs.readFileSync(`${SHOTS}/signed-wo.pdf`);
must(pdf.subarray(0, 5).toString() === "%PDF-", "signed copy isn't a PDF");
if (process.env.AXE) await axeCheck(sp, "w07-signed");
await shot({ path: out("w07-signed") });
console.log("signed PDF bytes", pdf.length);
const signedDoc = await PDFDocument.load(pdf);
must(signedDoc.getPageCount() >= 4, "signed PDF should be the 2 uploaded pages, the work order and the record: " + signedDoc.getPageCount());
must(sql("select status from work_orders where wo_number='WO-24-117-0001'") === "signed", "work order isn't signed");
must(sql("select signer_ip::text from work_order_signatures where status='signed'").startsWith("203.0.113.7"), "IP not recorded");
must(sql("select count(*) from documents where category='work_order_pdf' and status='active'") === "1", "signed PDF not stored");
// The link can't be used to sign again.
const again = await fetch(BASE + "/functions/v1/work-order-sign", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ action: "decline", token, reason: "changed my mind" }) });
must(again.status === 400, "a signed work order could be declined: " + again.status);
step("signed on the public page, PDF stored and downloaded, link can't be reused");

// Back in the app: signed status, the stored PDF, the signed copy and the PM's email.
await kick();
const box = await outbox();
const copyMail = box.find((m) => m.subject === "Signed copy of work order WO-24-117-0001" && m.to === "owner@aloha-tile.example.test");
must(copyMail, "no signed copy email");
must(copyMail.attachments.length === 1 && copyMail.attachments[0].filename === "WO-24-117-0001-signed.pdf", "signed copy not attached: " + JSON.stringify(copyMail.attachments));
must(box.some((m) => /signed WO-24-117-0001/.test(m.subject) && m.to === "pm@example.test"), "PM wasn't told it was signed");
await page.reload(); await page.waitForSelector("h1:has-text('WO-24-117-0001')");
await page.waitForSelector(".ph .b:has-text('Signed')");
await page.waitForSelector(".list li:has-text('Signed work order')");
if (await page.locator(".list li:has-text('Signed work order') button:has-text('Remove')").count()) throw new Error("signed PDF can be removed");
await page.waitForSelector("text=from 203.0.113.7");
await page.screenshot({ path: out("w08-wo-signed"), fullPage: true });
await page.click("button:has-text('Mark complete')"); await page.click(".modal button:has-text('Mark complete')");
await page.waitForSelector(".ph .b:has-text('Completed')");
step("signed work order shown in the app, then completed");

// The list, the project page and the Settings terms box.
await page.click("a[href='/work-orders']"); await page.waitForSelector("tr:has-text('WO-24-117-0001'):has-text('Completed')");
await page.screenshot({ path: out("w09-wo-list") });
await page.goto(BASE + "/projects/00000000-0000-0000-0000-0000000000b1"); await page.waitForSelector("#sec-wos tr:has-text('WO-24-117-0001')");
await page.goto(BASE + "/settings?tab=company"); await page.waitForSelector("text=Work order terms and conditions");
step("list, project page and settings show work orders");

// Inviting a colleague from Settings, Users. They follow the emailed link, choose a password
// and are in with the role picked for them.
await page.goto(BASE + "/settings?tab=users"); await page.waitForSelector("button:has-text('Invite people')");
await page.click("button:has-text('Invite people')");
const im = page.locator(".modal");
await field(im, "Email").locator("input").fill("pm@example.test");
await field(im, "Full name").locator("input").fill("Pat Again");
await im.locator("label.check:has-text('Viewer') input").check();
await im.locator("button:has-text('Send invitation')").click();
await im.locator(".err:has-text('already has an account')").waitFor();
await field(im, "Email").locator("input").fill("Nia.Kealoha@Example.test");
await field(im, "Full name").locator("input").fill("Nia Kealoha");
await field(im, "Job title").locator("input").fill("Project engineer");
await im.locator("label.check:has-text('Viewer') input").uncheck();
await im.locator("label.check:has-text('Project Coordinator') input").check();
await page.screenshot({ path: out("w10-invite-form") });
await im.locator("button:has-text('Send invitation')").click();
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector(".card:has-text('Invited') tr:has-text('nia.kealoha@example.test'):has-text('Project Coordinator')");
await page.screenshot({ path: out("w11-invited"), fullPage: true });
const inv = (await outbox()).find((m) => m.invite && m.to === "nia.kealoha@example.test");
must(inv, "no invitation email");
must(inv.redirect_to === "https://kiran28092001.github.io/Purchase-Order-System/", "invitation lands somewhere else: " + inv.redirect_to);
must(sql("select is_active from profiles where email='nia.kealoha@example.test'") === "f", "invited account is active before approval");
step("invited a colleague, existing account refused");

const nc = await browser.newContext({ viewport: { width: 1280, height: 860 }, timezoneId: "Pacific/Honolulu" });
const np = await nc.newPage();
np.on("pageerror", (e) => errors.push("invite pageerror: " + e.message));
np.on("console", (m) => { if (m.type() === "error" && !/status of 400/.test(m.text())) errors.push("invite console: " + m.text()); });
await np.goto(inv.text.match(/accept: (\S+)/)[1]);
await np.waitForSelector("h1:has-text('Choose your password')");
await np.waitForSelector("text=nia.kealoha@example.test");
if (process.env.AXE) await axeCheck(np, "w12-choose-password");
await np.screenshot({ path: out("w12-choose-password") });
await np.fill("#np", "short"); await np.fill("#np2", "short"); await np.click("button:has-text('Save password')");
await np.waitForSelector(".err:has-text('10 characters')");
await np.fill("#np", "Kapolei-Pool-2027"); await np.fill("#np2", "Kapolei-Pool-2027"); await np.click("button:has-text('Save password')");
await np.waitForSelector("h1:has-text('Waiting for approval')");
await np.waitForSelector("text=An administrator has been told");
must(!np.url().includes("access_token"), "the session stayed in the address bar");
if (await np.locator(".side").count()) throw new Error("the invited person got in before approval");
await np.screenshot({ path: out("w13-waiting-approval") });
must(sql("select count(*) from notifications where type='user_approval'") !== "0", "nobody was told to approve");
step("invited colleague chose a password and waits for approval");

await page.reload(); await page.waitForSelector("button:has-text('Invite people')");
must(await page.locator(".card:has-text('Waiting for them') tr:has-text('nia.kealoha')").count() === 0, "accepted invite still listed as not accepted");
await page.click(".card:has-text('Waiting for approval') tr:has-text('nia.kealoha@example.test') button:has-text('Approve')");
await page.locator(".modal label.check:has-text('Project Coordinator') input").isChecked().then((c) => must(c, "invite's role not ticked"));
await page.screenshot({ path: out("w14-approve") });
await page.click(".modal button:has-text('Approve')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector("tr:has-text('nia.kealoha@example.test'):has-text('Project Coordinator') .b:has-text('Active')");
await np.click("button:has-text('Check again')");
await np.waitForSelector(".side");
await np.screenshot({ path: out("w15-approved-in") });
await nc.close();
step("admin approved them and they are in");

// Removing people. The PM of an open job can't be removed until the job has another PM.
await page.click("tr:has-text('pm@example.test') button:has-text('Edit')");
await page.click(".modal button:has-text('Remove user')");
await field(page.locator(".modal"), "Reason").locator("input").fill("Testing");
await page.click(".modal button:has-text('Remove user')");
await page.waitForSelector(".modal .err:has-text('project manager on 24-117')");
await page.click(".modal button:has-text('Cancel')");
await page.waitForSelector(".modal button:has-text('Save user')");
await page.click(".modal button:has-text('Cancel')");
await page.waitForSelector(".modal", { state: "detached" });
must(sql("select count(*) from profiles where removed_at is not null") === "0", "the PM was removed");
// Nia leaves: removed, can't sign in, kept off the list, then restored.
await page.click("tr:has-text('nia.kealoha@example.test') button:has-text('Edit')");
await page.click(".modal button:has-text('Remove user')");
await field(page.locator(".modal"), "Reason").locator("input").fill("Left the company");
await page.screenshot({ path: out("w16-remove-user") });
await page.click(".modal button:has-text('Remove user')");
await page.waitForSelector(".modal", { state: "detached" });
must(await page.locator(".card:not(:has(.toolbar)) tr:has-text('nia.kealoha'), .toolbar ~ .tw tr:has-text('nia.kealoha')").count() === 0, "removed user still listed");
must(sql("select count(*) from user_roles ur join profiles p on p.id = ur.user_id where p.email = 'nia.kealoha@example.test'") === "0", "roles kept");
must(sql("select count(*) from auth.users where email = 'nia.kealoha@example.test' and banned_until > now()") === "1", "sign-in not blocked");
const rc = await browser.newContext({ viewport: { width: 1280, height: 860 } }); const rp = await rc.newPage();
await rp.goto(BASE + "/"); await rp.waitForSelector("#em");
await rp.fill("#em", "nia.kealoha@example.test"); await rp.fill("#pw", PW); await rp.click("button:has-text('Sign in')");
await rp.waitForSelector(".err");
must(!(await rp.locator(".side").count()), "a removed user signed in");
await page.click(".seg button:has-text('Removed')");
await page.waitForSelector("tr:has-text('nia.kealoha@example.test'):has-text('Left the company')");
await page.screenshot({ path: out("w17-removed-list") });
step("removing: the PM refused, a user removed and blocked from signing in");
await page.click("tr:has-text('nia.kealoha@example.test') button:has-text('Restore')");
await page.click(".modal button:has-text('Restore')");
await page.waitForSelector(".modal", { state: "detached" });
await page.waitForSelector("tr:has-text('nia.kealoha@example.test') .b:has-text('Inactive')");
await rp.click("button:has-text('Sign in')");
await rp.waitForSelector("h1:has-text('Waiting for approval')");
await rc.close();
step("restored: they can sign in again and wait for access");

// An account made without an invite (for example in the Supabase dashboard) waits for
// approval too: it's in the approval card, and approving gives it roles.
sql("insert into auth.users (email, last_sign_in_at) values ('drew.walkin@example.test', now())");
await page.reload();
await page.waitForSelector(".card:has(h2:has-text('Waiting for approval')) tr:has-text('drew.walkin@example.test'):has-text('None, not invited')");
must(await page.locator(".toolbar ~ .tw tr:has-text('drew.walkin@example.test'), .card:not(:has(h2:has-text('Waiting'))) > .tw tr:has-text('drew.walkin')").count() === 0, "waiting user also in the main list");
await page.screenshot({ path: out("w18-waiting-uninvited") });
await page.click("tr:has-text('drew.walkin@example.test') button:has-text('Approve')");
await page.waitForSelector(".modal:has-text(\"weren't invited\")");
await page.click(".modal label:has-text('Viewer') input");
await page.click(".modal button:has-text('Approve')");
await page.waitForSelector(".modal", { state: "detached" });
must(sql("select is_active::text from profiles where email = 'drew.walkin@example.test'") === "true", "not activated");
must(sql("select string_agg(role_id, ',') from user_roles ur join profiles p on p.id = ur.user_id where p.email = 'drew.walkin@example.test'") === "viewer", "role not given");
step("an account made without an invite showed in the approval card and was approved");

console.log("ERRORS wo", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
