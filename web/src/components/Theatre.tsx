import { Link } from "react-router-dom";
import { Figure } from "./Figure";
import { fdate } from "../lib/format";
import { money } from "../lib/money";

// Financial visuals. Every number here comes straight from the database rows the page
// already loaded. Nothing is estimated or projected.

// One cell of a ledger strip. An optional share draws a thin bar under the figure.
export function Cell({ l, v, s, bad, share, of }: { l: string; v: string; s?: React.ReactNode; bad?: boolean; share?: number | null; of?: string }) {
  const pct = share == null || !Number.isFinite(share) ? null : Math.max(0, Math.min(1, share));
  return (
    <div>
      <div className="l">{l}</div>
      <Figure v={v} className={`v num${bad ? " bad" : ""}`} />
      {pct != null && <div className="share" title={`${Math.round(share! * 100)}% of ${of}`}><i style={{ width: `${pct * 100}%` }} /></div>}
      {s && <div className="s">{s}</div>}
    </div>
  );
}

// Below 10% show one decimal, so a small real commitment never reads as 0%.
const pctText = (r: number) => { const p = r * 100; return p > 0 && p < 10 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`; };

type Hist = { created_at: string; action: string };
type Stage = { k: string; at: string | null; sub?: string; part?: boolean; end?: "void" | "reject" };

// The PO's lifecycle, read from its own dates and audit history.
export function Lifecycle({ history, po, amounts, showMoney }: {
  history: Hist[];
  po: { status: string; created_at: string; issued_at: string | null; closed_at: string | null; voided_at: string | null; approved_revision_no: number | null; approved_total: number };
  amounts: { received: number; invoiced: number; paid: number };
  showMoney: boolean;
}) {
  const first = (...a: string[]) => history.find((h) => a.includes(h.action))?.created_at ?? null;
  const m = (n: number) => (showMoney ? money(n) : undefined);
  const stages: Stage[] = [
    { k: "Created", at: first("create") ?? po.created_at },
    { k: "Submitted", at: first("submit") },
    { k: "Approved", at: po.approved_revision_no != null ? first("approve") ?? first("submit") : null, sub: po.approved_revision_no != null ? money(po.approved_total) : undefined },
    { k: "Issued", at: po.issued_at ?? first("issue") },
    { k: "Received", at: Number(amounts.received) > 0 ? first("receive") : null, part: po.status === "partially_received", sub: Number(amounts.received) > 0 ? money(amounts.received) : undefined },
    { k: "Invoiced", at: Number(amounts.invoiced) > 0 ? first("record_invoice") : null, sub: Number(amounts.invoiced) > 0 ? m(amounts.invoiced) : undefined },
    { k: "Paid", at: Number(amounts.paid) > 0 ? first("payment") : null, sub: Number(amounts.paid) > 0 ? m(amounts.paid) : undefined },
    { k: "Closed", at: po.closed_at },
  ];
  let shown = stages;
  if (po.status === "voided" || po.status === "rejected") {
    const cut = stages.findIndex((s) => !s.at);
    shown = [...stages.slice(0, cut < 0 ? stages.length : cut),
      po.status === "voided" ? { k: "Voided", at: po.voided_at, end: "void" } : { k: "Rejected", at: first("reject"), end: "reject" }];
  }
  const current = shown.findIndex((s) => !s.at);
  return (
    <div className="card lifecycle" aria-label="Purchase order lifecycle">
      <ol>
        {shown.map((s, i) => {
          const state = s.end ? "end" : s.at ? (s.part ? "part" : "done") : i === current ? "now" : "todo";
          return (
            <li key={s.k} className={state} style={{ "--i": i } as React.CSSProperties}>
              <span className="dot" aria-hidden="true" />
              <span className="k">{s.k}{s.part ? ", in part" : ""}</span>
              <span className="d">{s.at ? fdate(s.at) : i === current ? "Next" : ""}</span>
              {s.sub && <span className="a num">{s.sub}</span>}
              <span className="sr">{s.at ? "done" : i === current ? "next step" : "not yet"}</span>
            </li>);
        })}
      </ol>
    </div>
  );
}

// How much of a project's contract is committed, waiting for approval, and still free.
export function Coverage({ contract, committed, pending }: { contract: number; committed: number; pending: number }) {
  if (!(contract > 0)) return null;
  const free = contract - committed - pending;
  const total = Math.max(contract, committed + pending);
  const w = (n: number) => `${(Math.max(0, n) / total) * 100}%`;
  const over = committed + pending > contract;
  return (
    <div className="card coverage">
      <div className="cov-h">
        <div>
          <div className="l">Contract coverage</div>
          <div className="cov-big num"><Figure v={pctText(committed / contract)} /> <span>committed</span></div>
        </div>
        <dl className="cov-legend">
          <div><dt><i className="c1" />Committed</dt><dd className="num">{money(committed, false)}</dd></div>
          <div><dt><i className="c2" />Pending approval</dt><dd className="num">{money(pending, false)}</dd></div>
          <div><dt><i className="c0" />{over ? "Over contract" : "Uncommitted"}</dt><dd className={`num${over ? " bad" : ""}`}>{money(Math.abs(free), false)}</dd></div>
        </dl>
      </div>
      <div className="cov-bar" role="img" aria-label={`${money(committed, false)} committed and ${money(pending, false)} pending approval, of a ${money(contract, false)} contract`}>
        {committed > 0 && <i className="c1" style={{ width: w(committed) }} />}
        {pending > 0 && <i className="c2" style={{ width: w(pending) }} />}
        {free > 0 && <i className="c0" style={{ width: w(free) }} />}
        {over && <b className="cap" style={{ left: w(contract) }} title="Contract value" />}
      </div>
    </div>
  );
}

// A compact contract bar for table rows: committed solid, pending hatched.
export function MiniCoverage({ contract, committed, pending }: { contract: number; committed: number; pending: number }) {
  const total = Math.max(contract, committed + pending);
  const w = (n: number) => `${(Math.max(0, n) / total) * 100}%`;
  const pct = pctText(committed / contract);
  return (
    <div className="mini-cov" title={`${money(committed, false)} committed, ${money(pending, false)} pending, of ${money(contract, false)}`}>
      <div className="cov-bar sm">{committed > 0 && <i className="c1" style={{ width: w(committed) }} />}{pending > 0 && <i className="c2" style={{ width: w(pending) }} />}<i className="c0" style={{ flex: 1 }} /></div>
      <span className={`pct num${committed > contract ? " bad" : ""}`}>{pct}</span>
    </div>
  );
}

// Where a set of POs stands, one segment per stage. Each segment opens the PO list on the
// matching filter that the list already has.
type PipePo = { status: string };
const PIPE: [string, string, string, (s: string) => boolean][] = [
  ["draft", "Drafts", "p0", (s) => s === "draft"],
  ["review", "In review", "p1", (s) => s === "under_review"],
  ["changes", "Changes asked", "p2", (s) => s === "revision_requested"],
  ["open", "Open", "p3", (s) => ["approved", "issued", "partially_received"].includes(s)],
  ["closed", "Closed", "p4", (s) => ["received", "closed"].includes(s)],
];
export function Pipeline({ pos }: { pos: PipePo[] }) {
  const counts = PIPE.map(([k, l, c, f]) => ({ k, l, c, n: pos.filter((p) => f(p.status)).length }));
  const total = counts.reduce((a, x) => a + x.n, 0);
  return (
    <div className="card pipeline">
      <div className="card-h"><h3>PO pipeline</h3><div className="acts"><span className="faint num">{total} {total === 1 ? "PO" : "POs"}</span></div></div>
      <div className="card-b">
        {total === 0 ? <div className="faint">No purchase orders yet.</div> : <>
          <div className="pipe-bar" role="img" aria-label={counts.map((x) => `${x.n} ${x.l.toLowerCase()}`).join(", ")}>
            {counts.filter((x) => x.n > 0).map((x) => <i key={x.k} className={x.c} style={{ flexGrow: x.n }} />)}
          </div>
          <ul className="pipe-list">{counts.map((x) => (
            <li key={x.k}><Link to={`/purchase-orders?g=${x.k}`}><i className={x.c} aria-hidden="true" /><span>{x.l}</span><b className="num">{x.n}</b></Link></li>))}</ul>
        </>}
      </div>
    </div>
  );
}

// How a project's committed money has moved: received, invoiced, paid.
export function SpendFlow({ committed, received, invoiced, paid }: { committed: number; received: number; invoiced: number; paid: number }) {
  const rows: [string, number][] = [["Committed", committed], ["Received", received], ["Invoiced", invoiced], ["Paid", paid]];
  const base = Math.max(committed, received, invoiced, paid, 0);
  return (
    <div className="card spend">
      <div className="card-h"><h3>Spend flow</h3><div className="acts"><span className="faint">Share of committed</span></div></div>
      <div className="card-b">
        <dl>{rows.map(([l, v], i) => (
          <div key={l} style={{ "--i": i } as React.CSSProperties}>
            <dt>{l}</dt>
            <dd><span className="trk"><i style={{ width: base > 0 ? `${(v / base) * 100}%` : 0 }} /></span>
              <Figure v={money(v, false)} className="num" />
              <span className="pc num">{i === 0 || committed <= 0 ? "" : pctText(v / committed)}</span></dd>
          </div>))}</dl>
      </div>
    </div>
  );
}
