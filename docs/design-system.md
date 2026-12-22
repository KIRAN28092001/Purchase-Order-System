# MCA Procurement: design system (Phase 2 draft)

This is the visual system for the procurement module. The working reference is `design/prototype/index.html`. Open it in a browser; every screen in this document is there.

I couldn't find the MCA Tool frontend or brand files (see `phase-1-architecture-assessment.md`, open decision 1), so these tokens follow the palette in the brief. Once I have the MCA logo and brand colors, only the token values change.

## Principles

- The table is the main working surface. Cards hold summaries; tables hold work.
- Money is always right-aligned, uses tabular figures and shows two decimals.
- One accent color. Green, amber and red are reserved for status and never decorate anything else.
- Status always has a text label. Color is never the only signal.
- Commitment, received, invoiced and paid are always shown as four separate figures, in that order. They are never added together.

## Color tokens

| Token | Value | Use |
|---|---|---|
| `--navy-900` | `#0e1a2b` | Sidebar background |
| `--navy-700` | `#1d3150` | Sidebar active item |
| `--text` | `#18212f` | Primary text |
| `--text-2` | `#5b6676` | Secondary text, labels |
| `--text-3` | `#8a94a3` | Hints, placeholders |
| `--bg` | `#f3f4f6` | App background |
| `--card` | `#ffffff` | Cards, tables |
| `--border` | `#e3e6eb` | Card and table borders |
| `--accent` | `#2457c5` | Primary buttons, links, chart bars |
| `--accent-weak` | `#eaf0fc` | Selected rows, meter track |
| `--green` / `--green-bg` | `#177a48` / `#e7f5ee` | Approved, received, paid |
| `--amber` / `--amber-bg` | `#a15c00` / `#fdf3e1` | Pending, revision requested, 75% and 90% budget alerts |
| `--red` / `--red-bg` | `#b42318` / `#fdecea` | Rejected, voided, overdue, over budget |

## Type

One family: Inter, with `font-feature-settings: "tnum"` on every number.

| Element | Size / weight |
|---|---|
| Page title | 22px / 600 |
| Section heading | 15px / 600 |
| Card heading | 13px / 600 |
| Table header | 11.5px / 500, uppercase, 0.04em tracking |
| Body | 13.5px / 400 |
| Label | 12.5px / 500 |
| Supporting text | 12.5px / 400, `--text-2` |
| KPI figure | 24px / 600, tabular |

## Spacing and shape

- 4px base grid. Card padding 20px. Table cell padding 10px by 14px.
- Card radius 10px, button and input radius 7px, badge radius 999px.
- One shadow: `0 1px 2px rgba(16,24,40,.05)`. The drawer and menus add a larger one.

## Layout

- Desktop: 232px navy sidebar, 56px header, content max width 1440px.
- Below 1100px: sidebar collapses to icons.
- Below 760px: sidebar is replaced by a bottom tab bar (Dashboard, POs, Receive, Approvals, More). Tables become stacked cards. The receiving screen uses 48px quantity inputs.

## Status badges

| Status | Badge |
|---|---|
| Draft | Gray |
| Submitted, Under Review | Amber "Pending" family |
| Approved | Green |
| Issued | Blue |
| Partially Received | Blue outline |
| Received | Green |
| Closed | Dark gray |
| Revision Requested, On Hold | Amber |
| Rejected | Red |
| Voided | Red outline, amount struck through in the log |

## Charts

- Monthly purchasing is a single-series bar chart of approved commitments by approval month. Single series, so no legend. Bars are 4px-rounded at the top, anchored to the baseline. Hovering a bar shows the month, amount and PO count. A "Table" toggle shows the same data as a table.
- Budget use is a meter: fill is accent blue under 75%, amber from 75% to under 100%, red at 100% or more, on a light blue track. The percentage is always printed beside it.

## What the prototype is and isn't

The prototype runs on a fixed sample dataset of fictional projects and vendors. It shows layout, interaction and how the figures relate. It has no backend. The production screens will read the same figures from the procurement database functions described in the Phase 1 document.
