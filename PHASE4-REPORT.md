# Leash — Phase 4 report (website polish)

User feedback: "Rapihin lagi lah website nya" (make the website neater).
Live: https://leash-xenon231techs-projects.vercel.app/ · Repo: https://github.com/xenon231tech/leash

## QA method
Headless Chromium screenshots (1280px, 390px, full-page) of the identical
dashboard served locally (VM proxy blocks Chromium to production; production
verified over HTTP). Before/after captures compared section by section
against DESIGN-REFERENCE.md.

## Issues found (before)
- No webfont loaded: chunky system fallback everywhere; mono labels used
  inconsistent fallback stacks.
- Logo was a yellow pill with the whole word; recipe is circle mark + wordmark.
- Header Menu not centered on desktop; crowded on mobile.
- Hero eyebrow wrapped awkwardly on mobile; CTA buttons uneven widths.
- Data tiles: values small, notes floating mid-tile, no spent-vs-cap visual,
  loading state was bare "—", error state terse.
- Role cards: large empty bottom half, no capability bullets (recipe: 3 each).
- Comparison table: flat, Leash column not emphasized, no row hover.
- Marquee: uneven spacing, hard edge cut-off, no separators.
- Payment rows: tiny mono, sparse middle columns, no status indicator.
- Owner console: address inputs in proportional font (truncation hard to
  read), action buttons wrapped 3+1 unevenly, no input focus state,
  dark-panel inputs stayed white.
- Pricing: "$0" vs "Fees only" baseline/size mismatch, plain list items.
- FAQ: "+" never changed state; no hover/focus affordance.
- No favicon, no OG/Twitter meta, no hover/focus states anywhere,
  anchor jumps hid headings under the sticky header, no reveal motion,
  inconsistent section padding (96 vs 104).

## Fixes
- Inter + JetBrains Mono webfonts; tabular numbers for money/stats.
- Logo: yellow circle with leash glyph + "leash" wordmark; matching SVG favicon.
- OG/Twitter meta + theme-color.
- Header: Menu truly centered (desktop), static flow + smaller mark (mobile).
- Hero: larger sub, full-width equal CTAs on mobile, tighter eyebrow tracking.
- Tiles: 40px values, equal height, notes pinned to bottom, spent-today meter
  bar (real spent/daily ratio), pulsing loading state, honest error state
  ("numbers stay blank rather than guessed", auto-retry note).
- Role cards: 3 capability bullets each, hover lift, balanced height.
- Table: row hover, Leash column semibold, roomier padding.
- Marquee: dot separators, edge fade mask, slower 36s loop, pause on hover.
- Payment rows: mint "Paid" pill, hover background, mobile 2-col layout.
- Console: mono inputs with yellow focus ring, dark-panel inputs dark,
  2×2 action button grid (1-col mobile).
- Pricing: equal 56px display size, flex cards, checkmark list markers.
- FAQ: "+" rotates to "×" when open; hover + focus-visible states sitewide.
- Scroll-margin for anchors, selection color, tasteful reveal-on-scroll
  (IntersectionObserver, respects prefers-reduced-motion), consistent
  112px section rhythm (80px mobile).

Content unchanged and honest: testnet labels everywhere, all numbers live
from /api/state, no invented stats.

## Verification
- Local after-screenshots at 1280px / 390px / full-page inspected:
  hero, tiles+meter, roles+bullets, payments+Paid pills, FAQ, footer
  wordmark all render as intended. (Headless VM cannot fetch Google Fonts
  through the proxy, so captures show fallback font; production browsers
  load Inter/JetBrains Mono.)
- Redeployed Vercel project `leash`: deployment
  `dpl_CsEoSj4MhRXn5aMAChgtPnW5mHhb` READY, SSO off.
- Production GET / → HTTP 200, hero + new markup present.
- Production GET /api/state → real data: vault
  CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO,
  balance 4.8 USDC, per-tx cap 1000000 stroops, 4 recent payments,
  advancing ledger.
