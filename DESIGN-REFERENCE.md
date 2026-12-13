# Leash — design reference (user-chosen 13 Dec 2026)

Reference site: https://coffer.aethereal.top/ — user said "pake referensi itu ya website nya".
Adopt the look-and-feel, NOT the content/branding. Leash keeps its own name, copy, logo.

## Recipe
- Rhythm: black bands (hero, manifesto, safeguards marquee, footer) alternating with off-white middle sections (roles, comparison table, pricing, FAQ). Optional Light/Dark toggle where black bands stay black.
- Palette (visual estimates): near-black blue bg #0A0D10–#0D1114; dark card #161B1F–#1B2126; off-white text #F2F3F0; muted #9AA0A3 (light sections #5A6066); primary accent mustard yellow #F2D24B (pill buttons, logo mark, badges); secondary lavender #B9B3E8 (headline second line gradient white→lavender); pastel tiles mint #CDEBDD, peach #F6D9C3, periwinkle #C9D2F2, pink #F2CFE0; light bg #F4F6F3, white cards.
- Typography: modern sans (Inter/Plus Jakarta Sans-like), headline 700–800, tracking ≈-0.03em, line-height ≈1.05, hero ≈80–88px desktop, H2 ≈44–52px, card titles 24–30px, body 15–17px lh 1.6. Labels/eyebrows/numbers/addresses: monospace uppercase 10–12px wide letter-spacing. Big stat numbers bold sans 56–72px.
- Layout: centered container ≈1240–1280px, generous section padding 96–140px vertical, low density, lots of whitespace. Hero centered; section headers left-aligned. Grids: 4-col cards, 2-col pricing, FAQ split 5/7, footer 3-col.
- Shapes: buttons/chips full pill (999px); big cards radius 24–32px; small tiles 16–20px; hairline borders (white 8% on dark, black 8% on light); flat on dark (no shadow), soft large shadow on white cards; sticky header semi-transparent blur.
- Imagery: none. Product data card IS the hero visual (status label mono + 4 pastel stat tiles + contract/winner links in card footer). Minimal line glyphs in small circles.
- Structure: sticky header (logo left, pill Menu center, toggle + Sign in + yellow pill CTA right) → menu overlay panel (numbered mono links 01–06 + side card) → centered hero (2-line headline, sub ≈640px, 2 buttons, big data card) → manifesto band → 4 pastel role cards → comparison table in white rounded card → "Enforced in code." safeguards marquee (auto-scroll, pause on hover) → 2 pricing cards (black featured w/ yellow badge overlapping top edge + white $0 card) → FAQ accordion (first open) → black footer CTA + giant fading wordmark (≈200px+, dark gray gradient) + bottom hairline bar.
- Buttons: primary yellow pill, black bold text ≈15px, padding ≈14×28px; secondary hairline outline pill transparent; no arrows, no shadow.
- Motion: brief splash, header blur, overlay backdrop blur, infinite marquee pause-on-hover, FAQ accordion +/−, instant theme toggle.
- Mobile: not verified on reference; design our own breakpoints (stack grids 1-col, clamp headline, table scrolls or restacks).

## Leash adaptation
- Hero headline: "Put your AI agent on a leash." (second line gradient)
- Hero data card: live allowance example — 4 pastel tiles: per-tx cap, daily cap, spent today, expiry/status; footer links: contract ID + latest payment tx.
- Roles → Owner / Agent / Merchant API / Contract (4 pastel cards).
- Comparison: client-side spend cap vs Leash on-chain policy.
- Safeguards marquee: policy rules (per-tx cap, daily cap, allowlist, expiry, revoke, events).
- Pricing → "No subscriptions" style cards adapted honestly (testnet demo / open source).
- Footer giant wordmark: "leash".
