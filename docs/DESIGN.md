# Nacre — Design direction

Goal: a first-time visitor should feel, within five seconds, that Nacre is a **serious,
technically excellent, honest** infrastructure company. Trust comes from clarity and
restraint, not from hype.

## Principles
1. **Honesty is the brand.** No fake logos, testimonials, user counts, uptime numbers or
   prices we can't back with live data. Unbuilt features are labelled *Coming soon*.
   Provider names appear as plain text (they are trademarks of their owners).
2. **Show, don't claim.** The hero shows the exact code change (base URL + key). Security
   claims are specific and verifiable ("keys stored as SHA-256 hashes, shown once"),
   never vague ("bank-grade security").
3. **Restraint.** One accent (the nacre gradient), used sparingly: logo, one headline
   phrase, focus rings, the primary CTA glow. Everything else is neutral.
4. **Developer-native.** Monospace for code, ids, numbers and keys. Dense but calm.
5. **Accessible.** WCAG AA contrast, visible focus, full keyboard use, honours
   `prefers-reduced-motion`.

## Visual language
- **Canvas:** near-black, slightly cool (`oklch(0.14 0.006 265)`), never pure black.
- **Nacre accent:** mother-of-pearl gradient — rose `#f5c6d6` → lilac `#c9b8f5` →
  aqua `#9ee6e6` → mint `#bdf2d0`. CSS: `--nacre-gradient`. Used for text via
  `bg-clip-text`, borders via mask, and soft background glows at ≤ 20% opacity.
- **Surfaces:** cards at `white / 2–4%` with a 1px `white / 8%` hairline border, 12px radius.
- **Type:** Geist Sans (UI) and Geist Mono (code/data), self-hosted via the `geist`
  package (no third-party font requests). Headlines tight tracking (-0.03em).
- **Texture:** a faint dot grid masked with a radial fade behind the hero; nothing else.
- **Motion:** 150–200ms ease-out on hover/focus; no parallax, no autoplay.
- **Status colours:** emerald = live/ok, amber = coming soon/attention, red = destructive.
- **Charts:** one series per chart, in `--chart-1` (`#9887ef`, the brand's violet), which
  passes the data-viz palette checks on the canvas (lightness band, chroma floor, ≥ 3:1
  contrast); the lighter `--nacre-lilac` does not, so it is never used for data. Thin bars
  with 4px rounded ends on the baseline, a faint 3-line grid, a hover tooltip on every bar,
  and a screen-reader table. Never two y-axes; a second measure gets its own chart or a
  metric toggle. Text in charts uses text colours, never the series colour.

## Page patterns
- **Landing:** nav → hero (headline, sub, 2 CTAs, trust micro-row, code window with
  Python/Node/curl tabs) → "works with" provider strip → feature bento (routing &
  fallback, BYOK, Pearl-subsidised open models, OpenAI-compatible, analytics) → how it
  works (3 steps) → why open models cost less (Pearl, with honest caveats) → security
  commitments → roadmap (Live / Coming soon) → FAQ → CTA band → footer.
- **Auth:** split screen — form on the left, brand panel with the security commitments
  on the right (hidden on mobile).
- **Dashboard:** left sidebar (logo, nav, account), content max-width 1100px, page
  header with title + one primary action. Unbuilt sections are visible but disabled
  with a *Soon* badge, so users see where the product is going.
- **Secrets UX:** a newly created key is shown once in a dialog with copy button and a
  clear "you won't see this again" warning; lists show only the prefix (`nk_live_abcd…`).
