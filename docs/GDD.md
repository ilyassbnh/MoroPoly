# دار المال — Dar El Mal (Game Design Document)

**Genre:** 3D Moroccan Real-Estate Board Game (2–8 players, Local + Real-Time Online)  
**Platform / Stack:** Single-file Web App (`index.html`: HTML/CSS 3D, Tailwind CSS, Web Audio API) + Cloudflare Workers Durable Objects (`worker/`) for WebSocket rooms and Quick Match.  
**Languages:** Arabic (`ar`, RTL default), French (`fr`), English (`en`).

## Core Fantasy & Pillars
1. **Moroccan Tabletop Charm:** 40-tile (`10×10`) square board traveling counter-clockwise from Zagora (`60 د.م`) to Casablanca (`500 د.م`), with Al-Boraq train fast-travel, Mint Tea Rest (`+50 د.م`), and 8 Moroccan figurines.
2. **Zero-Friction Tactical Play:** Switchable 2D top-down / 3D tilted tabletop view, floating deed cards, live slider-based trading & auctions, and smart AI opponents with distinct personalities.
3. **Tactile Feedback & Accessibility:** Multi-bus Web Audio mixer with procedural Moroccan Hijaz ambience, trauma-based camera shake, pooled particle bursts, floating cash popups, and Reduce Flashing / Reduce Motion toggles.

## Core Loop & Key Numbers
- **Starting Cash:** `1500 د.م` (configurable in Setup).
- **GO Bonus:** `+200 د.م` on passing or landing on tile `0`.
- **Board Composition (40 tiles):** 22 cities across 8 color groups (`60` to `500 د.م`), 4 Al-Boraq Train Stations (`200 د.م`; rent `35 / 75 / 150 / 300`), 2 Utilities (`160 د.م`; rent `dice × 8`, or `dice × 20` if both owned), 5 Chance tiles (`3` Bakht + `2` Souk), 2 Taxes (`-120` Income, `-200` Luxury), Jail (`10`, bail `80 د.م`), Tea Rest (`20`, `+50 د.م`), Go to Jail (`30`).
- **Doubles Rule:** Rolling doubles grants an extra roll; `3` consecutive doubles sends the player directly to Jail.
- **Rent Discounts:** Souk `-50%` discount card lasts `3` full rounds (`DISCOUNT_50_ROUNDS = 3`).
- **Online Inactivity:** `30s` turn timer (`ONLINE_TURN_TIMEOUT_MS = 30000`) enables Auto-Play cleanly.

## Feature Index
| Feature | Status | Design Note |
|---|---|---|
| 40-Tile 2D/3D Board & Core Economy | implemented | [index.html](../index.html) |
| Bakht & Souk Seeded Card Decks | implemented | [card-decks/design.md](features/card-decks/design.md) |
| Strategic Utility AI & Negotiations | implemented | [ai-opponents/design.md](features/ai-opponents/design.md) |
| Web Audio Mixer & Game Feel | implemented | [audio-and-feel/design.md](features/audio-and-feel/design.md) |
| Real-Time Multiplayer & Quick Match | implemented | [worker/src/GameRoomDO.js](../worker/src/GameRoomDO.js) |

## Decision Log
| Date | Decision | Rationale |
|---|---|---|
| 2026-12-19 | Replace random-with-replacement card draws with seeded Fisher-Yates `CardDeckEngine` | Eliminates back-to-back duplicate cards and ensures deterministic online sync. |
| 2026-12-19 | Add 2d6 threat perception, personalities, and ROI upgrade scoring to `BotStrategy` | Makes bots build high-traffic monopolies, block human sets, and stay in jail late-game when safer. |
| 2026-12-19 | Cache 40 tile DOM references and diff tokens/buildings in `renderBoardHighlights` | Eliminates 200 `getElementById` calls and redundant SVG re-parses on every movement hop. |
