# Web Audio Mixer & Game Feel

**Status:** implemented

## Audio Mixing Graph (`SoundFX`)
- **Buses:** `SFX`, `UI`, and `Ambience -> MusicDuck` all feed `Master -> DynamicsCompressor (threshold -3 dB, ratio 12:1) -> AnalyserNode -> destination`.
- **Perceptual Sliders:** Master, SFX, and Ambience sliders (`0–100%`) use quadratic gain mapping (`gain = v * v`, true `0` at mute), persisted to `localStorage`.
- **SFX Variation:** Footsteps (`step(i)`), wooden dice clatter (`diceTick()`), and clicks randomize pitch/gain and avoid repeating the last step pitch.
- **Adaptive Ambience & Ducking:** Procedural Moroccan Hijaz pluck ambience automatically ducks (`MusicDuck` → `0.22–0.35`) during cards, auctions, monopolies, tornado, jail, and victory, and suspends cleanly on `visibilitychange`.

## Game Feel & Accessibility (`GameFeel`)
- **Tiers:** `small` (trauma `0.14`), `medium` (trauma `0.36`, ~10 particles, tile squash-pop), `large` (trauma `0.78`, ~28 particles, stage tint flash).
- **Real-Time Trauma Loop:** Summed-sine offset & roll on `.board-3d-viewport`, decaying at `1.85/s` on wall-clock `dt`, sleeping `requestAnimationFrame` when idle.
- **Pooled Particles & Floating Popups:** Pre-allocated 72-particle canvas pool (`#fxParticleCanvas`) + floating cash/status labels (`#fxFloatLayer`).
- **Accessibility Settings (`#settingsModal`, key `S`):** Shake Strength (`0–100%`), Reduce Flashing (WCAG `<= 3/s` guard + border tint fallback), and Reduce Camera Motion (honors `prefers-reduced-motion: reduce`), with modal focus trap and focus restoration.
