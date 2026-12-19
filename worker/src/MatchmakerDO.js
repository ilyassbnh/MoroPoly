import { DurableObject } from 'cloudflare:workers';
import { generateRoomCode, sanitizeCharId, sanitizeName } from './utils.js';

const QUEUE_MODES = {
  duel_2: { target: 2, startingCash: 1500, waitMs: 20_000 },
  standard_4: { target: 4, startingCash: 1500, waitMs: 20_000 }
};

export class MatchmakerDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.presence = new Map();
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  heartbeatAndStats(clientId = '') {
    const now = Date.now();
    const TTL_MS = 45_000;
    const cleanId = String(clientId || '').trim().slice(0, 64);
    if (cleanId) {
      this.presence.set(cleanId, now);
    }

    // Prune stale heartbeats older than 45 seconds
    for (const [id, lastSeen] of this.presence.entries()) {
      if (now - lastSeen > TTL_MS) {
        this.presence.delete(id);
      }
    }

    const activeIds = new Set(this.presence.keys());
    let searchingDuel = 0;
    let searchingClassic = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment();
      if (!att) continue;
      if (att.clientId) activeIds.add(att.clientId);
      if (att.mode === 'duel_2') searchingDuel++;
      else if (att.mode === 'standard_4') searchingClassic++;
    }

    return {
      ok: true,
      onlineCount: activeIds.size,
      searchingDuel,
      searchingClassic,
      searchingTotal: searchingDuel + searchingClassic,
      time: now
    };
  }

  sendJson(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch (_) {}
  }

  getQueueSockets(mode) {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment();
      if (att && att.mode === mode) {
        out.push({ ws, att });
      }
    }
    out.sort((a, b) => (a.att.joinedAt || 0) - (b.att.joinedAt || 0));
    return out;
  }

  broadcastQueueStatus(mode) {
    const cfg = QUEUE_MODES[mode];
    if (!cfg) return;
    const entries = this.getQueueSockets(mode);
    if (entries.length === 0) return;

    const now = Date.now();
    const oldestJoined = entries[0].att.joinedAt || now;
    const remainingMs = Math.max(0, oldestJoined + cfg.waitMs - now);
    const countdownSec = Math.ceil(remainingMs / 1000);

    for (const { ws } of entries) {
      this.sendJson(ws, {
        type: 'queue_status',
        mode,
        count: entries.length,
        target: cfg.target,
        countdownSec,
        canStartWithBots: remainingMs <= 0 || entries.length >= 1
      });
    }
  }

  async scheduleAlarmIfNeeded() {
    const now = Date.now();
    let earliest = null;

    for (const mode of Object.keys(QUEUE_MODES)) {
      const cfg = QUEUE_MODES[mode];
      const entries = this.getQueueSockets(mode);
      if (entries.length === 0) continue;

      if (entries.length >= cfg.target) {
        // Launch match shortly after WebSocket handshake finishes
        const soon = now + 150;
        if (earliest === null || soon < earliest) earliest = soon;
        continue;
      }

      const oldest = entries[0].att.joinedAt || now;
      const deadline = oldest + cfg.waitMs;
      if (deadline <= now) {
        if (entries.length >= 2) {
          const soon = now + 150;
          if (earliest === null || soon < earliest) earliest = soon;
        }
        // If only 1 player and timer already expired, stop waking until another joins or they click start_with_bots
        continue;
      }

      const nextTick = Math.min(deadline, now + 1000);
      if (earliest === null || nextTick < earliest) {
        earliest = nextTick;
      }
    }

    if (earliest !== null) {
      await this.ctx.storage.setAlarm(earliest);
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  async allocateUniqueRoomCode() {
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = generateRoomCode(6);
      const stub = this.env.GAME_ROOMS.getByName(code);
      const exists = await stub.roomExists();
      if (!exists) return { code, stub };
    }
    const fallback = generateRoomCode(7);
    return { code: fallback, stub: this.env.GAME_ROOMS.getByName(fallback) };
  }

  async launchMatch(mode, entries, allowSoloBotFill = false) {
    const cfg = QUEUE_MODES[mode];
    if (!cfg || entries.length === 0) return;
    if (!allowSoloBotFill && entries.length < 2) return;

    const selected = entries.slice(0, cfg.target);
    const botCount = Math.max(0, cfg.target - selected.length);
    const { code, stub } = await this.allocateUniqueRoomCode();

    const playersMeta = selected.map(e => ({
      clientId: e.att.clientId,
      name: e.att.name,
      charId: e.att.charId || ''
    }));

    await stub.createMatchedRoom({
      code,
      playersMeta,
      botCount,
      startingCash: cfg.startingCash
    });

    for (const { ws } of selected) {
      this.sendJson(ws, {
        type: 'matched',
        code,
        mode,
        humans: selected.length,
        bots: botCount
      });
      try {
        ws.close(4002, 'Matched');
      } catch (_) {}
    }

    console.log(
      JSON.stringify({
        event: 'quick_match_launched',
        mode,
        code,
        humans: selected.length,
        bots: botCount
      })
    );

    this.broadcastQueueStatus(mode);
    await this.scheduleAlarmIfNeeded();
  }

  async fetch(request) {
    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
      return new Response(JSON.stringify({ ok: false, error: 'Expected WebSocket upgrade.' }), {
        status: 426,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    const url = new URL(request.url);
    const clientId = String(url.searchParams.get('clientId') || '').slice(0, 64);
    const name = sanitizeName(url.searchParams.get('name'), 'لاعب');
    const charId = sanitizeCharId(url.searchParams.get('charId') || '');
    const rawMode = String(url.searchParams.get('mode') || 'standard_4');
    const mode = QUEUE_MODES[rawMode] ? rawMode : 'standard_4';

    if (!clientId) {
      return new Response(JSON.stringify({ ok: false, error: 'معرّف اللاعب ناقص.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    // Close any prior queued socket from the same clientId
    for (const existingWs of this.ctx.getWebSockets()) {
      const att = existingWs.deserializeAttachment();
      if (att && att.clientId === clientId) {
        try {
          existingWs.close(4001, 'Replaced by newer queue request');
        } catch (_) {}
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      clientId,
      name,
      charId,
      mode,
      joinedAt: Date.now()
    });

    this.broadcastQueueStatus(mode);
    await this.scheduleAlarmIfNeeded();

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, rawMessage) {
    if (rawMessage === 'ping') {
      try {
        ws.send('pong');
      } catch (_) {}
      return;
    }

    let msg;
    try {
      msg = JSON.parse(typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage));
    } catch (_) {
      return;
    }

    const att = ws.deserializeAttachment();
    if (!att) return;

    if (msg.type === 'cancel') {
      try {
        ws.close(4000, 'Cancelled');
      } catch (_) {}
      this.broadcastQueueStatus(att.mode);
      await this.scheduleAlarmIfNeeded();
      return;
    }

    if (msg.type === 'start_with_bots') {
      const entries = this.getQueueSockets(att.mode);
      if (entries.length > 0) {
        await this.launchMatch(att.mode, entries, true);
      }
    }
  }

  async webSocketClose(ws) {
    const att = ws.deserializeAttachment();
    if (att && att.mode) {
      this.broadcastQueueStatus(att.mode);
      await this.scheduleAlarmIfNeeded();
    }
  }

  async webSocketError(ws) {
    const att = ws.deserializeAttachment();
    if (att && att.mode) {
      this.broadcastQueueStatus(att.mode);
      await this.scheduleAlarmIfNeeded();
    }
  }

  async alarm() {
    const now = Date.now();
    for (const mode of Object.keys(QUEUE_MODES)) {
      const cfg = QUEUE_MODES[mode];
      const entries = this.getQueueSockets(mode);
      if (entries.length === 0) continue;

      const oldest = entries[0].att.joinedAt || now;
      const expired = now - oldest >= cfg.waitMs;

      if (entries.length >= cfg.target) {
        await this.launchMatch(mode, entries.slice(0, cfg.target), false);
      } else if (expired && entries.length >= 2) {
        // 2+ humans waited 20s -> launch now and fill remaining seats with AI bots!
        await this.launchMatch(mode, entries, false);
      } else {
        this.broadcastQueueStatus(mode);
      }
    }

    await this.scheduleAlarmIfNeeded();
  }
}
