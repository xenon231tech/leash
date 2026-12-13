# Phase 5 — Mobile menu overlay bug fix (13 Dec 2026)

User report: tapping Menu on phone opened nav links floating transparently
over page content (owner-console inputs visible through), header CTA wrapped.

## Root cause
`#menuOverlay` was in normal flow inside the sticky `<header>`, with nested
`backdrop-filter` (header + overlay). Opening it while scrolled expanded the
stuck header over the page instead of pushing content, and the overlay
background failed to paint — links rendered over whatever was underneath.
Reproduced headless at 390px (scroll to #console, open menu): links over hero.
A first fix attempt (position:fixed inside header) had zero height because
`backdrop-filter` makes the header the containing block for fixed descendants.

## Fix (dashboard/index.html)
- Overlay moved out of `<header>`; now `position:fixed; top:68px (62px mobile);
  bottom:0`, opaque solid `#0d1114`, no backdrop-filter, own `overflow-y:auto`
  + `overscroll-behavior:contain`, z-index 49 under sticky header (50).
- Links stacked with hairline separators, mono numbers; demo card below links
  on mobile, side card on desktop (unchanged grid).
- Menu button toggles to "Close ✕", `aria-expanded`/`aria-controls` maintained;
  body scroll locked while open (`body.menu-open{overflow:hidden}`); tapping a
  link closes + unlocks then anchor-scrolls (scroll-margin 88px respected);
  Esc closes.
- Mobile header one line: smaller logo/pills, `white-space:nowrap` on header
  pills so "Owner console" no longer wraps.

## Verification
- Headless Chromium (VM) screenshots of production-equivalent HTML:
  390px menu OPEN (after scrolling to #console): clean opaque panel, Close ✕,
  one-line header; 390px closed: normal hero; 1280px menu OPEN: two-column
  opaque panel. Note: VM Chromium cannot reach production/Google Fonts, so
  captures use fallback fonts and /api/state shows its honest error state;
  layout/menu behavior is what was verified.
- Redeployed Vercel project `leash`: deployment
  `dpl_D3ZEYaVz9nQkyaowKVtTcZrGeCvc` READY, SSO off.
- Production verified: `GET /` HTTP 200 (38,723B, contains phase-5 fix),
  `GET /api/state` real testnet data — vault
  `CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO`,
  balance 4.8 USDC, per-tx cap 0.10, daily cap 5.00, spent today 0.05,
  latest ledger 6221533 at check time.
