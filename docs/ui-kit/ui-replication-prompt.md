# Prompt: rebuild my app with the MCA Procurement look and motion

Copy everything below the line into Claude (or Claude Code) in the other project.

---

I want this app to look and move exactly like my other app, MCA Procurement. Use the design below exactly as written: the same colors, fonts, sizes, spacing, radii, shadows, motion timings and easing. Don't swap in a theme of your own or round values off. Below the instructions are the real stylesheets and components from that app. Treat them as the source of truth.

This covers everything inside the app after sign-in. Leave my login page as it is. Don't add a sign-in stage, sign-in film or sign-in transition.

Keep every feature, route, data call, permission and calculation in my app as it is. Only the look and the motion change.

## How to apply it

1. **Fonts.** Self-host them. Don't use a Google Fonts link. With npm:
   ```
   npm i @fontsource-variable/fraunces @fontsource-variable/schibsted-grotesk @fontsource/ibm-plex-mono
   ```
   Import them once at the entry point, before the stylesheets:
   ```ts
   import "@fontsource-variable/fraunces/full.css";
   import "@fontsource-variable/fraunces/full-italic.css";
   import "@fontsource-variable/schibsted-grotesk";
   import "@fontsource/ibm-plex-mono/400.css";
   import "@fontsource/ibm-plex-mono/500.css";
   import "@fontsource/ibm-plex-mono/600.css";
   import "./styles.css";
   import "./theme.css";
   ```
   If the app isn't on npm, download the same three families and declare them with `@font-face` under the names `"Fraunces Variable"`, `"Schibsted Grotesk Variable"` and `"IBM Plex Mono"`. The full Fraunces file is needed, because the theme uses its `SOFT` and `WONK` axes.
2. **Styles.** Add `styles.css` (Appendix A) and then `theme.css` (Appendix B), in that order. `theme.css` re-skins the class names that `styles.css` defines. Don't merge or reorder them.
3. **Markup.** Change my screens to use these class names and this structure. Map each part of my app to the nearest pattern; don't invent new visual parts when one here fits.
4. **Motion.** Add `motion.ts` (Appendix C) and give the router its history object. Then every navigation gets the right transition. If my app doesn't use React Router 7, keep the same idea: wrap navigation in `document.startViewTransition`, set `document.documentElement.dataset.vt` to the direction first, and run the same CSS.
5. **Components.** Port the shell, the shared UI pieces and the rolling figure (Appendices D to F) to my framework. Replace the MCA nav items, search box placeholder, notifications source and brand name with my app's own.
6. **Check it.** Open every screen at 1440 px and 390 px wide and compare with the rules below. Turn on reduced motion and check that nothing moves and nothing is hidden.

## The design in short

The style is "warm workshop": a dark stone frame, warm paper sheets and an amber accent.

**Layout**
- A grid with a 248 px side bar and the main column (`.app`). Below 1100 px the side bar shrinks to a 68 px icon rail. Below 760 px it's replaced by a bottom tab bar (`.mbar`) with the five most-used screens.
- Side bar (`.side`): a dark ink gradient from `#0f0d0b` to `#1a1714`. Brand row 64 px tall. The logo is a 34 px tile with a thin brass rule under its letters. Nav links are 13 px, with 10 px radius.
- The active nav item has an amber glow (`.ind`) and a 3 px amber bar with a soft glow on the left edge. The `.ind` element has `view-transition-name: nav-ind`, so it slides to the new item when you change sections (620 ms, `--e-move`).
- Top bar (`.top`): 64 px, ink `#1a1714`. It holds the breadcrumb, a search box (36 px, 10 px radius, amber focus ring), the bell with a red dot, and the avatar (a brown gradient with mono initials).
- Header band (`.ph`): every page starts with one. It's matte beige: a warm light from the upper right, a soft falloff, and a fine film-grain texture. No lines and no gloss. A 56 x 2 px accent rule sits at the lower left. The title is Fraunces 36 px. The description is 14.5 px, up to 780 px wide. Page actions sit on the right.
- The first block after the header band overlaps its lower edge by 34 px, like a sheet laid on a desk.
- Page gutter: `max(28px, (container width - 1424px) / 2)`.

**Color** (all tokens are in `theme.css` `:root`)
- Sheet `#f3ece1`, cards `#fff`, second sheet `#f9f4ec`.
- Text `#1c1917`, `#57514a`, `#675d54`. Borders `#e4dacb` and `#d3c6b2`.
- Accent `#a3480b` (hover `#87390a`, weak `#fbefdc`). Signal amber on the dark frame `#e3a04f`. Brass `#d99b52`, used sparingly.
- Status: green `#127a47`, ochre `#7a5f00`, red `#b42318`, info blue `#1f4f7a`. Each on its own pale background, and always with a text label, never color alone.

**Type**
- Fraunces is for display only: page titles, dialog titles and big headings. It runs with `font-variation-settings: "SOFT" 40, "WONK" 0` and optical sizing on. Page titles are 36 px, weight 520, tracking -0.026em, line height 1.04. Dialog titles are 21 px, weight 520.
- Schibsted Grotesk is for everything else. The body is 14 px, line height 1.55; paragraphs are 1.6 and table cells 1.4. Section heads (`.card-h h2`) are 14 px at weight 680. Buttons are weight 600.
- IBM Plex Mono is for record numbers, eyebrows and small labels. Eyebrows are tracked 0.14em and uppercase.
- Figures use tabular numerals, always in the grotesk, never Fraunces (it has no tabular figures). KPI values are weight 640 to 700, tracked -0.03em.
- Table headers are 10.5 px, weight 620, uppercase, tracked 0.075em.
- Rank comes from weight and face before size. Large type is tracked tight, small labels are tracked open.

**Shape and depth**
- Cards 14 px radius, controls 9 px, KPI strip 16 px, dialogs 18 px, menus 14 px, toasts 12 px.
- Borders are 1 px hairlines. Shadows are soft and low: `0 1px 2px rgba(42,34,24,.04), 0 6px 20px -12px rgba(42,34,24,.10)`. Dialogs and menus get one deep shadow.
- The dialog backdrop is ink at 46% with a 6 px blur.

**Motion tokens**

| What | Duration | Easing |
|---|---:|---|
| Hover | 180 ms | `--e-ui` `cubic-bezier(.2,.7,.2,1)` |
| Focus | 220 ms | `--e-ui` |
| Menus, bell | 220 ms | `--e-out` `cubic-bezier(.16,1,.3,1)` |
| Dialogs, drawers, toasts | 340 ms | `--e-out` |
| Tab change | 320 ms | `--e-out` |
| Page transition | 560 ms | `--e-out` in, `--e-in` `cubic-bezier(.55,0,.75,.2)` out |
| Nav indicator slide | 620 ms | `--e-move` `cubic-bezier(.65,0,.35,1)` |
| Entering a record | 820 ms | `--e-move` |
| Stagger between parts of a screen | 45 ms | |

No bounce and no elastic easing anywhere.

**Transitions between screens** (View Transitions API, in `motion.ts` and the "workspace transitions" part of `theme.css`)
- Into a record (a detail page): the row you clicked grows into the new page's header band. The rest of the page arrives a beat later.
- Deeper without a row: the next screen comes toward you (scale 1.025 to 1, up 16 px) while the current one recedes (to scale 0.965, blur 2 px).
- Back out: the reverse.
- Between sections in the side bar: a sideways move in side bar order (out 36 px, in from 44 px), and the nav indicator slides.
- Tabs or filters on the same screen: the header band and the block under it hold still; only the content fades up 8 px.
- Typing in a filter box: no transition.
- The side bar and top bar never move during navigation.
- The old screen fades out fast (40% of the page duration) and the new one starts 15% in, so the two never show through each other.
- Before revealing the new screen, wait up to 0.42 s (0.16 s for tabs) for its data, so the header lands with its real title instead of a spinner.
- While a detail page is still loading, keep the header band and show placeholder bars for the title (`PageLoading`).

**Inside a screen**
- When data arrives, the blocks under the header settle in order: each fades up 12 px over 560 ms, 45 ms apart. Grid children do the same.
- Dialogs rise 10 px and scale from 0.975. Menus pop from the top right (scale 0.97, down 6 px). Toasts slide up 12 px.
- Money figures roll up to their value over 720 ms with a quartic ease-out (`Figure`, Appendix F). They only animate to the real value, screen readers get the exact value, and the last frame is the exact text.

**Accessibility**
- With `prefers-reduced-motion: reduce`, every animation and view transition is switched off, and nothing is hidden to make way for one.
- Focus rings are 2 px accent with a 2 px offset, visible on light and dark surfaces.
- Text keeps at least 4.5:1 contrast. Links inside sentences are underlined.
- A table that scrolls sideways becomes a focusable, named region.

**Writing in the interface**
- Sentence case for headings and buttons. Short, plain sentences. No em dashes.

## Things to adapt, not copy

- In `motion.ts`, `SECTIONS` is the side bar order and `DETAIL` matches the detail-page routes (MCA's are projects, purchase orders and vendors). Set both to my app's routes.
- In the stylesheets, classes for MCA-only screens (purchase orders, receiving, the PO lifecycle, coverage bars and so on) can stay. They do nothing unless used. Reuse them where my app has the same kind of thing.
- The shell's nav list, search placeholder, notifications and account menu are MCA's. Keep the structure and classes, and use my app's items.

---

## Appendix A: styles.css (base layer)

```css

:root{
  color-scheme: light;
  --navy-900:#1c1917; --navy-800:#2a241f; --navy-700:#3a3029; --navy-line:#3d342c;
  --text:#211d19; --text-2:#625950; --text-3:#8a7d6e;
  --bg:#f4eee5; --card:#fff; --border:#e5dccf; --border-strong:#d6cab8; --row-hover:#faf5ee;
  --accent:#a34a0a; --accent-hover:#8a3d08; --accent-weak:#faeedb;
  --green:#177a48; --green-bg:#e7f5ee;
  --amber:#7a5f00; --amber-bg:#fbf3cf;
  --red:#b42318; --red-bg:#fdecea;
  --blue-bg:#f7ecdc;
  --shadow:0 1px 2px rgba(42,34,24,.05);
  --shadow-lg:0 12px 32px rgba(42,34,24,.14), 0 2px 6px rgba(42,34,24,.06);
  --r:10px; --r-sm:7px;
}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font-size:13.5px;color:var(--text);background:var(--bg);-webkit-font-smoothing:antialiased;line-height:1.45}
button,input,select,textarea{font:inherit;color:inherit}
a{color:var(--accent);text-decoration:none}
.num{font-variant-numeric:tabular-nums;font-feature-settings:"tnum"}
.r{text-align:right}
.muted{color:var(--text-2)}
.faint{color:var(--text-3)}
svg.i{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;flex:none}

/* ---------- shell ---------- */
.app{display:grid;grid-template-columns:232px 1fr;min-height:100vh}
.side{background:var(--navy-900);color:#d4c7b4;display:flex;flex-direction:column;position:sticky;top:0;height:100vh}
.brand{display:flex;align-items:center;gap:10px;padding:16px 18px;height:56px;border-bottom:1px solid var(--navy-line)}
.logo{width:30px;height:30px;border-radius:7px;background:#fff;color:var(--navy-900);display:grid;place-items:center;font-weight:700;font-size:11px;letter-spacing:.02em}
.brand b{color:#fff;font-weight:600;font-size:13.5px;display:block}
.brand span{font-size:11.5px;color:#9a8b78}
.nav{padding:12px 10px;display:flex;flex-direction:column;gap:2px;flex:1}
.nav a{display:flex;align-items:center;gap:11px;padding:8px 10px;border-radius:7px;color:#d4c7b4;font-weight:500;font-size:13px}
.nav a:hover{background:var(--navy-800);color:#fff}
.nav a.on{background:var(--navy-700);color:#fff}
.nav a .cnt{margin-left:auto;background:#d6ac1c;color:#3a2600;font-size:11px;font-weight:600;border-radius:999px;padding:0 7px;line-height:18px}
.nav .sep{height:1px;background:var(--navy-line);margin:8px 6px}
.side-foot{padding:14px 18px;border-top:1px solid var(--navy-line);font-size:11.5px;color:#9a8b78}

.main{min-width:0;display:flex;flex-direction:column;overflow-x:clip}
.top{height:56px;background:var(--card);border-bottom:1px solid var(--border);display:flex;align-items:center;gap:14px;padding:0 24px;position:sticky;top:0;z-index:20}
.crumb{display:flex;align-items:center;gap:6px;color:var(--text-2);font-size:13px;white-space:nowrap;overflow:hidden}
.crumb b{color:var(--text);font-weight:600}
.search{margin-left:auto;display:flex;align-items:center;gap:8px;background:var(--bg);border:1px solid var(--border);border-radius:var(--r-sm);padding:0 10px;height:34px;width:320px;color:var(--text-3)}
.search input{border:0;background:transparent;outline:0;width:100%;color:var(--text)}
.search kbd{font-size:11px;border:1px solid var(--border-strong);border-radius:4px;padding:0 5px;color:var(--text-3);background:#fff}
.iconbtn{width:34px;height:34px;border-radius:var(--r-sm);border:1px solid transparent;background:transparent;display:grid;place-items:center;color:var(--text-2);cursor:pointer;position:relative}
.iconbtn:hover{background:var(--bg);border-color:var(--border)}
.dot{position:absolute;top:7px;right:8px;width:7px;height:7px;border-radius:50%;background:var(--red);border:2px solid #fff;box-sizing:content-box}
.avatar{width:32px;height:32px;border-radius:50%;background:var(--navy-700);color:#fff;display:grid;place-items:center;font-size:12px;font-weight:600}
.proto-note{background:#fbf3cf;border-bottom:1px solid #efe1a6;color:#5e4a00;font-size:12px;padding:6px 24px}

.page{padding:24px;max-width:1440px;width:100%;margin:0 auto}
.ph{display:flex;align-items:flex-start;gap:16px;margin-bottom:20px;flex-wrap:wrap}
.ph h1{font-size:22px;font-weight:600;margin:0 0 3px;letter-spacing:-.01em}
.ph p{margin:0;color:var(--text-2)}
.ph .acts{margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap}

/* ---------- controls ---------- */
.btn{display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 13px;border-radius:var(--r-sm);border:1px solid var(--border-strong);background:#fff;font-weight:500;cursor:pointer;white-space:nowrap;color:var(--text)}
.btn:hover{background:var(--row-hover)}
.btn.pri{background:var(--accent);border-color:var(--accent);color:#fff}
.btn.pri:hover{background:var(--accent-hover)}
.btn.ghost{border-color:transparent;background:transparent}
.btn.sm{height:28px;padding:0 10px;font-size:12.5px}
.btn.danger{color:var(--red)}
.sel{height:34px;border:1px solid var(--border-strong);border-radius:var(--r-sm);background:#fff;padding:0 30px 0 11px;appearance:none;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%235b6676' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 10px center;cursor:pointer}
.inp{height:34px;border:1px solid var(--border-strong);border-radius:var(--r-sm);background:#fff;padding:0 11px;width:100%;outline:0}
.inp:focus,.sel:focus,textarea.inp:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(180,83,9,.14)}
textarea.inp{height:auto;padding:8px 11px;resize:vertical;min-height:70px}
.inp[readonly]{background:var(--bg);color:var(--text-2)}
.seg{display:inline-flex;border:1px solid var(--border-strong);border-radius:var(--r-sm);overflow:hidden;background:#fff}
.seg button{border:0;background:transparent;height:32px;padding:0 12px;cursor:pointer;color:var(--text-2);font-weight:500}
.seg button.on{background:var(--accent-weak);color:var(--accent)}

/* ---------- cards & kpis ---------- */
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--r);box-shadow:var(--shadow)}
.card-h{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--border)}
.card-h h2{margin:0;font-size:13.5px;font-weight:600}
.card-h .sub{color:var(--text-2);font-size:12.5px}
.card-h .acts{margin-left:auto;display:flex;gap:6px}
.card-b{padding:16px 18px}
.grid{display:grid;gap:16px}
.g4{grid-template-columns:repeat(4,minmax(0,1fr))}
.g3{grid-template-columns:repeat(3,minmax(0,1fr))}
.g2{grid-template-columns:repeat(2,minmax(0,1fr))}
.g-7-5{grid-template-columns:minmax(0,7fr) minmax(0,5fr)}
.mb{margin-bottom:16px}
.kpi{padding:16px 18px}
.kpi .l{font-size:12.5px;color:var(--text-2);font-weight:500;display:flex;align-items:center;gap:6px}
.kpi .v{font-size:24px;font-weight:600;margin:6px 0 4px;letter-spacing:-.01em}
.kpi .v small{font-size:15px;color:var(--text-2);font-weight:500}
.kpi .s{font-size:12px;color:var(--text-2)}
.kpi .tag{width:8px;height:8px;border-radius:2px}
.strip{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));}
.strip.strip6{grid-template-columns:repeat(6,minmax(0,1fr))}
.strip>div{padding:14px 16px;border-right:1px solid var(--border)}
.strip>div:last-child{border-right:0}
.strip .l{font-size:11.5px;color:var(--text-2);font-weight:500;text-transform:uppercase;letter-spacing:.04em}
.strip .v{font-size:17px;font-weight:600;margin-top:4px}
.strip .s{font-size:11.5px;color:var(--text-2);margin-top:2px}

/* ---------- tables ---------- */
.tw{overflow:auto}
table.t{width:100%;border-collapse:separate;border-spacing:0;font-size:13px}
.t th{position:sticky;top:0;background:#fcf8f2;text-align:left;font-weight:500;font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--text-2);padding:9px 14px;border-bottom:1px solid var(--border);white-space:nowrap;z-index:1}
.t th.r{text-align:right}
.t td{padding:10px 14px;border-bottom:1px solid var(--border);white-space:nowrap;vertical-align:middle}
.t tr:last-child td{border-bottom:0}
.t tbody tr{cursor:pointer}
.t tbody tr:hover td{background:var(--row-hover)}
.t tbody tr.sel td{background:var(--accent-weak)}
.t td.desc{white-space:normal;min-width:220px;max-width:320px}
.t .pono{font-weight:600;color:var(--text)}
.t.tight td,.t.tight th{padding-left:10px;padding-right:10px}
.t.tight .meter{min-width:96px}
.t tfoot td{background:#fcf8f2;font-weight:600;border-top:1px solid var(--border);border-bottom:0;padding:10px 14px}
.void td{color:var(--text-3)}
.void .amt{text-decoration:line-through}
.toolbar{display:flex;gap:8px;align-items:center;padding:12px 14px;border-bottom:1px solid var(--border);flex-wrap:wrap}
.toolbar .search2{display:flex;align-items:center;gap:8px;border:1px solid var(--border-strong);border-radius:var(--r-sm);padding:0 10px;height:34px;width:260px;color:var(--text-3);background:#fff}
.toolbar .search2 input{border:0;outline:0;width:100%;background:transparent;color:var(--text)}
.toolbar .sp{flex:1}
.chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:999px;background:var(--accent-weak);color:var(--accent);font-size:12px;font-weight:500}
.foot{display:flex;align-items:center;padding:10px 14px;border-top:1px solid var(--border);color:var(--text-2);font-size:12.5px;gap:8px}
.foot .sp{flex:1}

/* ---------- badges ---------- */
.b{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:999px;font-size:11.5px;font-weight:500;white-space:nowrap;border:1px solid transparent}
.b::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.b.gray{background:#f2ebe0;color:#4f4740}
.b.amber{background:var(--amber-bg);color:var(--amber)}
.b.green{background:var(--green-bg);color:var(--green)}
.b.blue{background:var(--blue-bg);color:var(--info)}
.b.blueo{background:#fff;color:var(--info);border-color:#b9cbe0}
.b.dark{background:#e8e0d3;color:#302a25}
.b.red{background:var(--red-bg);color:var(--red)}
.b.redo{background:#fff;color:var(--red);border-color:#f4c4bf}
.b.plain::before{display:none}

/* ---------- meter ---------- */
.meter{display:flex;align-items:center;gap:8px;min-width:120px}
.meter .trk{flex:1;height:8px;border-radius:999px;background:var(--accent-weak);overflow:hidden;display:flex}
.meter .fill{height:100%;border-radius:999px;background:var(--accent)}
.meter .fill.amber{background:#c99a06}
.meter .fill.red{background:var(--red)}
.meter .pct{width:42px;text-align:right;font-size:12.5px;color:var(--text-2)}

/* ---------- chart ---------- */
.chart{position:relative;height:236px}
.chart svg{width:100%;height:100%;display:block;overflow:visible}
.chart .gl{stroke:#f0e9de;stroke-width:1}
.chart .ax{fill:var(--text-2);font-size:11.5px;font-family:inherit}
.chart .bar{fill:var(--accent)}
.chart .hit{fill:transparent;cursor:pointer}
.chart .hit:hover+.bar,.chart g.on .bar{fill:var(--accent-hover)}
.tip{position:absolute;pointer-events:none;background:#fff;border:1px solid var(--border);box-shadow:var(--shadow-lg);border-radius:8px;padding:8px 11px;font-size:12px;white-space:nowrap;transform:translate(-50%,-100%);display:none;z-index:5}
.tip b{display:block;font-size:13px}

/* ---------- lists ---------- */
.list{list-style:none;margin:0;padding:0}
.list li{display:flex;gap:12px;align-items:center;padding:11px 18px;border-bottom:1px solid var(--border)}
.list li:last-child{border-bottom:0}
.list .t1{font-weight:500}
.list .t2{font-size:12px;color:var(--text-2)}
.list .rt{margin-left:auto;text-align:right;white-space:nowrap}
.list .t1{white-space:nowrap}
.ico{width:30px;height:30px;border-radius:8px;display:grid;place-items:center;flex:none}
.ico.amber{background:var(--amber-bg);color:var(--amber)}
.ico.red{background:var(--red-bg);color:var(--red)}
.ico.blue{background:var(--blue-bg);color:var(--info)}
.ico.green{background:var(--green-bg);color:var(--green)}
.ico.gray{background:#f2ebe0;color:#4f4740}
.empty{padding:28px 18px;text-align:center;color:var(--text-2)}

/* ---------- tabs ---------- */
.tabs{display:flex;gap:2px;border-bottom:1px solid var(--border);margin-bottom:16px;overflow-x:auto}
.tabs a{padding:10px 12px;color:var(--text-2);font-weight:500;border-bottom:2px solid transparent;margin-bottom:-1px;white-space:nowrap}
.tabs a:hover{color:var(--text)}
.tabs a.on{color:var(--accent);border-bottom-color:var(--accent)}

/* ---------- project header ---------- */
.phead{display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap;margin-bottom:16px}
.phead h1{margin:0;font-size:22px;font-weight:600}
.meta{display:flex;gap:18px;flex-wrap:wrap;margin-top:6px;color:var(--text-2);font-size:12.5px}
.meta b{color:var(--text);font-weight:500}

/* ---------- drawer ---------- */
.scrim{position:fixed;inset:0;background:rgba(28,25,23,.28);z-index:40;display:none}
.drawer{position:fixed;top:0;right:0;bottom:0;width:480px;max-width:100%;background:#fff;box-shadow:var(--shadow-lg);z-index:41;transform:translateX(100%);transition:transform .22s ease;display:flex;flex-direction:column}
.drawer.open{transform:none}
.drawer .dh{padding:18px 20px;border-bottom:1px solid var(--border);display:flex;gap:10px;align-items:flex-start}
.drawer .db{padding:18px 20px;overflow:auto;flex:1}
.drawer .df{padding:14px 20px;border-top:1px solid var(--border);display:flex;gap:8px}
.kv{display:grid;grid-template-columns:140px 1fr;gap:8px 12px;font-size:13px}
.kv dt{color:var(--text-2)}
.kv dd{margin:0}
.flow{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--border);border-radius:var(--r);overflow:hidden;margin:16px 0}
.flow>div{padding:11px 12px;border-right:1px solid var(--border)}
.flow>div:last-child{border-right:0}
.flow .l{font-size:11px;color:var(--text-2);text-transform:uppercase;letter-spacing:.04em;font-weight:500}
.flow .v{font-weight:600;margin-top:3px}
.timeline{list-style:none;margin:0;padding:0;position:relative}
.timeline li{padding:0 0 14px 22px;position:relative;font-size:12.5px}
.timeline li::before{content:"";position:absolute;left:5px;top:5px;width:8px;height:8px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 3px var(--accent-weak)}
.timeline li::after{content:"";position:absolute;left:8.5px;top:16px;bottom:0;width:1px;background:var(--border)}
.timeline li:last-child::after{display:none}
.h4{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--text-2);margin:20px 0 10px}

/* ---------- form ---------- */
.form-wrap{display:grid;grid-template-columns:200px minmax(0,1fr) 320px;gap:20px;align-items:start}
.steps{position:sticky;top:80px;list-style:none;margin:0;padding:0}
.steps a{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:7px;color:var(--text-2);font-weight:500;font-size:13px}
.steps a:hover{background:#fff}
.steps a .n{width:22px;height:22px;border-radius:50%;border:1px solid var(--border-strong);display:grid;place-items:center;font-size:11.5px;background:#fff}
.steps a.done .n{background:var(--green-bg);border-color:transparent;color:var(--green)}
.fs{margin-bottom:16px;scroll-margin-top:80px}
.fs .card-h h2{display:flex;gap:8px;align-items:center}
.fs .card-h .n{width:22px;height:22px;border-radius:50%;background:var(--navy-900);color:#fff;display:grid;place-items:center;font-size:11.5px}
.fg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px 16px}
.f label{display:block;font-size:12.5px;font-weight:500;margin-bottom:5px}
.f label .req{color:var(--red)}
.f .hint{font-size:12px;color:var(--text-3);margin-top:4px}
.span2{grid-column:span 2}.span3{grid-column:span 3}
.li{display:grid;grid-template-columns:28px minmax(0,1fr) 34px;gap:12px;padding:14px 18px;border-bottom:1px solid var(--border);align-items:start}
.li:last-child{border-bottom:0}
.li-n{width:24px;height:24px;border-radius:6px;background:var(--bg);color:var(--text-2);display:grid;place-items:center;font-size:12px;font-weight:600;margin-top:22px}
.li-g{display:grid;gap:10px}
.li-a{display:grid;grid-template-columns:110px minmax(0,1fr) 170px;gap:10px}
.li-b{display:grid;grid-template-columns:repeat(5,minmax(0,1fr)) 120px;gap:10px}
.ll{display:block;font-size:11.5px;color:var(--text-2);font-weight:500;margin-bottom:4px}
.ll.r,.inp.r{text-align:right}
.li-tot .lt{height:34px;display:flex;align-items:center;justify-content:flex-end;font-weight:600;font-size:14px}
.li .iconbtn{margin-top:20px}
@media (max-width:760px){.li-a{grid-template-columns:1fr}.li-b{grid-template-columns:1fr 1fr 1fr}.li{grid-template-columns:minmax(0,1fr) 34px}.li-n{display:none}}
.sum{position:sticky;top:80px}
.sum .row{display:flex;justify-content:space-between;padding:6px 0;font-size:13px}
.sum .row span:first-child{color:var(--text-2)}
.sum .tot{border-top:1px solid var(--border);margin-top:8px;padding-top:12px;font-size:15px;font-weight:600}
.sum .tot span:first-child{color:var(--text)}
.exc{margin:6px 0 2px;padding-left:18px;font-size:12.5px;color:#7a1a12}
.exc.faint{color:var(--faint, #8a7d6e)}
.exc li{margin:2px 0}
.callout{display:flex;gap:10px;padding:11px 12px;border-radius:8px;font-size:12.5px;margin-top:14px}
.callout.amber{background:var(--amber-bg);color:#5e4a00}
.callout.blue{background:var(--blue-bg);color:var(--info)}
.callout.red{background:var(--red-bg);color:#7a1a12}
.drop{border:1.5px dashed var(--border-strong);border-radius:var(--r);padding:22px;text-align:center;color:var(--text-2);background:#fcf8f2}
.pnum{display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--bg);border-radius:8px;border:1px solid var(--border)}
.pnum code{white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:600;font-size:13.5px}

/* ---------- receiving ---------- */
.rcv{max-width:980px}
.rline{display:grid;grid-template-columns:minmax(0,1.6fr) repeat(3,90px) 130px 130px 110px;gap:12px;align-items:center;padding:14px 18px;border-bottom:1px solid var(--border)}
.rline.hd{font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--text-2);font-weight:500;background:#fcf8f2;padding:9px 18px}
.rline .qty{height:44px;font-size:16px;text-align:right;font-weight:600}
.rline .qty.err{border-color:var(--red);box-shadow:0 0 0 3px rgba(180,35,24,.12)}
.rline .lbl{display:none;font-size:11px;color:var(--text-2);text-transform:uppercase;letter-spacing:.04em}
.rem{font-weight:600}
.rem.zero{color:var(--green)}
.rem.over{color:var(--red)}
.pick{display:flex;gap:12px;align-items:center;padding:14px 18px;border-bottom:1px solid var(--border);cursor:pointer}
.pick:hover{background:var(--row-hover)}
.pick.on{background:var(--accent-weak)}

/* ---------- mobile tab bar ---------- */
.mbar{display:none}

/* ---------- responsive ---------- */
@media (max-width:1280px){
  .g-7-5{grid-template-columns:minmax(0,1fr)}
  .strip,.strip.strip6{grid-template-columns:repeat(4,minmax(0,1fr))}
  .strip>div:nth-child(4){border-right:0}
  .strip>div:nth-child(n+5){border-top:1px solid var(--border)}
  .form-wrap{grid-template-columns:minmax(0,1fr) 300px}
  .steps{display:none}
}
@media (max-width:1100px){
  .app{grid-template-columns:64px 1fr}
  .brand>div,.nav a span,.nav a .cnt,.side-foot{display:none}
  .brand{justify-content:center;padding:0}
  .nav a{justify-content:center}
  .g4{grid-template-columns:repeat(2,minmax(0,1fr))}
  .g-7-5,.g3{grid-template-columns:minmax(0,1fr)}
  .search{width:220px}
}
@media (max-width:760px){
  .app{grid-template-columns:1fr}
  .side{display:none}
  .top{padding:0 14px}
  .search{display:none}
  .page{padding:16px 14px 90px}
  .proto-note{padding:6px 14px}
  .g4,.g2{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
  .top .iconbtn:first-of-type{margin-left:auto}
  .ph .acts{margin-left:0;width:100%}
  .g4 .kpi .v{font-size:19px}
  .strip,.strip.strip6{grid-template-columns:1fr 1fr}
  .strip>div{border-right:0;border-top:1px solid var(--border)}
  .strip>div:nth-child(-n+2){border-top:0}
  .strip>div:nth-child(odd){border-right:1px solid var(--border)}
  .form-wrap{grid-template-columns:minmax(0,1fr)}
  .sum{position:static}
  .fg{grid-template-columns:1fr}
  .span2,.span3{grid-column:auto}
  .flow{grid-template-columns:1fr 1fr}
  .flow>div:nth-child(2){border-right:0}
  .flow>div:nth-child(n+3){border-top:1px solid var(--border)}
  .mbar{display:grid;grid-template-columns:repeat(5,1fr);position:fixed;bottom:0;left:0;right:0;background:#fff;border-top:1px solid var(--border);z-index:30;padding:6px 4px calc(6px + env(safe-area-inset-bottom))}
  .mbar a{display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;color:var(--text-2);padding:4px 0;font-weight:500}
  .mbar a.on{color:var(--accent)}
  .mbar svg.i{width:20px;height:20px}
  /* tables become cards */
  table.t.cards thead{display:none}
  table.t.cards,table.t.cards tbody,table.t.cards tr,table.t.cards td{display:block;width:100%}
  table.t.cards tfoot{display:none}
  table.t.cards tr{padding:12px 14px;border-bottom:1px solid var(--border);display:grid;grid-template-columns:1fr auto;gap:4px 10px}
  table.t.cards td{border:0;padding:0;white-space:normal;max-width:none;min-width:0}
  table.t.cards td.hm{display:none}
  table.t.cards td.desc{grid-column:1/-1;color:var(--text-2);font-size:12.5px}
  .rline{grid-template-columns:1fr 1fr;padding:14px}
  .rline.hd{display:none}
  .rline .item{grid-column:1/-1}
  .rline .lbl{display:block;margin-bottom:3px}
  .toolbar .search2{width:100%}
  .drawer{width:100%}
}

/* ---------- app additions ---------- */
.center{min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--bg)}
.stack{display:grid;gap:14px;grid-template-columns:minmax(0,1fr)}
.err{background:var(--red-bg);color:#7a1a12;border-radius:8px;padding:10px 12px;font-size:12.5px;white-space:pre-wrap}
.ok{background:var(--green-bg);color:#0f5132;border-radius:8px;padding:10px 12px;font-size:12.5px}
.spin{width:18px;height:18px;border:2px solid var(--border-strong);border-top-color:var(--accent);border-radius:50%;animation:sp .7s linear infinite;display:inline-block}
@keyframes sp{to{transform:rotate(360deg)}}
.loading{padding:40px;display:flex;justify-content:center}
.modal-bg{position:fixed;inset:0;background:rgba(28,25,23,.35);z-index:60;display:grid;place-items:center;padding:16px}
.modal{background:#fff;border-radius:12px;box-shadow:var(--shadow-lg);width:100%;max-width:460px;max-height:90vh;overflow:auto}
.modal.wide{max-width:720px}
.modal .mh{padding:18px 20px 0;font-weight:600;font-size:15px}
.modal .mb{padding:14px 20px}
.modal .mf{padding:14px 20px;display:flex;gap:8px;justify-content:flex-end;border-top:1px solid var(--border)}
.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--navy-900);color:#fff;padding:10px 16px;border-radius:8px;z-index:80;box-shadow:var(--shadow-lg);font-size:13px;max-width:90vw}
.toast.bad{background:var(--red)}
.btn:disabled{opacity:.55;cursor:not-allowed}
.notif{position:absolute;top:44px;right:0;width:360px;max-width:92vw;background:#fff;border:1px solid var(--border);border-radius:10px;box-shadow:var(--shadow-lg);z-index:50;max-height:70vh;overflow:auto;text-align:left}
.notif .list li{cursor:pointer;align-items:flex-start}
.notif .list li.unread{background:#fbf6ee}
.rel{position:relative}
.hdr-user{display:flex;align-items:center;gap:10px}
.menu{position:absolute;top:44px;right:0;background:#fff;border:1px solid var(--border);border-radius:10px;box-shadow:var(--shadow-lg);z-index:50;min-width:220px;padding:6px}
.menu .mi{display:block;width:100%;text-align:left;padding:8px 10px;border:0;background:none;border-radius:6px;cursor:pointer}
.menu .mi:hover{background:var(--bg)}
.chips{display:flex;gap:6px;flex-wrap:wrap}
.check{display:flex;align-items:center;gap:8px;padding:6px 0;font-size:13px}
.check input{width:16px;height:16px}
.doc{background:#fff}
@media print{
  .side,.top,.mbar,.no-print,.proto-note{display:none!important}
  .app{display:block}
  .page{padding:0;max-width:none}
  body{background:#fff}
  .card{box-shadow:none;border-color:#ccc}
  .print-only{display:block!important}
}
.print-only{display:none}

/* PO detail: wide document column, narrow side column */
.g-doc{grid-template-columns:minmax(0,2fr) minmax(300px,1fr)}
@media (max-width:1180px){.g-doc{grid-template-columns:minmax(0,1fr)}}
/* line entry: narrow qty/unit/percent boxes, wider price */
.li-b{grid-template-columns:minmax(0,1fr) 72px minmax(0,1.5fr) 76px 76px 120px}
@media (max-width:760px){.li-b{grid-template-columns:1fr 1fr 1fr}}
.idlink{font-weight:600;white-space:nowrap;font-variant-numeric:tabular-nums}
.idlink:hover{text-decoration:underline}
@media (max-width:760px){
  table.t.cards td[data-l]:not(.desc):not(:first-child)::before{content:attr(data-l);display:block;font-size:11px;color:var(--text-3);text-transform:uppercase;letter-spacing:.04em;margin-bottom:1px}
}
/* receipts list: text wraps, badge and Void drop below on narrow screens */
.rlist .t1,.rlist .t2{white-space:normal}
@media (max-width:760px){.rlist li{flex-wrap:wrap}.rlist li>div:first-child{flex-basis:100%}}
.docic{flex:none;width:34px;height:34px;border-radius:7px;display:grid;place-items:center;font-size:9.5px;font-weight:700;letter-spacing:.04em;background:var(--blue-bg);color:var(--info)}
.list li .m{flex:1}
.flat>.card{box-shadow:none;border:1px solid var(--border)}
/* ---------- reports ---------- */
.rpt-filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px}
.rpt-filters .sel,.rpt-filters .inp{width:auto;min-width:0}
.rpt td,.rpt th{white-space:nowrap}
.rpt td.desc{white-space:normal;min-width:140px}
.rpt tfoot td{font-weight:600;border-top:1px solid var(--border-strong);background:var(--row-hover)}
.lc{position:relative}
.lc-legend{display:flex;flex-wrap:wrap;gap:16px;font-size:12.5px;color:var(--text-2);margin-bottom:8px}
.lc-legend span{display:inline-flex;align-items:center;gap:6px}
.lc-legend i,.lc-tip-r i{display:inline-block;width:14px;height:2px;border-radius:1px}
.lc-plot{position:relative;outline:none;border-radius:6px}
.lc-plot:focus-visible{box-shadow:0 0 0 2px var(--accent)}
.lc-ax{font-size:11px;fill:var(--text-3);font-variant-numeric:tabular-nums}
.lc-tip{position:absolute;top:8px;width:200px;pointer-events:none;background:#fff;border:1px solid var(--border);border-radius:8px;box-shadow:var(--shadow-lg);padding:8px 10px;font-size:12px}
.lc-tip-h{color:var(--text-2);margin-bottom:4px}
.lc-tip-r{display:flex;align-items:center;gap:8px;padding:1px 0}
.lc-tip-r b{font-weight:600;color:var(--text)}
.lc-tip-r span{color:var(--text-2);margin-left:auto}
@media (max-width:760px){.rpt td,.rpt th{white-space:normal}}
.notif-f{display:flex;justify-content:space-between;padding:10px 14px;border-top:1px solid var(--border);font-size:13px;position:sticky;bottom:0;background:#fff}
.nlist li{display:flex;gap:12px;align-items:flex-start;padding:12px 16px;border-bottom:1px solid var(--border)}
.nlist li:last-child{border-bottom:0}
.nlist li.unread{background:#fbf6ee}
.nlist .ndot{width:8px;height:8px;border-radius:50%;background:var(--accent);margin-top:6px;flex:none}
.nlist .ndot.off{background:transparent}
.nlist .nmain{flex:1;min-width:0}
.nlist .nmain a,.nlist .nmain .t1{font-weight:500;color:var(--text)}
.nlist .nacts{flex:none}
.pref{display:flex;gap:16px;align-items:flex-start;padding:14px 16px;border-bottom:1px solid var(--border)}
.pref:last-child{border-bottom:0}
.pref .pmain{flex:1}
.pref .pchecks{display:flex;flex-direction:column;gap:6px;min-width:150px}
.pref .pchecks .check{white-space:nowrap}
```

## Appendix B: theme.css (the look and motion; load after styles.css)

```css
/* MCA Procurement visual system: "warm workshop" (stone frame, paper sheets, amber accent).
   Loaded after styles.css. It re-skins the same class names, so every screen changes look
   without any change to what it does.  */

:root{
  /* ink: the frame */
  --ink-950:#0f0d0b; --ink-900:#1a1714; --ink-850:#201c18; --ink-800:#28231e; --ink-700:#3a322a;
  --ink-line:rgba(214,192,160,.13); --ink-line-2:rgba(214,192,160,.22);
  --ink-text:#f3ece0; --ink-text-2:#c4b6a2; --ink-text-3:#a39584;
  --signal:#e3a04f;           /* blue light on ink */
  --brass:#d99b52;            /* metallic detail, used sparingly */

  /* sheet: where the work happens */
  --bg:#f3ece1; --card:#fff; --sheet-2:#f9f4ec;
  --text:#1c1917; --text-2:#57514a; --text-3:#675d54;
  --border:#e4dacb; --border-strong:#d3c6b2; --row-hover:#faf4ea;
  --accent:#a3480b; --accent-hover:#87390a; --accent-weak:#fbefdc;
  --navy-900:var(--ink-900); --navy-800:var(--ink-800); --navy-700:var(--ink-700); --navy-line:var(--ink-line);
  --green:#127a47; --green-bg:#e5f5ec; --amber:#7a5f00; --amber-bg:#fbf3cf; --red:#b42318; --red-bg:#fdecea; --blue-bg:#e3ebf2; --info:#1f4f7a;

  --shadow:0 1px 2px rgba(42,34,24,.04), 0 6px 20px -12px rgba(42,34,24,.10);
  --shadow-lg:0 24px 60px -18px rgba(15,13,11,.35), 0 4px 14px rgba(15,13,11,.08);
  --r:14px; --r-sm:9px;

  --font:"Schibsted Grotesk Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --serif:"Fraunces Variable", Georgia, "Times New Roman", serif;
  --mono:"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;

  /* motion tokens: durations */
  --d-hover:180ms; --d-focus:220ms; --d-menu:220ms; --d-modal:340ms; --d-tab:320ms;
  --d-page:560ms; --d-shared:620ms; --d-entry:820ms; --d-cinema:980ms;
  /* motion tokens: easing */
  --e-out:cubic-bezier(.16,1,.3,1);       /* arrivals: fast start, long settle */
  --e-in:cubic-bezier(.55,0,.75,.2);      /* departures */
  --e-move:cubic-bezier(.65,0,.35,1);     /* things that travel: symmetric */
  --e-ui:cubic-bezier(.2,.7,.2,1);        /* hover, focus, small state changes */
  --stagger:45ms;
}

body{font-family:var(--font);font-size:14px;line-height:1.55;letter-spacing:0;background:var(--bg);font-optical-sizing:auto}
.num,.v,.r{font-variant-numeric:tabular-nums}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
input.sr:focus-visible+label.btn{outline:2px solid currentColor;outline-offset:2px}
::selection{background:rgba(180,83,9,.18)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
a{transition:color var(--d-hover) var(--e-ui)}

/* ---------- frame: side bar, top bar and header band are one dark environment ---------- */
.app{background:var(--ink-900);grid-template-columns:248px 1fr}
.side{background:linear-gradient(180deg,var(--ink-950),var(--ink-900) 40%);border-right:1px solid var(--ink-line);color:var(--ink-text-2)}
.brand{height:64px;border-bottom:1px solid var(--ink-line);gap:12px;padding:0 20px}
.logo{width:34px;height:34px;border-radius:9px;background:linear-gradient(145deg,#3a3029,#1a1612);color:var(--ink-text);
  box-shadow:inset 0 0 0 1px var(--ink-line-2), 0 6px 18px -6px rgba(0,0,0,.6);font-family:var(--mono);font-size:10px;font-weight:600;letter-spacing:.04em;position:relative}
.logo::after{content:"";position:absolute;left:8px;right:8px;bottom:6px;height:1.5px;border-radius:1px;background:var(--brass);opacity:.9}
.brand b{font-weight:600;letter-spacing:-.01em;font-size:14px}
.brand span{color:var(--ink-text-3);font-size:11.5px}
.nav{padding:14px 12px;gap:1px}
.nav a{position:relative;padding:9px 12px;border-radius:10px;color:var(--ink-text-2);font-size:13px;transition:color var(--d-hover) var(--e-ui),background var(--d-hover) var(--e-ui)}
.nav a:hover{background:rgba(214,192,160,.07);color:var(--ink-text)}
.nav a.on{background:transparent;color:#fff}
.nav a .ind{position:absolute;inset:0;border-radius:10px;background:linear-gradient(90deg,rgba(227,160,79,.18),rgba(227,160,79,.05));
  box-shadow:inset 0 0 0 1px rgba(227,160,79,.22);view-transition-name:nav-ind;z-index:-1}
.nav a .ind::before{content:"";position:absolute;left:-12px;top:9px;bottom:9px;width:3px;border-radius:0 3px 3px 0;background:var(--signal);box-shadow:0 0 14px var(--signal)}
.nav a{isolation:isolate}
.nav a .cnt{background:var(--brass);color:#22180a}
.nav .sep{background:var(--ink-line)}
.side-foot{border-top:1px solid var(--ink-line);color:var(--ink-text-3);font-family:var(--mono);font-size:10.5px;letter-spacing:.08em;text-transform:uppercase}

.main{background:var(--bg)}
.top{height:64px;background:var(--ink-900);border-bottom:1px solid var(--ink-line);padding:0 28px}
.crumb{color:var(--ink-text-3)}
.crumb a.muted,.crumb .muted{color:var(--ink-text-2)}
.crumb a:hover{color:#fff}
.crumb b{color:var(--ink-text);font-weight:500}
.search{background:rgba(214,192,160,.06);border-color:var(--ink-line);color:var(--ink-text-3);border-radius:10px;height:36px;transition:border-color var(--d-focus) var(--e-ui),background var(--d-focus) var(--e-ui),width var(--d-focus) var(--e-ui)}
.search input{color:var(--ink-text)}
.search input::placeholder{color:var(--ink-text-3)}
.search:focus-within{border-color:rgba(227,160,79,.55);background:rgba(214,192,160,.1);box-shadow:0 0 0 3px rgba(227,160,79,.14)}
.iconbtn{color:var(--ink-text-2);border-radius:10px;transition:background var(--d-hover) var(--e-ui),color var(--d-hover) var(--e-ui)}
.iconbtn:hover{background:rgba(214,192,160,.08);border-color:var(--ink-line);color:#fff}
.top .iconbtn .dot{border-color:var(--ink-900);background:#ff6b5e}
.avatar{background:linear-gradient(145deg,#7a4b1e,#3b3128);box-shadow:inset 0 0 0 1px var(--ink-line-2);font-family:var(--mono);font-size:11px;letter-spacing:.02em}

/* The header band: each page's title sits on the dark frame, over a faint blueprint grid,
   and the first thing on the page overlaps its lower edge like a sheet laid on a desk. */
.main{container-type:inline-size;container-name:main}
.page{--gutter:max(28px,calc((100cqw - 1424px) / 2));padding:0 var(--gutter) 40px;max-width:none}
.ph{position:relative;isolation:isolate;margin:0 calc(-1 * var(--gutter)) -34px;padding:34px var(--gutter) 62px;color:var(--text);view-transition-name:page-head;align-items:flex-end;
  /* matte beige: a soft warm light from the upper right, a gentle falloff, film grain. No lines, no gloss. */
  background:
    radial-gradient(1100px 340px at 82% -80px,rgba(255,250,240,.75),transparent 68%),
    radial-gradient(800px 280px at 0% 130%,rgba(150,120,80,.12),transparent 70%),
    linear-gradient(180deg,#ebe2d3,#e3d8c6 90%);
  box-shadow:inset 0 -1px 0 rgba(120,100,70,.12)}
.ph::before{content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .5 0 0 0 0 .45 0 0 0 0 .4 0 0 0 .55 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E") 0 0/180px 180px;opacity:.35;mix-blend-mode:multiply}
.ph::after{content:"";position:absolute;left:var(--gutter);bottom:44px;width:56px;height:2px;border-radius:2px;background:var(--accent);opacity:.75}
.ph h1{font-size:30px;font-weight:600;letter-spacing:-.028em;line-height:1.12;margin:0 0 8px;color:#1c1917;text-wrap:balance}
.ph h1.num{font-family:var(--mono);font-weight:500;letter-spacing:-.02em}
.ph p{color:#4f4740;max-width:780px;text-wrap:pretty}
.ph p b{color:#1c1917}
.ph a:not(.btn){color:#87390a}
.ph a:not(.btn):hover{color:#5c2706}
.ph .btn:not(.pri){background:rgba(255,253,249,.7);border-color:rgba(120,100,70,.22)}
.ph .btn:not(.pri):hover{background:#fffdf9}
.ph + .loading,.ph + .err,.ph + .tabs{position:relative;z-index:1}
.ph + .loading{background:var(--card);border-radius:var(--r);box-shadow:var(--shadow);margin-bottom:16px}
/* placeholder header while a detail page loads: same band, bars where the title and line go */
.ph-wait .sk{display:block;border-radius:6px;background:rgba(120,100,70,.13)}
.ph-wait .sk-h{width:240px;max-width:70%;height:32px;margin:2px 0 14px}
.ph-wait .sk-p{width:420px;max-width:80%;height:14px;margin-bottom:6px}
.ph + .err{box-shadow:var(--shadow)}
.ph ~ *{position:relative}

/* ---------- controls ---------- */
.btn{height:36px;border-radius:10px;font-weight:500;letter-spacing:-.005em;border-color:var(--border-strong);
  transition:background var(--d-hover) var(--e-ui),border-color var(--d-hover) var(--e-ui),box-shadow var(--d-hover) var(--e-ui),transform 120ms var(--e-ui),color var(--d-hover) var(--e-ui)}
.btn:hover{background:var(--sheet-2);border-color:#c4b6a2}
.btn:active:not(:disabled){transform:translateY(1px)}
.btn.pri{background:var(--accent);border-color:var(--accent);box-shadow:0 1px 2px rgba(110,50,10,.2),0 8px 18px -10px rgba(110,50,10,.55)}
.btn.pri:hover{background:var(--accent-hover);border-color:var(--accent-hover)}
.btn.ghost{color:var(--text-2)}
.btn.ghost:hover{color:var(--text);background:var(--sheet-2)}
.btn.sm{height:30px;border-radius:8px}
.inp,.sel{height:36px;border-radius:10px;transition:border-color var(--d-focus) var(--e-ui),box-shadow var(--d-focus) var(--e-ui),background var(--d-focus) var(--e-ui)}
.inp:hover,.sel:hover{border-color:#bdae99}
.inp:focus,.sel:focus,textarea.inp:focus{border-color:var(--accent);box-shadow:0 0 0 4px rgba(180,83,9,.13)}
.seg{border-radius:10px}
.f label{color:var(--text);letter-spacing:-.003em}

/* ---------- cards ---------- */
.card{border-radius:var(--r);border-color:var(--border);box-shadow:var(--shadow)}
.card-h{padding:15px 20px;border-bottom-color:var(--border)}
.card-h h2{font-size:14px;font-weight:600;letter-spacing:-.012em}
.card-b{padding:18px 20px}
.grid{gap:18px}

/* Financial figures. A row of KPIs reads as one ledger strip: a single surface with
   hairline dividers, the first figure set larger as the lead. */
.kpi{padding:18px 22px 20px}
.kpi .l{font-size:11px;text-transform:uppercase;letter-spacing:.075em;color:var(--text-3);font-weight:600}
.kpi .tag{width:3px;height:12px;border-radius:2px}
.kpi .v{display:block;font-size:28px;font-weight:550;letter-spacing:-.035em;margin:10px 0 6px;line-height:1.05}
.kpi .s{color:var(--text-2)}
.grid.g4:has(> .kpi){gap:0;background:var(--card);border:1px solid var(--border);border-radius:16px;box-shadow:var(--shadow);overflow:hidden}
.grid.g4 > .kpi{border:0;border-radius:0;box-shadow:none;border-left:1px solid var(--border);background:transparent}
.grid.g4 > .kpi:first-child{border-left:0;background:linear-gradient(180deg,#fdf9f3,#f9f3e9)}
.grid.g4 > .kpi:first-child .v{font-size:34px}
.strip>div{padding:16px 18px}
.strip .l{font-size:10.5px;letter-spacing:.075em;color:var(--text-3);font-weight:600}
.strip .v{font-size:20px;font-weight:550;letter-spacing:-.03em;margin-top:6px}

/* ---------- tables: spreadsheet density, ledger finish ---------- */
table.t{font-size:13px}
.t th{background:var(--sheet-2);font-size:10.5px;letter-spacing:.08em;font-weight:600;color:var(--text-3);padding:10px 16px;border-bottom-color:var(--border)}
.t td{padding:11px 16px;border-bottom-color:#efe8dc;transition:background var(--d-hover) var(--e-ui)}
.t tbody tr:hover td{background:var(--row-hover)}
.t tbody tr:hover td:first-child{box-shadow:inset 2px 0 0 var(--accent)}
.t tfoot td{background:var(--sheet-2);border-top-color:var(--border-strong)}
.idlink,.t .pono,.pnum code{font-family:var(--mono);font-weight:500;font-size:12.5px;letter-spacing:-.01em}
.toolbar{padding:12px 16px}
.toolbar .search2{border-radius:10px;height:36px}

/* ---------- badges, meters ---------- */
.b{height:22px;border-radius:7px;font-weight:550;letter-spacing:.005em;padding:0 8px}
.b::before{width:5px;height:5px}
.meter .trk{height:6px;background:#ebe3d6}
.meter .fill{background:linear-gradient(90deg,#cf7f30,#b45309);transform-origin:left;animation:fill-in var(--d-entry) var(--e-out) backwards}
.meter .fill.amber{background:linear-gradient(90deg,#f0a51c,#c99a06)}
.meter .fill.red{background:linear-gradient(90deg,#e0483b,#b42318)}
@keyframes fill-in{from{transform:scaleX(0)}}

/* ---------- tabs: a segmented bar that sits on the band's edge ---------- */
.tabs{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:4px;gap:2px;box-shadow:var(--shadow);margin-bottom:18px;scrollbar-width:none}
.tabs a{border:0;margin:0;padding:8px 14px;border-radius:8px;color:var(--text-2);transition:background var(--d-tab) var(--e-out),color var(--d-hover) var(--e-ui)}
.tabs a:hover{background:var(--sheet-2);color:var(--text)}
.tabs a.on{background:var(--ink-900);color:#fff;box-shadow:0 4px 12px -6px rgba(15,13,11,.6)}

/* ---------- lists & timelines ---------- */
.list li{padding:12px 20px;transition:background var(--d-hover) var(--e-ui)}
.timeline li::before{background:var(--ink-900);box-shadow:0 0 0 3px #fff,0 0 0 4px var(--border-strong)}
.timeline li:first-child::before{background:var(--accent);box-shadow:0 0 0 3px #fff,0 0 0 4px rgba(180,83,9,.35)}
.timeline li::after{background:linear-gradient(var(--border-strong),var(--border))}

/* ---------- overlays ---------- */
.modal-bg,.scrim{background:rgba(15,13,11,.46);backdrop-filter:blur(6px) saturate(.9);-webkit-backdrop-filter:blur(6px) saturate(.9);animation:fade-in var(--d-modal) var(--e-out)}
.modal{border-radius:18px;box-shadow:var(--shadow-lg),0 0 0 1px rgba(15,13,11,.06);animation:rise-in var(--d-modal) var(--e-out)}
.modal .mh{font-size:16px;letter-spacing:-.015em;padding:20px 22px 0}
.modal .mb{padding:16px 22px}.modal .mf{padding:14px 22px;background:var(--sheet-2);border-top-color:var(--border)}
.drawer{transition:transform var(--d-modal) var(--e-out);border-radius:18px 0 0 18px}
.notif,.menu{border-radius:14px;box-shadow:var(--shadow-lg),0 0 0 1px rgba(15,13,11,.05);border-color:transparent;transform-origin:top right;animation:pop-in var(--d-menu) var(--e-out)}
.toast{background:var(--ink-900);border-radius:12px;box-shadow:var(--shadow-lg),inset 0 0 0 1px var(--ink-line-2);animation:toast-in var(--d-modal) var(--e-out)}
@keyframes fade-in{from{opacity:0}}
@keyframes rise-in{from{opacity:0;transform:translateY(10px) scale(.975)}}
@keyframes pop-in{from{opacity:0;transform:translateY(-6px) scale(.97)}}
@keyframes toast-in{from{opacity:0;transform:translate(-50%,12px)}}

/* ---------- content reveal: when a screen's data arrives, its parts settle in order ---------- */
.page > :not(.ph){animation:settle var(--d-page) var(--e-out) backwards}
.page > :nth-child(3){animation-delay:calc(var(--stagger) * 1)}
.page > :nth-child(4){animation-delay:calc(var(--stagger) * 2)}
.page > :nth-child(5){animation-delay:calc(var(--stagger) * 3)}
.page > :nth-child(n+6){animation-delay:calc(var(--stagger) * 4)}
.grid > *{animation:settle var(--d-page) var(--e-out) backwards}
.grid > :nth-child(2){animation-delay:calc(var(--stagger) * 1)}
.grid > :nth-child(3){animation-delay:calc(var(--stagger) * 2)}
.grid > :nth-child(n+4){animation-delay:calc(var(--stagger) * 3)}
.grid.g4:has(> .kpi) > *{animation:none}
@keyframes settle{from{opacity:0;transform:translateY(12px)}}
.loading{animation:fade-in 300ms var(--e-ui) 120ms backwards}
.spin{border-color:var(--border);border-top-color:var(--accent)}

/* ---------- workspace transitions (driven by lib/motion.ts) ---------- */
.side{view-transition-name:frame-side}
.top{view-transition-name:frame-top}
.mbar{view-transition-name:frame-mbar}
:root[data-hero] .ph{view-transition-name:hero}
/* The first block under the header overlaps the header's lower edge. It gets its own layer
   (painted above the header's) and moves with the page, so the header never covers it mid-transition. */
.ph + *{view-transition-name:page-lead}
::view-transition-group(*){animation-duration:var(--d-page);animation-timing-function:var(--e-out)}
::view-transition-group(frame-side),::view-transition-group(frame-top),::view-transition-group(frame-mbar){animation:none}
::view-transition-old(frame-side),::view-transition-old(frame-top),::view-transition-old(frame-mbar){animation:none;opacity:0}
::view-transition-new(frame-side),::view-transition-new(frame-top),::view-transition-new(frame-mbar){animation:none}
::view-transition-group(nav-ind){animation-duration:var(--d-shared);animation-timing-function:var(--e-move)}
/* The old screen leaves fast (ease-out, so it's mostly gone in the first ~100ms) and the new one
   starts just after. With both at once the two pages showed through each other mid-way. */
::view-transition-old(root),::view-transition-old(page-lead){animation:calc(var(--d-page) * .4) var(--e-out) both vt-old}
::view-transition-new(root),::view-transition-new(page-lead){animation:calc(var(--d-page) * .85) var(--e-out) calc(var(--d-page) * .15) both vt-new}
::view-transition-old(page-head){animation:calc(var(--d-page) * .3) var(--e-out) both head-out}
::view-transition-new(page-head){animation:calc(var(--d-page) * .8) var(--e-out) calc(var(--d-page) * .2) both head-in}
::view-transition-image-pair(page-head),::view-transition-image-pair(hero){overflow:hidden}
::view-transition-old(page-head),::view-transition-new(page-head){height:100%;object-fit:none;object-position:left bottom}

/* deeper: the next screen comes toward you; the current one recedes */
:root[data-vt=deeper]::view-transition-old(root),:root[data-vt=deeper]::view-transition-old(page-lead){animation-name:recede}
:root[data-vt=deeper]::view-transition-new(root),:root[data-vt=deeper]::view-transition-new(page-lead){animation-name:approach}
/* back out: the reverse */
:root[data-vt=back]::view-transition-old(root),:root[data-vt=back]::view-transition-old(page-lead){animation-name:withdraw}
:root[data-vt=back]::view-transition-new(root),:root[data-vt=back]::view-transition-new(page-lead){animation-name:return}
/* sideways between sections */
:root[data-vt=right]::view-transition-old(root),:root[data-vt=right]::view-transition-old(page-lead){animation-name:out-left}
:root[data-vt=right]::view-transition-new(root),:root[data-vt=right]::view-transition-new(page-lead){animation-name:in-right}
:root[data-vt=left]::view-transition-old(root),:root[data-vt=left]::view-transition-old(page-lead){animation-name:out-right}
:root[data-vt=left]::view-transition-new(root),:root[data-vt=left]::view-transition-new(page-lead){animation-name:in-left}
/* tabs on one screen: the header holds still, only the content changes */
:root[data-vt=tab]::view-transition-group(page-head){animation:none}
:root[data-vt=tab]::view-transition-old(page-head){animation:none;opacity:0}
:root[data-vt=tab]::view-transition-new(page-head){animation:none}
:root[data-vt=tab]::view-transition-old(root){animation:160ms var(--e-in) both vt-old}
:root[data-vt=tab]::view-transition-new(root){animation:var(--d-tab) var(--e-out) both tab-in}
/* on a tab change the tab bar (or whatever sits under the header) holds still, like the header */
:root[data-vt=tab]::view-transition-group(page-lead){animation:none}
:root[data-vt=tab]::view-transition-old(page-lead){animation:none;opacity:0}
:root[data-vt=tab]::view-transition-new(page-lead){animation:none}

/* entering a project, PO or vendor: the row pressed grows into the new header */
::view-transition-group(hero){animation-duration:var(--d-entry);animation-timing-function:var(--e-move);background:var(--ink-900);border-radius:12px;box-shadow:var(--shadow-lg)}
::view-transition-old(hero){animation:calc(var(--d-entry) * .35) var(--e-in) both fade-out;height:100%;object-fit:none;object-position:left center}
::view-transition-new(hero){animation:calc(var(--d-entry) * .6) var(--e-out) calc(var(--d-entry) * .32) both fade-in;height:100%;object-fit:none;object-position:left bottom}
:root[data-hero]::view-transition-new(root),:root[data-hero]::view-transition-new(page-lead){animation:var(--d-entry) var(--e-out) both approach-late}

@keyframes vt-old{to{opacity:0}}
@keyframes vt-new{from{opacity:0}}
@keyframes head-out{to{opacity:0;transform:translateY(-10px)}}
@keyframes head-in{from{opacity:0;transform:translateY(14px)}}
@keyframes recede{to{opacity:0;transform:scale(.965) translateY(-6px);filter:blur(2px)}}
@keyframes approach{from{opacity:0;transform:scale(1.025) translateY(16px)}}
@keyframes approach-late{0%,30%{opacity:0;transform:translateY(22px)}}
@keyframes withdraw{to{opacity:0;transform:scale(1.02) translateY(12px)}}
@keyframes return{from{opacity:0;transform:scale(.975) translateY(-8px)}}
@keyframes out-left{to{opacity:0;transform:translateX(-36px)}}
@keyframes in-right{from{opacity:0;transform:translateX(44px)}}
@keyframes out-right{to{opacity:0;transform:translateX(36px)}}
@keyframes in-left{from{opacity:0;transform:translateX(-44px)}}
@keyframes tab-in{from{opacity:0;transform:translateY(8px)}}
@keyframes fade-out{to{opacity:0}}

/* ---------- small screens ---------- */
@media (max-width:1100px){.app{grid-template-columns:68px 1fr}.nav a .ind::before{display:none}.brand{padding:0;justify-content:center}.nav{padding:14px 10px}.nav a{justify-content:center;padding:10px}}
@media (max-width:900px){
}
@media (max-width:760px){
  .app{grid-template-columns:minmax(0,1fr)}
  .top{padding:0 14px}
  .page{--gutter:14px;padding:0 var(--gutter) 92px}
  .ph{padding:22px var(--gutter) 54px}
  .ph h1{font-size:23px}
  .ph::after{bottom:38px}
  .grid.g4 > .kpi{border-left:0;border-top:1px solid var(--border)}
  .grid.g4 > .kpi:nth-child(-n+2){border-top:0}
  .grid.g4 > .kpi:nth-child(even){border-left:1px solid var(--border)}
  .grid.g4 > .kpi:first-child .v{font-size:24px}
  .kpi{padding:14px 16px}
  .mbar{background:rgba(26,23,20,.94);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-top-color:var(--ink-line)}
  .mbar a{color:var(--ink-text-3)}
  .mbar a.on{color:#fff}
  .drawer{border-radius:0}
}

/* ---------- reduced motion: no movement, nothing withheld ---------- */
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation-duration:1ms!important;animation-delay:0ms!important;animation-iteration-count:1!important;transition-duration:1ms!important}
  ::view-transition-group(*),::view-transition-old(*),::view-transition-new(*){animation:none!important}
}

@media print{
  .app,.main{background:#fff}
  .ph{color:#000;margin:0 0 16px;padding:0}
  .ph{background:none}.ph::after,.ph::before{display:none}
  .ph h1{color:#000}.ph p{color:#333}
  .page > *,.grid > *{animation:none!important}
}

/* ---------- financial theatre ---------- */
.v.bad{color:var(--red)}
.strip .share{height:3px;margin-top:9px;background:#ebe3d6;border-radius:2px;overflow:hidden;max-width:140px}
.strip .share i{display:block;height:100%;background:var(--accent);border-radius:2px;transform-origin:left;animation:fill-in var(--d-entry) var(--e-out) backwards;animation-delay:.18s}
.ledger>div:first-child .v{font-size:24px}

.lifecycle{padding:18px 22px 16px;overflow-x:auto}
.lifecycle ol{list-style:none;margin:0;padding:0;display:grid;grid-auto-flow:column;grid-auto-columns:minmax(104px,1fr);min-width:max-content;width:100%}
.lifecycle li{position:relative;display:flex;flex-direction:column;gap:3px;padding-top:22px;padding-right:10px;min-width:0}
.lifecycle li::before{content:"";position:absolute;top:6px;left:12px;right:-2px;height:2px;background:#e6ddcf}
.lifecycle li:last-child::before{display:none}
.lifecycle li.done::before,.lifecycle li.part::before{background:linear-gradient(90deg,var(--accent),#d99b52);transform-origin:left;animation:fill-in var(--d-entry) var(--e-out) backwards;animation-delay:calc(var(--i) * 70ms + .1s)}
.lifecycle .dot{position:absolute;top:0;left:0;width:14px;height:14px;border-radius:50%;background:#fff;border:2px solid #d5c9b7;box-sizing:border-box;z-index:1}
.lifecycle .done .dot{background:var(--accent);border-color:var(--accent);box-shadow:0 0 0 4px rgba(180,83,9,.12)}
.lifecycle .part .dot{background:linear-gradient(90deg,var(--accent) 50%,#fff 50%);border-color:var(--accent)}
.lifecycle .now .dot{border-color:var(--accent);box-shadow:0 0 0 4px rgba(180,83,9,.14);animation:pulse-ring 2.2s var(--e-ui) infinite}
.lifecycle .end .dot{background:var(--red);border-color:var(--red)}
.lifecycle .k{font-size:12.5px;font-weight:600;color:var(--text)}
.lifecycle .todo .k{color:var(--text-3);font-weight:500}
.lifecycle .now .k{color:var(--accent)}
.lifecycle .end .k{color:var(--red)}
.lifecycle .d{font-size:11.5px;color:var(--text-3);font-variant-numeric:tabular-nums;min-height:15px}
.lifecycle .a{font-size:12px;color:var(--text-2)}
@keyframes pulse-ring{0%,100%{box-shadow:0 0 0 4px rgba(180,83,9,.14)}50%{box-shadow:0 0 0 7px rgba(180,83,9,.05)}}

.coverage{padding:18px 22px 20px}
.cov-h{display:flex;justify-content:space-between;align-items:flex-end;gap:20px;flex-wrap:wrap;margin-bottom:14px}
.cov-h .l{font-size:10.5px;letter-spacing:.075em;text-transform:uppercase;color:var(--text-3);font-weight:600}
.cov-big{font-size:30px;font-weight:600;letter-spacing:-.03em;margin-top:4px;color:var(--text)}
.cov-big>span:last-child{font-size:13px;font-weight:500;letter-spacing:0;color:var(--text-2);margin-left:4px}
.cov-legend{display:flex;gap:26px;margin:0;flex-wrap:wrap}
.cov-legend dt{font-size:12px;color:var(--text-2);display:flex;align-items:center;gap:7px}
.cov-legend dd{margin:3px 0 0 17px;font-size:15px;font-weight:600;color:var(--text)}
.cov-legend dd.bad{color:var(--red)}
.cov-legend i{width:10px;height:10px;border-radius:3px;display:inline-block}
.cov-bar{position:relative;display:flex;gap:2px;height:12px}
.cov-bar>i{display:block;height:100%;border-radius:4px;min-width:0;transform-origin:left;animation:fill-in var(--d-entry) var(--e-out) backwards}
.cov-bar>i:nth-child(2){animation-delay:.12s}
.cov-bar>i:nth-child(3){animation-delay:.24s}
.c1{background:var(--accent)}
.c2{background:repeating-linear-gradient(135deg,#e7b57a 0 4px,#ecc999 4px 8px)}
.c0{background:#e8dfd1}
.cov-bar .cap{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--red);border-radius:1px}
@media (prefers-reduced-motion: reduce){
  .lifecycle .now .dot{animation:none}
  .lifecycle li::before,.strip .share i,.cov-bar>i{animation:none}
}
@media print{.coverage{break-inside:avoid}}
.mini-cov{display:flex;align-items:center;gap:10px}
.mini-cov .cov-bar{flex:1;height:6px;gap:2px}
.mini-cov .cov-bar>i{border-radius:3px}
.mini-cov .pct{font-size:12px;color:var(--text-2);min-width:34px;text-align:right}
.mini-cov .pct.bad{color:var(--red)}
.cov-key{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--text-3);margin-right:8px}
.cov-key i{width:9px;height:9px;border-radius:2px;display:inline-block;margin-left:6px}
@media (max-width:760px){.cov-key{display:none}}

/* ---------- dashboard & project compositions ---------- */
.ph .eyebrow{font-size:11.5px;letter-spacing:.14em;text-transform:uppercase;color:#87390a;margin-bottom:6px}
.secnav{position:sticky;top:64px;z-index:5;display:flex;gap:4px;margin:0 0 14px;padding:5px;width:max-content;max-width:100%;overflow-x:auto;
  background:rgba(255,255,255,.86);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid var(--border);border-radius:11px;box-shadow:0 4px 14px rgba(26,23,20,.06)}
.secnav button{border:0;background:none;font:inherit;font-size:13px;font-weight:500;color:var(--text-2);padding:6px 12px;border-radius:7px;cursor:pointer;white-space:nowrap;transition:background var(--d-hover) var(--e-ui),color var(--d-hover) var(--e-ui)}
.secnav button:hover{background:#f1e9dc;color:var(--text)}
.secnav button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
[id^="sec-"]{scroll-margin-top:124px}
#sec-overview>.card{margin:0}

.pipe-bar{display:flex;gap:2px;height:10px;margin-bottom:14px}
.pipe-bar>i{display:block;border-radius:4px;min-width:6px;transform-origin:left;animation:fill-in var(--d-entry) var(--e-out) backwards}
.pipe-list{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:2px 16px}
.pipe-list a{display:flex;align-items:center;gap:8px;padding:6px 6px;margin:0 -6px;border-radius:7px;color:var(--text-2);text-decoration:none;font-size:13px}
.pipe-list a:hover{background:#f4eee4;color:var(--text)}
.pipe-list a span{flex:1}
.pipe-list b{color:var(--text);font-weight:600}
.pipe-list i{width:9px;height:9px;border-radius:2px}
.p0{background:#b3a490}.p1{background:#c99a06}.p2{background:#c2410c}.p3{background:var(--accent)}.p4{background:#127a47}

.spend dl{margin:0;display:grid;gap:12px}
.spend dl>div{display:grid;grid-template-columns:84px 1fr;align-items:center;gap:12px}
.spend dt{font-size:12.5px;color:var(--text-2)}
.spend dd{margin:0;display:grid;grid-template-columns:1fr auto 46px;align-items:center;gap:12px;font-size:14px;font-weight:600;color:var(--text)}
.spend .trk{height:8px;background:#ebe3d6;border-radius:4px;overflow:hidden}
.spend .trk i{display:block;height:100%;border-radius:4px;background:var(--accent);transform-origin:left;animation:fill-in var(--d-entry) var(--e-out) backwards;animation-delay:calc(var(--i) * 90ms)}
.spend dl>div:first-child .trk i{background:var(--ink-800)}
.spend .pc{font-size:12px;font-weight:500;color:var(--text-3);text-align:right}
@media (max-width:760px){
  .secnav{top:8px}
  .spend dl>div{grid-template-columns:1fr}
  .pipe-list{grid-template-columns:1fr}
}
@media (prefers-reduced-motion: reduce){.pipe-bar>i,.spend .trk i{animation:none}}
@media print{.secnav{display:none}}

/* ---------- PO screens ---------- */
/* PO list: status accent on the row, counts in the filter */
.t tbody tr[data-s] td:first-child{box-shadow:inset 3px 0 0 var(--st,transparent)}
.t tbody tr[data-s="draft"]{--st:#b3a490}
.t tbody tr[data-s="under_review"]{--st:#c99a06}
.t tbody tr[data-s="revision_requested"]{--st:#c2410c}
.t tbody tr[data-s="approved"],.t tbody tr[data-s="issued"],.t tbody tr[data-s="partially_received"]{--st:var(--accent)}
.t tbody tr[data-s="received"],.t tbody tr[data-s="closed"]{--st:#127a47}
.t tbody tr[data-s="voided"],.t tbody tr[data-s="rejected"]{--st:var(--red)}
.t tbody tr[data-s]:hover td:first-child{box-shadow:inset 3px 0 0 var(--st,var(--accent))}
.seg .ct{display:inline-block;margin-left:3px;min-width:18px;padding:0 5px;border-radius:9px;background:#ebe3d6;color:var(--text-2);font-size:11px;font-weight:600;line-height:17px;text-align:center}
.seg .on .ct{background:var(--accent);color:#fff}

/* PO detail: the revision and its lines read as one document */
.doc-card{border-top:3px solid var(--ink-900)}
.doc-card .card-h h2{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.doc-no{font-family:var(--mono);font-size:11.5px;letter-spacing:.04em;color:var(--brass);background:var(--ink-900);padding:3px 8px;border-radius:5px}
.doc-card .sum .tot{font-size:18px;border-top:2px solid var(--ink-900)}
.doc-card .sum .tot .num{font-size:20px;letter-spacing:-.02em}
.approvals .li-n{background:var(--ink-900);color:#fff;border:0}

/* PO form: steps in brass, the summary as a dark receipt */
.fs .card-h .n{background:transparent;color:var(--brass);box-shadow:inset 0 0 0 1.5px var(--brass);font-family:var(--mono)}
.receipt{background:linear-gradient(180deg,var(--ink-850),var(--ink-950));color:var(--ink-text);border:1px solid var(--ink-line);box-shadow:0 18px 40px -18px rgba(15,13,11,.55)}
.receipt h2{margin:0 0 12px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--brass);font-weight:600}
.receipt .row span:first-child{color:var(--ink-text-2)}
.receipt .row{border-bottom:1px dashed rgba(196,182,162,.16)}
.receipt .tot{border-top:0;border-bottom:0;margin-top:10px;padding-top:14px;align-items:baseline}
.receipt .tot span:first-child{color:var(--ink-text)}
.receipt .tot .num{font-size:26px;font-weight:600;letter-spacing:-.03em;color:#fff}
.receipt .btn:not(.pri){background:transparent;color:var(--ink-text);border-color:var(--ink-line)}
.receipt .btn:not(.pri):hover{background:rgba(255,255,255,.06)}
.receipt .callout.blue{background:rgba(227,160,79,.1);color:#f5d7ab;border:1px solid rgba(227,160,79,.22)}
.receipt .err{background:rgba(224,72,59,.14);color:#ffb4ad;border-color:rgba(224,72,59,.3)}
@media print{.doc-card{border-top:0}.doc-no{background:none;color:inherit;padding:0}}

/* ---------- remaining modules ---------- */
.t tbody tr[data-s="on_hold"]{--st:#c99a06}
.t tbody tr[data-s="late"]{--st:var(--red)}
.t tbody tr[data-s="paid"]{--st:#127a47}
/* Narrow columns keep their action buttons in view */
.g-doc .t th,.g-doc .t td{padding-left:12px;padding-right:12px}
.rcv-page .t td.desc{min-width:150px;max-width:240px}
/* Vendor monograms */
.mono-av{display:inline-grid;place-items:center;width:26px;height:26px;margin-right:10px;border-radius:7px;vertical-align:middle;
  background:linear-gradient(135deg,var(--ink-800),var(--ink-950));color:var(--brass);font-family:var(--mono);font-size:10.5px;font-weight:600;letter-spacing:.02em}
.mono-av.lg{width:54px;height:54px;border-radius:14px;font-size:18px;margin:0;box-shadow:inset 0 0 0 1px var(--ink-line-2),0 10px 24px -10px rgba(0,0,0,.6)}
.vhead{display:flex;align-items:center;gap:16px}
/* Reports: filters and table sit on sheets */
.rpt-filters{background:#fff;border:1px solid var(--border);border-radius:14px;padding:10px 12px;box-shadow:0 1px 2px rgba(26,23,20,.04);margin-bottom:10px}
.page > .tw:has(> .rpt), .page div > .tw:has(> .rpt){background:#fff;border:1px solid var(--border);border-radius:14px;box-shadow:0 1px 2px rgba(26,23,20,.04)}
.card .tw:has(> .rpt){border:0;box-shadow:none;border-radius:0}
.rpt tbody td:first-child,.rpt thead th:first-child,.rpt tfoot td:first-child{position:sticky;left:0;z-index:2;background:#fff;box-shadow:1px 0 0 var(--border)}
.rpt thead th:first-child{background:var(--sheet-2);z-index:3}
.rpt tfoot td{background:var(--ink-900);color:#fff;font-weight:600;border:0}
.rpt tfoot td:first-child{background:var(--ink-900);color:var(--brass);letter-spacing:.04em}
@media (max-width:760px){.vhead .mono-av.lg{display:none}.rpt tbody td:first-child,.rpt tfoot td:first-child{position:static;box-shadow:none}}
@media print{.rpt tfoot td{background:none;color:inherit}.mono-av{display:none}}
.rcv-page{grid-template-columns:minmax(0,3fr) minmax(300px,1fr)}
@media (max-width:1500px){.rcv-page{grid-template-columns:minmax(0,1fr)}}

/* ---------- accessibility pass ---------- */
.exc.faint{color:var(--text-3)}
p a:not(.btn),.callout a:not(.btn),.muted a:not(.btn),.faint a:not(.btn){text-decoration:underline;text-underline-offset:2px;text-decoration-thickness:1px}
.list .t1>a:not(.btn){text-decoration:underline;text-underline-offset:2px;text-decoration-thickness:1px}
.tw[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
h2.mh{margin:0;font-size:inherit;font-weight:inherit;letter-spacing:inherit}
.lifecycle[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

/* ---------- type: warm editorial ----------
   Fraunces for display (its optical size, softness and "wonky" axes give it a hand-set feel),
   Schibsted Grotesk for reading and UI (a newspaper grotesk with real tabular figures),
   IBM Plex Mono for PO numbers and labels. Hierarchy comes from weight and face, not just size:
   large type is tracked tight, small caps-style labels are tracked open, body copy breathes. */
p,.lead,.muted,.callout{line-height:1.6}
.t td{line-height:1.4}

/* display: page titles, sign-in, dialog titles */
.ph h1,.modal .mh,.phead h1{font-family:var(--serif);font-optical-sizing:auto;font-variation-settings:"SOFT" 40,"WONK" 0}
.ph h1{font-size:36px;font-weight:520;letter-spacing:-.026em;line-height:1.04;margin:0 0 10px}
.ph h1.num{font-family:var(--mono);font-weight:500;font-size:30px;letter-spacing:-.03em;font-variation-settings:normal}
.ph p{font-size:14.5px}
.modal .mh{font-size:21px;font-weight:520;letter-spacing:-.018em;line-height:1.15}

/* section heads stay in the grotesk, set heavier rather than bigger */
.card-h h2{font-size:14px;font-weight:680;letter-spacing:-.006em}
.side .brand b{font-weight:680;letter-spacing:-.012em}

/* figures: heavy, tight, tabular */
.kpi .v{font-weight:640;letter-spacing:-.03em}
.grid.g4 > .kpi:first-child .v{font-weight:700}
.strip .v{font-weight:620;letter-spacing:-.022em}

/* labels: small, open, quiet */
.t th{font-size:10.5px;font-weight:620;letter-spacing:.075em}
.kpi .l,.strip .l{letter-spacing:.07em}
.ph .eyebrow,.side-foot{font-family:var(--mono);font-weight:500;letter-spacing:.14em}
.btn{font-weight:600;letter-spacing:-.004em}
.nav a{font-weight:500}
.nav a.on{font-weight:620}

@media (max-width:900px){}
@media (max-width:760px){.ph h1{font-size:27px}.ph h1.num{font-size:23px}}
```

## Appendix C: motion.ts (screen transitions)

```ts
// Cinematic workspace transitions.
//
// Every navigation in the app goes through this history object, so links, the back button,
// redirects and nav() calls all get the same treatment without touching each page. It uses
// the browser's View Transitions API: the old screen is captured, React renders the new one,
// and CSS animates between the two (see "workspace transitions" in theme.css).
//
// What it decides here:
//  - the direction: deeper (into a project, PO or vendor), back out, sideways between
//    sections, or a tab change on the same screen;
//  - the shared element: the row the user clicked grows into the new page header;
//  - when to reveal: it waits briefly for the new screen's data so the header lands with
//    its real title instead of a spinner.
// Nothing here changes where a navigation goes. With reduced motion, or in a browser without
// view transitions, navigation happens exactly as before with no animation.
import { flushSync } from "react-dom";
import { UNSAFE_createBrowserHistory, type Location } from "react-router-dom";

type Update = { action: unknown; location: Location; delta: number | null };
type Listener = (u: Update) => void;

const base = UNSAFE_createBrowserHistory({ v5Compat: true });
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

// Order of the sections in the side bar, for sideways movement.
const SECTIONS = ["", "projects", "purchase-orders", "receiving", "invoices", "payments", "reconciliation",
  "reports", "vendors", "approvals", "notifications", "settings"];
const DETAIL = /^\/(projects|purchase-orders|vendors)\/[^/]+$/;

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const supported = () => typeof document.startViewTransition === "function" && !reducedMotion();

const appPath = (l: Location) => (l.pathname.startsWith(BASE) ? l.pathname.slice(BASE.length) : l.pathname) || "/";
const parts = (p: string) => p.split("/").filter(Boolean);

type Kind = "deeper" | "back" | "left" | "right" | "tab" | null;
function kindOf(from: Location, to: Location): Kind {
  const a = appPath(from), b = appPath(to);
  if (a === b) {
    if (from.search === to.search) return null; // hash or state only
    // Filters typed into a box update the URL as you type: no transition for those.
    const el = document.activeElement;
    if (el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA")) return null;
    return "tab";
  }
  const pa = parts(a), pb = parts(b);
  if (pa[0] === pb[0]) return pb.length > pa.length ? "deeper" : pb.length < pa.length ? "back" : "right";
  if (pb.length > 1 && pb.length > pa.length) return "deeper";
  if (pa.length > 1 && pb.length < pa.length && SECTIONS.indexOf(pb[0] ?? "") < 0) return "back";
  const ia = SECTIONS.indexOf(pa[0] ?? ""), ib = SECTIONS.indexOf(pb[0] ?? "");
  return ib >= ia ? "right" : "left";
}

// The last thing the user pressed, to find the row that should grow into the next header.
let lastPress: { el: Element; at: number } | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", (e) => { if (e.target instanceof Element) lastPress = { el: e.target, at: Date.now() }; }, true);
  window.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && document.activeElement) lastPress = { el: document.activeElement, at: Date.now() };
  }, true);
}
function heroSource(to: Location): HTMLElement | null {
  if (!DETAIL.test(appPath(to)) || !lastPress || Date.now() - lastPress.at > 1500) return null;
  const el = lastPress.el.closest("tr, .list li, .nlist li, .pick, .hero-src");
  return el instanceof HTMLElement && el.isConnected && !el.closest(".modal, .drawer, .notif, .menu") ? el : null;
}

// Wait until the new screen has its data, or give up after a short cap and show it loading.
function settled(cap: number) {
  return new Promise<void>((resolve) => {
    const t0 = performance.now();
    const check = () => {
      const main = document.querySelector("#root .main");
      if (!main || !main.querySelector(".loading") || performance.now() - t0 > cap) resolve();
      else window.setTimeout(check, 20);
    };
    check();
  });
}

const root = document.documentElement;
let running: ViewTransition | null = null;

function run(kind: Exclude<Kind, null>, apply: () => void, hero: HTMLElement | null) {
  running?.skipTransition();
  root.dataset.vt = kind;
  if (hero) hero.style.viewTransitionName = "hero";
  const vt = document.startViewTransition(async () => {
    if (hero) { hero.style.viewTransitionName = ""; root.dataset.hero = "1"; }
    flushSync(apply);
    window.scrollTo(0, 0);
    await settled(kind === "tab" ? 160 : 420);
  });
  running = vt;
  // A transition the browser cuts short (a resize, a newer navigation) rejects these
  // promises. The navigation itself has already happened, so there's nothing to report.
  vt.ready.catch(() => {});
  vt.finished.catch(() => {}).then(() => {
    if (running !== vt) return;
    running = null;
    delete root.dataset.vt;
    delete root.dataset.hero;
  });
}

let current = base.location;
function listen(fn: Listener) {
  return base.listen((u: Update) => {
    const from = current;
    current = u.location;
    const kind = supported() ? kindOf(from, u.location) : null;
    // Always hand the router the latest location, even if a quicker click replaced this one.
    const apply = () => fn({ ...u, location: base.location });
    if (!kind) { apply(); return; }
    run(kind, apply, kind === "deeper" ? heroSource(u.location) : null);
  });
}

export const history = new Proxy(base, {
  get(target, prop, receiver) { return prop === "listen" ? listen : Reflect.get(target, prop, receiver); },
});
```

## Appendix D: Shell.tsx (side bar, top bar, page frame)

Used on every screen like this:

```tsx
<Shell crumbs={[["Projects"]]}>
  <div className="ph">
    <div><h1>Projects</h1><p>One line about what this screen is for.</p></div>
    <div className="acts"><button className="btn pri"><Icon n="plus" />New project</button></div>
  </div>
  <div className="card">...</div>
</Shell>
```

```tsx
import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { db, q } from "../lib/data";
import { fdatetime } from "../lib/format";
import { rpc } from "../lib/supabase";
import { Icon } from "./ui";

// Phone bar order: the five most-used screens the user can see.
const MOBILE = ["/", "/purchase-orders", "/approvals", "/work-orders", "/receiving", "/invoices", "/payments", "/reconciliation", "/reports", "/projects", "/vendors", "/settings"];

type Notification = { id: string; title: string; body: string | null; link: string | null; is_read: boolean; created_at: string };

export function Shell({ crumbs, children }: { crumbs: [string, string?][]; children: ReactNode }) {
  const { access, can, signOut } = useAuth();
  const nav = useNavigate();
  const [queue, setQueue] = useState(0);
  const [notes, setNotes] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState<"n" | "u" | null>(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const ids = await rpc<string[]>("my_approval_queue");
        const [n, c] = await Promise.all([
          q<Notification[]>(db.from("notifications").select("id,title,body,link,is_read,created_at")
            .order("created_at", { ascending: false }).limit(15)),
          db.from("notifications").select("id", { count: "exact", head: true }).eq("is_read", false)]);
        if (live) { setQueue(ids.length); setNotes(n); setUnreadCount(c.count ?? 0); }
      } catch { /* the header stays usable without these */ }
    };
    load();
    const t = window.setInterval(load, 60000);
    // The Notifications page announces changes so the bell keeps up.
    window.addEventListener("notifications-changed", load);
    return () => { live = false; window.clearInterval(t); window.removeEventListener("notifications-changed", load); };
  }, []);

  const openNote = async (n: Notification) => {
    setOpen(null);
    if (!n.is_read) {
      await rpc("mark_notifications_read", { p_ids: [n.id] }).catch(() => {});
      setNotes((cur) => cur.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
      setUnreadCount((c) => Math.max(0, c - 1));
    }
    if (n.link) nav(n.link);
  };
  const markAll = async () => {
    await rpc("mark_all_notifications_read").catch(() => {});
    setNotes((cur) => cur.map((x) => ({ ...x, is_read: true })));
    setUnreadCount(0);
    window.dispatchEvent(new Event("notifications-changed"));
  };

  const items: [string, string, string, boolean][] = [
    ["/", "Dashboard", "grid", true],
    ["/projects", "Projects", "folder", true],
    ["/purchase-orders", "Purchase Orders", "file", true],
    ["/work-orders", "Work Orders", "pen", true],
    ["/receiving", "Receiving", "truck", can("grn.create")],
    ["/invoices", "Invoices", "invoice", can("invoice.record") || can("reconcile.resolve") || can("finance.view")],
    ["/payments", "Payments", "pay", can("payment.record") || can("finance.view")],
    ["/reconciliation", "Reconciliation", "scale", can("reconcile.resolve") || can("finance.view")],
    ["/reports", "Reports", "chart", can("finance.view")],
    ["/vendors", "Vendors", "store", true],
    ["/approvals", "Approvals", "check", can("po.approve")],
    ["/settings", "Settings", "gear", can("users.manage") || can("settings.manage") || can("numbering.configure")],
  ];
  const initials = (access?.full_name || access?.email || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

  return (
    <div className="app">
      <aside className="side">
        <div className="brand"><div className="logo">MCA</div><div><b>MCA Procurement</b><span>MC Aquatic Construction</span></div></div>
        <nav className="nav">
          {items.filter((i) => i[3]).map(([to, l, ic]) => (
            <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => (isActive ? "on" : "")} title={l}>
              {({ isActive }) => <>
                {isActive && <i className="ind" aria-hidden="true" />}
                <Icon n={ic} /><span>{l}</span>
                {to === "/approvals" && queue > 0 && <span className="cnt">{queue}</span>}
              </>}
            </NavLink>
          ))}
        </nav>
        <div className="side-foot">Procurement</div>
      </aside>
      <div className="main">
        <header className="top">
          <div className="crumb">
            {crumbs.map(([t, to], i) => i === crumbs.length - 1
              ? <b key={i}>{t}</b>
              : <span key={i} style={{ display: "contents" }}><Link to={to || "/"} className="muted">{t}</Link><Icon n="chev" /></span>)}
          </div>
          <form className="search" onSubmit={(e) => { e.preventDefault(); if (search.trim()) nav(`/purchase-orders?q=${encodeURIComponent(search.trim())}`); }}>
            <Icon n="search" />
            <input placeholder="Search POs by number, vendor or description" aria-label="Search purchase orders"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </form>
          <div className="rel">
            <button className="iconbtn" aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : "Notifications"} onClick={() => setOpen(open === "n" ? null : "n")}>
              <Icon n="bell" />{unreadCount > 0 && <span className="dot" />}
            </button>
            {open === "n" && (
              <div className="notif">
                <div className="card-h"><h2>Notifications</h2>{unreadCount > 0 && <div className="acts"><button className="btn sm ghost" onClick={markAll}>Mark all read</button></div>}</div>
                {notes.length === 0 ? <div className="empty">No notifications yet.</div> : (
                  <ul className="list">{notes.map((n) => (
                    <li key={n.id} className={n.is_read ? "" : "unread"} onClick={() => openNote(n)}>
                      <div><div className="t1" style={{ whiteSpace: "normal" }}>{n.title}</div>
                        {n.body && <div className="t2">{n.body}</div>}<div className="t2">{fdatetime(n.created_at)}</div></div>
                    </li>))}</ul>)}
                <div className="notif-f"><Link to="/notifications" onClick={() => setOpen(null)}>See all{unreadCount ? ` (${unreadCount} unread)` : ""}</Link>
                  <Link to="/notifications?tab=settings" onClick={() => setOpen(null)}>Settings</Link></div>
              </div>)}
          </div>
          <div className="rel">
            <button className="avatar" style={{ border: 0, cursor: "pointer" }} aria-label="Account" onClick={() => setOpen(open === "u" ? null : "u")}>{initials}</button>
            {open === "u" && (
              <div className="menu">
                <div style={{ padding: "8px 10px" }}><b>{access?.full_name || access?.email}</b><div className="faint" style={{ fontSize: 12 }}>{access?.email}</div>
                  <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>{access?.roles.map((r) => r.replace(/_/g, " ")).join(", ") || "No role"}</div></div>
                <Link className="mi" to="/notifications?tab=settings" onClick={() => setOpen(null)}>Notification settings</Link>
                <button className="mi" onClick={signOut}>Sign out</button>
              </div>)}
          </div>
        </header>
        <main className="page">{children}</main>
      </div>
      <nav className="mbar">
        {MOBILE.map((to) => items.find((i) => i[0] === to && i[3])).filter((i) => i !== undefined).slice(0, 5).map(([to, l, ic]) => (
          <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => (isActive ? "on" : "")}><Icon n={ic} />{l.split(" ")[0]}</NavLink>
        ))}
      </nav>
    </div>
  );
}
```

## Appendix E: ui.tsx (icons, badges, loading, toasts, dialogs, fields)

It imports two small helpers from `lib/format`. `STATUS_COLOR` maps a status to a badge class: `gray`, `amber`, `green`, `blue`, `blueo` (blue outline), `dark`, `red` or `redo` (red outline). `label` turns a status into its display text. Write my app's own versions with my statuses.

```tsx
import { Figure } from "./Figure";
import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { label, STATUS_COLOR } from "../lib/format";

const PATHS: Record<string, ReactNode> = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  pen: <><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z" /><path d="M13.5 6.5l4 4M14 20h6" /></>,
  file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>,
  store: <><path d="M4 10v10h16V10M3 6l1.5-3h15L21 6v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z" /><path d="M10 20v-5h4v5" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  bell: <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0" />,
  plus: <path d="M12 5v14M5 12h14" />,
  chev: <path d="m9 6 6 6-6 6" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  alert: <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  print: <><path d="M6 9V3h12v6M6 18H4v-7h16v7h-2" /><rect x="6" y="14" width="12" height="7" /></>,
  more: <><circle cx="5" cy="12" r="1.3" /><circle cx="12" cy="12" r="1.3" /><circle cx="19" cy="12" r="1.3" /></>,
  truck: <><path d="M3 6h11v10H3zM14 9h4l3 3v4h-7" /><circle cx="7" cy="17.5" r="1.8" /><circle cx="17" cy="17.5" r="1.8" /></>,
  invoice: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
  pay: <><rect x="2.5" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 9.5v5M18 9.5v5" /></>,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  scale: <><path d="M12 3v18M5 21h14M4 7h16M7 7l-3 7a3 3 0 0 0 6 0zM17 7l-3 7a3 3 0 0 0 6 0z" /></>,
  out: <path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3" />,
};

export function Icon({ n, className = "i" }: { n: keyof typeof PATHS | string; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{PATHS[n]}</svg>;
}

export function Badge({ s, text }: { s: string; text?: string }) {
  return <span className={`b ${STATUS_COLOR[s] || "gray"}`}>{text || label(s)}</span>;
}

export function Meter({ pct }: { pct: number }) {
  const cls = pct >= 1 ? "red" : pct >= 0.75 ? "amber" : "";
  return (
    <div className="meter">
      <div className="trk"><div className={`fill ${cls}`} style={{ width: `${Math.min(Math.max(pct, 0), 1) * 100}%` }} /></div>
      <span className="pct num">{Math.round(pct * 100)}%</span>
    </div>
  );
}

export const Loading = () => <div className="loading"><span className="spin" aria-label="Loading" /></div>;
/** A whole page still loading: keeps the header band in place (with placeholder bars) so the
 *  page doesn't flash empty and then jump when the data arrives. */
export const PageLoading = () => (<>
  <div className="ph ph-wait" aria-hidden="true"><div><span className="sk sk-h" /><span className="sk sk-p" /></div></div>
  <Loading />
</>);
export const ErrorBox = ({ msg, retry }: { msg: string; retry?: () => void }) => (
  <div className="err" role="alert">{msg}{retry && <> <button className="btn sm" style={{ marginLeft: 8 }} onClick={retry}>Try again</button></>}</div>
);
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

export function Kpi({ l, v, s, color }: { l: string; v: string; s?: string; color: string }) {
  return (
    <div className="card kpi">
      <div className="l"><span className="tag" style={{ background: color }} />{l}</div>
      <Figure v={v} className="v num" />
      {s && <div className="s">{s}</div>}
    </div>
  );
}

export function Stat({ l, v, s, bad }: { l: string; v: string; s?: string; bad?: boolean }) {
  return <div><div className="l">{l}</div><Figure v={v} className={`v num${bad ? " bad" : ""}`} />{s && <div className="s">{s}</div>}</div>;
}

export function Modal({ title, children, footer, onClose, wide }: {
  title: string; children: ReactNode; footer: ReactNode; onClose: () => void; wide?: boolean;
}) {
  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="mh">{title}</h2>
        <div className="mb">{children}</div>
        <div className="mf">{footer}</div>
      </div>
    </div>
  );
}

export function Field({ label: l, children, req, hint, className = "" }: {
  label: string; children: ReactNode; req?: boolean; hint?: string; className?: string;
}) {
  // The label names the first control inside, whatever markup wraps it.
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const c = box.current?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea");
    if (c && !c.getAttribute("aria-label")) c.setAttribute("aria-labelledby", id);
  });
  return (
    <div className={`f ${className}`} ref={box}>
      <label id={id}>{l}{req && <span className="req"> *</span>}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

// ---------- toasts ----------
type ToastFn = (msg: string, bad?: boolean) => void;
const ToastCtx = createContext<ToastFn>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ msg: string; bad: boolean } | null>(null);
  const show = useCallback<ToastFn>((msg, bad = false) => {
    setT({ msg, bad });
    window.setTimeout(() => setT((cur) => (cur?.msg === msg ? null : cur)), bad ? 6000 : 3000);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {t && <div className={`toast ${t.bad ? "bad" : ""}`} role="status">{t.msg}</div>}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);
```

## Appendix F: Figure.tsx (rolling money figures)

```tsx
import { useEffect, useState } from "react";
import { reducedMotion } from "../lib/motion";

// A financial figure that rolls up to its value when it first appears or when it changes.
// The value given is always the confirmed one from the database. The roll is decoration:
// screen readers get the exact value, the roll lasts well under a second, and the last frame
// is the original text exactly, so rounding in the animation can never stick.
const NUM = /-?[\d,]+(?:\.\d+)?/;

function parse(text: string) {
  const m = text.match(NUM);
  if (!m) return null;
  const raw = m[0];
  const decimals = raw.includes(".") ? raw.split(".")[1].length : 0;
  const value = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  return { value, decimals, grouped: raw.includes(",") || Math.abs(value) >= 1000, pre: text.slice(0, m.index), post: text.slice((m.index ?? 0) + raw.length) };
}

const ease = (t: number) => 1 - Math.pow(1 - t, 4);

const fmtWith = (p: NonNullable<ReturnType<typeof parse>>, x: number) =>
  p.pre + new Intl.NumberFormat("en-US", { minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals, useGrouping: p.grouped }).format(x) + p.post;

export function Figure({ v, className, ms = 720 }: { v: string; className?: string; ms?: number }) {
  // `cur` remembers the value last given and where a roll starts from; `shown` holds the
  // in-between text while a roll runs and is null otherwise, so the real value shows.
  const [cur, setCur] = useState<{ v: string; start: number | null }>({ v: "", start: null });
  const [shown, setShown] = useState<string | null>(null);
  if (cur.v !== v) {
    const p = parse(v);
    const prev = cur.v === "" ? 0 : parse(cur.v)?.value ?? null;
    const roll = p !== null && prev !== null && prev !== p.value && !reducedMotion();
    setCur({ v, start: roll ? prev : null });
    setShown(roll ? fmtWith(p, prev) : null);
  }
  useEffect(() => {
    const p = parse(cur.v);
    if (cur.start === null || !p) return;
    const start = cur.start;
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      if (t >= 1) { setShown(null); return; }
      setShown(fmtWith(p, start + (p.value - start) * ease(t)));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cur, ms]);
  return (
    <span className={className}>
      <span className="sr">{v}</span>
      <span aria-hidden="true">{shown ?? v}</span>
    </span>
  );
}
```
