# MCA Procurement: design system

The visual language is called "night blueprint". It's a frontend-only redesign: every screen, field, button, route and number works exactly as before. The look comes from `web/src/theme.css`, which re-skins the existing class names. The motion comes from `web/src/lib/motion.ts`.

## Audit of the previous interface

I reviewed every route (dashboard, projects, project workspace, PO list, PO detail, PO form, approvals, receiving, invoices, payments, reconciliation, reports, vendors, notifications, settings) at desktop and phone sizes, plus the sign-in, waiting and set-password screens.

| Weakness | Where |
|---|---|
| Stock admin-template look: Inter, a flat navy side bar, white cards on gray | Everywhere |
| Every KPI was an identical white card, so nothing showed which figure mattered most | Dashboard, invoices, payments, reconciliation |
| Pages replaced each other instantly, with no sense of moving into a project or a PO | All navigation |
| Page titles sat on the same gray as the content, with weak hierarchy | Every page header |
| PO and job numbers set in the body font, hard to scan in tables | PO list, project, reports |
| A plain centered card for sign-in, with no identity | Sign-in, waiting, set password |
| Dialogs, menus and toasts appeared without any transition | Modals, bell, account menu |
| Stale copy: the dashboard said invoices and payments "come in a later phase" | Dashboard |

## Principles

1. **One environment.** The side bar, top bar and page header band are one dark frame. The work sits on light sheets laid over the band's lower edge.
2. **Figures lead.** Totals use large tabular numerals in Geist. Labels are small, uppercase and quiet. A KPI row is one ledger strip with the lead figure set larger.
3. **Motion explains where you went.** Going into a record, coming back out, moving between sections and changing tabs each have their own movement. Nothing moves just to look busy.
4. **Never decorate a number into something it isn't.** A rolling figure only animates to the value the database already returned, and screen readers get the exact value.
5. **Same function, new look.** Nothing in the redesign changes a workflow, a calculation, a permission or a route.

## Color

The palette is "warm workshop": a dark stone frame, warm paper sheets and an amber accent. It follows the sign-in loop's colors (paper `#efe6d8`, stone `#1c1917`, amber `#b45309`).

| Token | Value | Use |
|---|---|---|
| `--ink-950` / `--ink-900` | `#0f0d0b` / `#1a1714` | Frame and header band |
| `--ink-800` / `--ink-700` | `#28231e` / `#3a322a` | Raised surfaces on the frame |
| `--ink-text` / `-2` / `-3` | `#f3ece0` / `#c4b6a2` / `#a39584` | Text on the frame |
| `--signal` | `#e3a04f` | Amber light on the frame: active nav, focus on dark |
| `--brass` | `#d99b52` | Detail, used sparingly: logo rule, band rule, approval count |
| `--bg` / `--card` | `#f3ece1` / `#fff` | Sheet and panels |
| `--text` / `-2` / `-3` | `#1c1917` / `#57514a` / `#675d54` | Text on sheets |
| `--accent` | `#a3480b` | Primary actions, links, chart series 1. Darker than the loop's amber so links pass 4.5:1 on the paper background |
| `--info` / `--blue-bg` | `#1f4f7a` / `#e3ebf2` | Informational badges and callouts, in the loop's truck blue, so they don't read as warnings |
| Status | green `#127a47`, ochre `#7a5f00`, red `#b42318` | Always with a label, never color alone. Warning moved from amber to ochre so it stays apart from the accent |

## Type

- **Geist Variable** for everything, with tabular numerals on every figure (`.num`, `.v`, `.r`).
- **Geist Mono Variable** for identifiers: PO numbers, job numbers, document codes and the logo.
- Page titles are 30 px semibold at -0.028em. KPI figures are 28 px, and the lead figure is 34 px. Table headers are 10.5 px uppercase at +0.08em.
- Both fonts are bundled with the app (`@fontsource-variable`), so the security policy can keep `font-src 'self'`.

## Shape and depth

Cards have a 14 px radius, the KPI strip 16 px and dialogs 18 px. Shadows are soft and low, and dialogs get one deep shadow. Borders are 1 px hairlines. The band has a 24 px blueprint grid with a 120 px major grid and one controlled blue light at the top right.

## Motion tokens

| Interaction | Token | Duration | Easing |
|---|---|---:|---|
| Button hover | `--d-hover` | 180 ms | `--e-ui` |
| Input focus | `--d-focus` | 220 ms | `--e-ui` |
| Menus and the bell | `--d-menu` | 220 ms | `--e-out` |
| Dialogs and drawers | `--d-modal` | 340 ms | `--e-out` |
| Tab change | `--d-tab` | 320 ms | `--e-out` |
| Page transition | `--d-page` | 560 ms | `--e-out` in, `--e-in` out |
| Shared element (nav indicator) | `--d-shared` | 620 ms | `--e-move` |
| Entering a record | `--d-entry` | 820 ms | `--e-move` |
| Sign-in to workspace | `--d-cinema` | 980 ms | `--e-out` |
| Stagger between parts of a screen | `--stagger` | 45 ms | |

Easing curves: `--e-out` `cubic-bezier(.16,1,.3,1)` for arrivals, `--e-in` `cubic-bezier(.55,0,.75,.2)` for departures, `--e-move` `cubic-bezier(.65,0,.35,1)` for things that travel, and `--e-ui` `cubic-bezier(.2,.7,.2,1)` for small state changes. No bounce or elastic easing anywhere.

## Workspace transitions

`web/src/lib/motion.ts` gives the router its own history object, so every navigation goes through one place: links, the back button, redirects and code that calls `navigate`. It uses the browser's View Transitions API, so it adds no animation library.

| Navigation | Movement |
|---|---|
| Into a project, PO or vendor | The row you pressed grows into the new page's header. The rest of the page arrives a beat later |
| Deeper, without a row | The next screen comes toward you while the current one recedes |
| Back out | The reverse |
| Between sections in the side bar | A sideways move in side bar order. The active indicator slides to the new item |
| Tabs and filters on one screen | The header holds still and only the content changes |
| Typing in a filter box | No transition |
| Signing in | The sign-in stage falls away and the workspace comes forward. The side bar and top bar slide in |

Before revealing the new screen, it waits up to about 0.4 s for that screen's data, so the header lands with its real title instead of a spinner. The side bar and top bar never animate during ordinary navigation. With reduced motion turned on, or in a browser without view transitions, navigation behaves exactly as it did before.

## The sign-in loop

The sign-in screen shows the three-stage procurement loop (`web/src/components/McaThreeStageLoop.tsx`), drawn on a 2D canvas and timed with GSAP. Stage 1: the PO goes from the project manager to procurement and is approved. Stage 2: the vendor takes it and loads crates on a flatbed. Stage 3: the truck drives over and the project manager unloads with a forklift. It loops every 24 seconds.

- It and GSAP load in their own chunk on the sign-in screens only: 31 KB compressed. The workspace never loads them.
- The sign-in screen uses `resolution="auto"`, which sizes the canvas to its box times the pixel ratio (max 2). The 8K default would ask phones for a canvas bigger than iPhone Safari allows.
- The bar under it has Pause and a scrub bar, so moving content can be stopped. The resolution, frame rate and WebM export controls are still in the component (`controls="full"`) but not shown on sign-in.
- With reduced motion it shows one still frame from stage 3 and starts paused.
- On phones the form comes first and the loop sits below it.

## Financial visuals

Every figure and bar reads the rows the page already loads. Nothing is estimated or projected.

- **Ledger strips** on PO, project and vendor pages roll up to their values. On a PO, the received, invoiced and paid cells carry a thin bar showing their share of the committed amount.
- **PO lifecycle** on the PO page runs Created, Submitted, Approved, Issued, Received, Invoiced, Paid and Closed. Each step takes its date from the PO's own fields or its audit history. A partial receipt shows a half-filled step, and the next step is ringed. A voided or rejected PO ends in a red step. Invoiced and paid amounts only show to people who could already see them.
- **Contract coverage** on the project page is one bar: committed in solid blue, pending approval hatched, and the rest of the contract in gray. Over the contract, a red mark shows where the contract ends. Below 10%, the percent keeps one decimal, so a real commitment never reads as 0%.
- **Dashboard projects** carry the same bar in a compact form.

- **PO pipeline** on the dashboard counts the POs you can see by stage: drafts, in review, changes asked, open and closed. Each stage opens the PO list on the filter it already has.
- **Spend flow** on the project page shows committed, received, invoiced and paid side by side, each as a share of committed. Only people who can see project finances get it.

The project page has a job eyebrow over the project name and a sticky row of section links (overview, budget, purchase orders). The links scroll to the section and don't change the address.

Committed and pending are told apart by texture as well as color, and each bar has a legend with exact amounts.

## PO screens

- **PO list:** each row has a 3 px edge in its status color (gray draft, amber in review, orange changes asked, blue open, green closed, red voided or rejected). Each filter shows how many POs it holds under the current search and job.
- **PO detail:** the revision card and the line items read as one document, with an ink top edge, the PO number in a mono tag and a heavier total. Approval levels sit on ink number tags.
- **PO form:** step numbers are brass rings. The summary is a dark receipt with the total set large, and it stays in view while you scroll.

## Other modules

- **Invoices and payments:** rows get the same status edge as POs: amber on hold, blue approved, red past due, rejected or voided, green posted payments.
- **Vendors:** each vendor has a two-letter monogram in brass on ink. The vendor page shows it large beside the name, under a "Vendor VND-1001" eyebrow.
- **Receiving:** the waiting list and recent receipts stack in one column below 1500 px, so the Receive button never scrolls out of view.
- **Reports:** filters and tables sit on white sheets. The first column stays put while you scroll a wide table sideways, and the total row is ink with a brass label.
- **Approvals and settings** use the shared table, tab and card styles.

## Accessibility

- Every animation stops with `prefers-reduced-motion`, and nothing is hidden to make way for one.
- Rolling figures put the exact value in a screen-reader-only span. The roll is hidden from assistive technology.
- Focus rings are visible on light and dark surfaces. Text on the band keeps at least 4.5:1 contrast.
- Nothing that matters appears only on hover.

## Performance

- Every screen but the dashboard loads in its own chunk. Once you're signed in, the rest download in the background, so moving between screens doesn't wait. The main bundle went from 194 KB to 153 KB compressed. Most of what's left is React, the router and the Supabase client.
- The sign-in loop (31 KB compressed, GSAP included) loads only on the sign-in screens. It replaced the Three.js orbit (150 KB).
- Measured on the sign-in screen while the loop plays: a keystroke shows up within 15 to 21 ms and the page holds 60 frames a second. With the CPU slowed 4x it is 15 to 80 ms and 53 frames a second.

## Accessibility checks

The browser walkthrough can run axe-core on every screen it photographs (desktop and phone, about 40 screens), with `AXE=/path/to/axe.min.js`. The latest run finds no WCAG 2.1 A or AA issues and no best-practice issues. Fixes from this pass:

- Section headings are `h2` under each page's `h1`, and dialog titles are `h2`.
- Every form label is tied to its control.
- Action columns have a hidden "Actions" header.
- A table that scrolls sideways becomes a named, focusable region, so keyboard users can scroll it.
- Links inside sentences are underlined, and quiet exception text passes contrast.
- The sign-in screen has `main` and `aside` landmarks.
- A screen transition the browser cuts short (for example by resizing the window) no longer reports an error.

## Regression results

The final check of the redesign, run on 2026-12-22:

| Check | Result |
|---|---|
| Files changed outside `web/` and `docs/` | None: no migrations, functions, workflows or scripts |
| Data, auth and money code (`web/src/lib`) | Unchanged. The only new file is `motion.ts` |
| Database reads, writes, function calls, sign-in and routes in the screens | Unchanged. One table row gained a styling attribute |
| Database tests (`supabase/tests/run_local.sh`) | All passed, including 40 concurrent POs numbered with no gaps |
| Type check and build | Pass |
| Lint | 19 warnings, against 18 before the redesign. The new one is a dev-only fast-refresh note in `main.tsx` |
| Browser walkthrough, 20 steps, desktop and phone | Pass, with only the 4 expected 400 responses from refused actions |
| The same walkthrough with reduced motion | Pass: every screen works with transitions off, and figures show their final values |
| axe-core scan of about 40 screens | No issues |
| Live site, read-only check of every page | No errors and no security-policy blocks |

To run the walkthrough with reduced motion, set `REDUCED=1`.

## Implementation phases

| Phase | Scope | Status |
|---|---|---|
| 1 | Audit of every screen | Done |
| 2 | Design system: color, type, shape, motion tokens | Done |
| 3 | Sign-in stage (now the three-stage loop) | Done |
| 4 | Workspace transitions and shared elements | Done |
| 5 | Financial visual theatre: rolling figures, ledger strips, commitment bars, PO lifecycle | Done |
| 6 | Dashboard and project workspace compositions | Done |
| 7 | PO list, PO detail and PO form | Done |
| 8 | Receiving, vendors, invoices, payments, approvals, reports, settings | Done |
| 9 | Performance, accessibility and responsive pass | Done |
| 10 | Regression: database tests, walkthrough with and without motion, accessibility scan, live check | Done |
