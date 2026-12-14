# دار المال — Dar El Mal (إمبراطورية المدن المغربية)

A Moroccan real-estate board game built with HTML/CSS 3D/JavaScript/Tailwind CSS, supporting 2–8 players in **Local mode** (humans + negotiation AI bots) and **Real-Time Online Multiplayer** (Private Rooms + Public Quick Match) powered by **Cloudflare Workers + Durable Objects WebSockets**.

## Features
- **40-Tile (`10×10`) 2D/3D Moroccan Board:** Switchable `2D علوي` / `3D مائل` tabletop view, standing 3D figurines, 3D houses/hotels, animated dice, and zero-scroll responsive layouts across desktop, tablet, and phone.
- **22 Moroccan Cities (8 Color Groups):** Progressive economy from `60 د.م` (زاكورة) up to `500 د.م` (الدار البيضاء).
- **Al-Boraq Train Stations (🚆) & Utilities (⚡💧):** 4 stations with scaling rent and station-to-station fast travel; Electric & Water utilities (`×8` / `×20` dice multiplier).
- **Real-Time WebSocket Multiplayer (`worker/`):** Zero-polling Cloudflare Durable Objects (`GameRoomDO`) with instant move/trade/auction sync, 20s mobile reconnect grace window, automatic bot takeover on disconnect, and host promotion.
- **Public Quick Match (`MatchmakerDO`):** One-tap 2-player Duel or 4-player Classic matchmaking with smart AI bot backfill so solo players never get stuck waiting.
- **Offline Negotiation AI, Auctions & Debt Rescue:** Live AI counter-offers with volume-style price sliders, public auctions, house selling & mortgaging, and Moroccan Bakht/Surprise cards (VIP Pass, Optional Rent Shield, Tornado, `-50%` 3-round discount, Mystery Gifts).

## Local Development

### 1. Run the Real-Time Cloudflare Worker (WebSockets + Quick Match)
```bash
cd worker
npm install
npm run dev
```
The Worker listens on `http://localhost:8787` (`ws://localhost:8787`).

### 2. Serve the Frontend
Open a second terminal at the project root:
```bash
npx serve . -l 3000
```
Then open `http://localhost:3000` in two browser tabs to test Private Rooms and Quick Match.

### 3. Deploy the Cloudflare Worker
```bash
cd worker
npx wrangler login
npm run deploy
```
Then set `ONLINE_SERVER_URL` in `index.html` (or via `?server=https://your-worker.workers.dev`) to your deployed Worker URL.
