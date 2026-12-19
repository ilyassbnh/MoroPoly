# Strategic Utility AI & Negotiations

**Status:** implemented

## Architecture (`BotStrategy`)
1. **Personalities:** Bots cycle across 3 archetypes (`tycoon`, `strategist`, `merchant`) controlling `reserveMult`, `auctionAggression`, `buildAggression`, `blockWeight`, and `stationBonus`.
2. **Board Threat Perception:** `perceiveBoard(bot)` scans tiles `2..12` ahead using exact 2d6 probabilities (`6/36` for 7, `5/36` for 6/8, etc.) to compute `expectedUpcomingRent`, `maxUpcomingRent`, and remaining `unownedCount`.
3. **Dynamic Cash Reserve:** `computeSafeReserve(bot)` scales from `85` to `340 د.م` based on upcoming rent threat and personality, lowering to `50–70 د.م` when completing or blocking a monopoly.
4. **Phase-Aware Jail Strategy:** `shouldLeaveJailEarly(bot)` exits jail immediately during expansion (`unownedCount >= 7`) or low threat (`expectedUpcomingRent < 42`), and stays in jail late-game to dodge built opponent monopolies.
5. **ROI & Traffic Building:** `scoreUpgradeCandidate()` ranks buildable properties by `(nextRent - currRent) / cost` + incoming opponent 2d6 traffic + even-build bonus, building up to 4 upgrades per turn.
