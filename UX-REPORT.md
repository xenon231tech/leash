# Leash UX simplification report (13 Dec 2026)

User feedback: UI still messy/confusing; page must not zoom/shift on mobile ("jangan bisa di zoom2 lah").

## Audit (before)
Screenshots: `ux-screenshots/before/` (390 + 1280, EN/ID).
Confusion points found:
1. Hero primary CTA was "How it works" — no clear next action to start.
2. 11 menu links, all equal weight.
3. ~14 sections in a row (roles, compare, marquee, activity, analytics,
   simulate, human, reports, bazaar, status, guides, API, console, pricing, FAQ)
   before/without hierarchy — advanced features overwhelmed the core flow.
4. Demo card: 4 pastel tiles + full agent list always expanded.
5. Owner console: two dense panels, then approval/v4/v5/explainers all open —
   no guided order, unclear what to do first.
6. Competing pastel colors on every card; long section padding.
7. Pinch-zoom / focus auto-zoom possible (small input fonts).

## Redesign (after)
Screenshots: `ux-screenshots/after/` (390 + 1280, EN/ID, light/dark via script).
- ONE primary action above fold: "Create my vault — free test money"
  (ID: "Buat kotakku — uang tes gratis"); how-it-works is a quiet text link.
  Sticky mobile CTA appears only when hero CTA is off-screen.
- Menu: 6 plain links (Start, How it works, Live demo, My money & rules,
  More features, Questions).
- Page order: hero → compact live demo (2x2 neutral tiles, robot list collapsed)
  → 3 steps → "More features" (hidden until opened; roles/compare/activity/
  analytics/simulate/human/reports/bazaar/status/guides/API inside; hash links
  auto-open it) → guided owner console → pricing → FAQ.
- Owner console guided: 5-step stepper (Connect → Create → Add money →
  Set rules → Done) with live "Now: Step N" line + step badges on panels.
  Approval/extra-safety/new-tools/notifications/SDK grouped under
  "More tools (optional)" expandable.
- Visual noise cut: neutral tiles/cards, yellow only for primary action,
  shorter section padding, bigger thumb targets (48px+).
- No-zoom per explicit user request: viewport
  `maximum-scale=1, user-scalable=no`, overflow-x clip on html/body,
  touch-action manipulation, all inputs 16px (no focus auto-zoom),
  pinch gesture prevented. Note: pinch-zoom is disabled at the user's request;
  this trades away an accessibility zoom path.
- All features, live data, honesty labels, PWA, i18n EN/ID, light/dark kept.

## App-like tabs (user: "males scroll2" — hates scrolling)
- Bottom tab bar on mobile / top tabs on desktop: Home / My vault / Activity / More
  (Beranda / Kotakku / Aktivitas / Lainnya). Tap switches view, scroll resets to top.
- Home = hero + one primary action + live demo numbers + 3 steps.
  My vault = guided console. Activity = payments (5 rows on mobile) + charts.
  More = index of expanders (each former section is a tap-to-open row,
  plus Pricing/Questions) — no endless landing page.
- Measured page height at 390px after: Home 2708, My vault 3435,
  Activity 2650, More 1639 (was one continuous page with ~14 sections).
  Primary action + key numbers visible on first screen without scrolling.

## Verification
- `scripts/screenshot-ux.mjs`: 390 + 1280, horizontal overflow 0px both,
  viewport meta asserted, input font 16px asserted, More-features starts
  hidden and toggles, stepper shows Step 1, simulation still runs on real
  payments, ID hero/how/console + light theme captured.
- `scripts/test-wallet-connect.mjs` ALL PASS; `scripts/test-owner-actions.mjs`
  ALL PASS (deposit/policy/revoke/withdraw/inbox/create-vault/menu);
  `scripts/test-phase9.mjs` ALL PASS.
- Production redeployed and verified (see final report for deployment id).

## User retest
Refresh site on phone: one yellow button to start; try pinch (should not zoom);
open Menu (6 items); scroll to console and follow steps 1-5;
"More features" only if wanted.

## Desktop polish (13 Dec 2026, user: desktop site looks very ugly)
Audit screenshots: `ux-screenshots/desktop-before/` (1280/1440/1920, all tabs,
EN dark + ID light). What was ugly:
1. Double navigation: centered "Menu" pill in the header plus a second huge
   tab bar below it — two sticky bars eating vertical space.
2. Centered narrow hero with empty sides; live demo card below the fold.
3. Owner console: stepper pills stretched full width, panels unbalanced.
4. Activity: sparse full-width payment rows with huge gaps, analytics far below.
5. More: edge-to-edge accordion rows, no container, no card structure.

Fix (desktop-only CSS >=1024px; mobile tabs/no-zoom untouched):
- Centered 1200px container; Menu pill hidden on desktop (tabs cover it);
  tabs become one slim floating segmented control under the header.
- Hero two-column: copy + CTA left, live demo card (2x2 tiles) right,
  both above the fold at 1280/1440/1920.
- Owner console two-column: guidance rail left (heading, demo-vs-yours note,
  vertical 5-step stepper), panels stacked right at full form width.
- Activity two-column: payments left, analytics/charts right; compact rows.
- More as a 2-column card grid (expanders are cards; opened sections use
  inner 2-column grids); Pricing/Questions side by side.
- Refined desktop type scale (h1 <=64px, h2 <=44px), section rhythm 56-72px,
  footer wordmark capped.

Verification: `scripts/screenshot-desktop.mjs` 1280/1440/1920 all tabs
EN dark + ID light, horizontal overflow 0px everywhere, screenshots in
`ux-screenshots/desktop-after/` inspected visually. Mobile regression:
`scripts/screenshot-ux.mjs` 390px heights unchanged (Home 2708, My vault
3435, Activity 2650, More 1639), no-zoom viewport + 16px inputs asserted.
Harness: test-wallet-connect, test-owner-actions, test-phase9 ALL PASS.
