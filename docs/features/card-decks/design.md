# Bakht & Souk Card Decks

**Status:** implemented

## Rules & Zones
- **Two Separate Decks:** `bakht` (8 cards: VIP Jail Pass, Optional Rent Shield, Birthday `+40`/player, Mystery Gift, `+240` Bonus, `+160` Family Gift, Go to Start, Nearest Train) and `souk` (7 cards: Flight to Random City, Tour to Random City, Tornado `-1` house per color group, `-50%` Rent Discount for 3 rounds, `-85` Tea Treat, `-130` Radar Fine, Go to Jail).
- **Zones (`CardDeckEngine`):** Each deck maintains `drawPile`, `discardPile`, and `limbo`. Every card ID exists in exactly one zone at all times.
- **Resolution Flow:** `draw(deckType)` moves the top card from `drawPile` to `limbo` (reshuffling `discardPile` via Mulberry32 seeded Fisher-Yates only when `drawPile` is empty, never touching `limbo`). `finishResolve(deckType, cardId)` moves it from `limbo` to `discardPile` inside a `finally` block.
- **HUD Counter:** Physical 3D board decks display live `remaining/total` counts (`#deckBakhtCount`, `#deckSoukCount`).
- **Online Sync:** `CardDeckEngine.serialize()` / `hydrate()` are included in `serializeGameState()` and `applyRemoteGameState()`.
