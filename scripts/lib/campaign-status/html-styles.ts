/**
 * Inline stylesheet for static `--html` status pages (`html.ts`).
 *
 * Follows ruling R-006 (`documentation/reference/product-principles.md`):
 * - pale panels with a small radius and plain bordered cards
 * - one progress bar in the header (neutral track + green fill, no per-row mini bars)
 * - "Your move" beside "Blocking the run" on desktop, stacking cleanly on narrow screens
 * - five-column stage board side-by-side at 1280px, responsive wrap on narrow screens
 * - status colours on numbers and status words only (green done, blue in review, orange your move,
 *   red conflict/failing/stale, grey otherwise); single warm panel on "Your move" only
 * - no status pills, uppercase letter-spaced labels, coloured top/left borders, dashed outlines,
 *   gradients, shadows, emoji, or second accent block
 */
export const STATUS_HTML_STYLE = `
:root {
  --bg: #ffffff; --panel: #f5f5f4; --card: #ffffff; --text: #1c1917; --muted: #57534e;
  --border: #d6d3d1; --track: #e7e5e4;
  --info: #1d4ed8; --warn: #c2410c; --block: #b91c1c; --ok: #15803d;
  --move-bg: #fff7ed; --move-fg: #9a3412;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1c1917; --panel: #292524; --card: #1f1d1b; --text: #f5f5f4; --muted: #a8a29e;
    --border: #44403c; --track: #44403c;
    --info: #93c5fd; --warn: #fb923c; --block: #f87171; --ok: #4ade80;
    --move-bg: #3b1d0b; --move-fg: #fdba74;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1200px; margin: 0 auto; padding: 18px 20px 28px; }
header h1 { font-size: 1.25rem; margin: 0 0 4px; overflow-wrap: anywhere; }
header p { margin: 3px 0 0; overflow-wrap: anywhere; }
.banner { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 14px 16px; }
.banner .state { font-size: 1.05rem; font-weight: 700; }
.state-running .state { color: var(--info); }
.state-waiting-on-you .state { color: var(--warn); }
.state-stale .state { color: var(--block); }
.state-done .state { color: var(--ok); }
.state-idle .state { color: var(--muted); }
.overview { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border); }
.headline { font-size: 1.15rem; font-weight: 700; margin: 0 0 8px; }
.progress { height: 8px; border-radius: 4px; background: var(--track); overflow: hidden; margin: 8px 0; }
.progress-fill { display: block; height: 100%; background: var(--ok); }
.counts { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 0.88rem; color: var(--muted); margin: 6px 0 0; }
.counts b { font-weight: 700; font-variant-numeric: tabular-nums; color: var(--text); }
.counts b.t-ok { color: var(--ok); } .counts b.t-info { color: var(--info); } .counts b.t-warn { color: var(--warn); }
.links { margin: 8px 0 0; font-size: 0.88rem; }
.links a { margin: 0 14px 0 0; }
.two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
.two-col > section { margin-top: 0; }
@media (max-width: 760px) { .two-col { grid-template-columns: 1fr; } }
section { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 14px 16px; margin-top: 12px; }
.panel-move { background: var(--move-bg); }
.panel-move h2 { color: var(--move-fg); }
h2 { font-size: 1rem; margin: 0 0 8px; }
h3 { font-size: 0.88rem; color: var(--muted); margin: 10px 0 6px; }
.t-ok { color: var(--ok); } .t-info { color: var(--info); } .t-warn { color: var(--warn); } .t-bad { color: var(--block); }
.moves { list-style: decimal outside; margin: 0; padding-left: 22px; }
.moves > li { padding: 3px 0; overflow-wrap: anywhere; }
.concepts { list-style: none; margin: 4px 0 0; padding-left: 22px; }
.concepts > li { padding: 3px 0; overflow-wrap: anywhere; }
.concept-head { margin: 8px 0 2px; font-weight: 600; font-size: 0.9rem; }
.board-section { background: transparent; border: 0; border-radius: 0; padding: 4px 0 0; }
.board { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; align-items: start; }
@media (max-width: 960px) { .board { grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); } }
.col { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 10px; min-width: 0; }
.col h3 { margin: 0 0 8px; font-size: 0.85rem; font-weight: 600; color: var(--muted); }
.col h3 b { font-size: 1.3rem; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--text); margin-right: 4px; }
.col-in-review h3 b { color: var(--info); }
.col-done h3 b { color: var(--ok); }
.cards { display: flex; flex-direction: column; gap: 6px; }
.cards > li { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 7px 9px; font-size: 0.85rem; overflow-wrap: anywhere; }
.cards a { margin-left: 0; font-weight: 600; text-decoration: none; }
.cards a:hover { text-decoration: underline; }
details { margin-top: 14px; border-top: 1px solid var(--border); padding-top: 8px; }
summary { cursor: pointer; font-weight: 600; padding: 4px 0; }
details.more { margin-top: 6px; border-top: 0; padding-top: 0; }
details.more > summary { font-weight: 400; font-size: 0.85rem; color: var(--muted); }
details.cls { margin-top: 0; border-top: 0; padding-top: 0; }
details.cls > ul { margin-left: 12px; }
li > ul { margin: 4px 0 0 12px; }
.streams { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
.streams th, .streams td { text-align: left; padding: 5px 10px 5px 0; border-bottom: 1px solid var(--border); }
.streams thead th { color: var(--muted); font-weight: 600; }
ul { list-style: none; margin: 0; padding: 0; }
.items > li, .lines > li, .groups > li { padding: 6px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.items > li:last-child, .lines > li:last-child, .groups > li:last-child { border-bottom: 0; }
.num, .wait { font-weight: 600; }
.meta, .nums { color: var(--muted); font-size: 0.86rem; }
.next { color: var(--muted); font-size: 0.88rem; }
.count { font-weight: 600; font-variant-numeric: tabular-nums; font-size: 0.88rem; color: var(--muted); margin-left: 4px; }
.sev { font-size: 0.78rem; font-weight: 700; }
.sev-block { color: var(--block); } .sev-warn { color: var(--warn); }
.empty { color: var(--muted); font-style: italic; margin: 4px 0; }
code { font-size: 0.85em; }
a { color: inherit; text-decoration: underline; text-decoration-color: var(--border); text-underline-offset: 3px; margin-left: 8px; }
a:hover { text-decoration-color: currentColor; }
.moves a, .concepts a, .links a { margin-left: 0; }
`;
