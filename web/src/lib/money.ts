// Decimal-safe PO math for the live preview. Mirrors public.write_po_lines in the
// database exactly. The database recalculates on save; its totals are the record.

const SCALE = 10000n; // inputs are held in 1/10000 units

/** "12.3456" -> 123456n. Returns null if not a number of zero or more with <= 4 decimals. */
export function toUnits(raw: string | number | null | undefined): bigint | null {
  const s = String(raw ?? "").trim().replace(/,/g, "");
  if (!/^\d{1,10}(\.\d{0,4})?$/.test(s)) return null;
  const [a, b = ""] = s.split(".");
  return BigInt(a || "0") * SCALE + BigInt((b + "0000").slice(0, 4));
}

/** a / b rounded half-up, for a, b >= 0. */
function divRound(a: bigint, b: bigint): bigint {
  return (a + b / 2n) / b;
}

export type LineCalc = { gross: bigint; discount: bigint; net: bigint; tax: bigint; total: bigint };

/** All results in cents. */
export function calcLine(qty: string, price: string, discPct: string, taxPct: string): LineCalc | null {
  const q = toUnits(qty), p = toUnits(price), d = toUnits(discPct || "0"), t = toUnits(taxPct || "0");
  if (q === null || p === null || d === null || t === null) return null;
  if (q === 0n || d > 100n * SCALE || t > 100n * SCALE) return null;
  const gross = divRound(q * p, 1000000n); // 1e-8 dollars -> cents
  const discount = divRound(gross * d, 1000000n); // percent in 1e-4 -> fraction 1e-6
  const net = gross - discount;
  const tax = divRound(net * t, 1000000n);
  return { gross, discount, net, tax, total: net + tax };
}

/** Dollars string with up to 2 decimals -> cents, or null. */
export function toCents(raw: string): bigint | null {
  const s = String(raw ?? "").trim().replace(/,/g, "");
  if (s === "") return 0n;
  if (!/^\d{1,12}(\.\d{0,2})?$/.test(s)) return null;
  const [a, b = ""] = s.split(".");
  return BigInt(a || "0") * 100n + BigInt((b + "00").slice(0, 2));
}

/** Postgres numeric (number or string) -> integer cents. */
export function centsOf(v: number | string | null | undefined): bigint {
  if (v === null || v === undefined || v === "") return 0n;
  const s = typeof v === "number" ? v.toFixed(2) : v;
  const neg = s.startsWith("-");
  const [a, b = ""] = s.replace("-", "").split(".");
  const c = BigInt(a || "0") * 100n + BigInt((b + "00").slice(0, 2));
  return neg ? -c : c;
}

export function fmtCents(c: bigint, decimals = true): string {
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const group = (n: bigint) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const s = decimals
    ? `${group(abs / 100n)}.${(abs % 100n).toString().padStart(2, "0")}`
    : group((abs + 50n) / 100n); // whole dollars, half-up
  return (neg ? "-$" : "$") + s;
}

/** Format a numeric from the database. */
export const money = (v: number | string | null | undefined, decimals = true) => fmtCents(centsOf(v), decimals);
