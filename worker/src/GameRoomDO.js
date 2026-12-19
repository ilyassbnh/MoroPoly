import { DurableObject } from 'cloudflare:workers';
import {
  ALLOWED_STARTING_CASH,
  DISCONNECT_GRACE_MS,
  LOBBY_GRACE_MS,
  MAX_CHAT_HISTORY,
  MAX_PLAYERS,
  MOROCCAN_CHARACTERS,
  ROOM_TTL_MS,
  buildInitialOnlineGame,
  getCharacterById,
  sanitizeCharId,
  sanitizeChatText,
  sanitizeName
} from './utils.js';

function sanitizeRoomForClient(room, requesterClientId) {
  if (!room) return null;
  const mySeat = room.seats.find(s => s.clientId === requesterClientId);
  const replacedRecord = Array.isArray(room.botReplacedSeats) && requesterClientId
    ? room.botReplacedSeats.find(r => r.clientId === requesterClientId)
    : null;
  const replacedByBot = Boolean(
    replacedRecord ||
    (Array.isArray(room.botReplacedClients) &&
      requesterClientId &&
      room.botReplacedClients.includes(requesterClientId))
  );
  const reclaimPlayer =
    replacedRecord &&
    room.status === 'playing' &&
    room.game &&
    Array.isArray(room.game.players)
      ? room.game.players.find(pl => pl.id === replacedRecord.slot)
      : null;
  const canReclaimSeat = Boolean(
    !mySeat &&
    room.status === 'playing' &&
    replacedRecord &&
    reclaimPlayer &&
    !reclaimPlayer.bankrupt
  );
  return {
    code: room.code,
    status: room.status,
    version: room.version,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    startingCash: room.startingCash,
    botCount: room.botCount,
    hostSlot: room.hostSlot,
    isQuickMatch: Boolean(room.isQuickMatch),
    mySlot: mySeat ? mySeat.slot : -1,
    isHost: Boolean(mySeat && mySeat.slot === room.hostSlot),
    replacedByBot,
    canReclaimSeat,
    reclaimSlot: canReclaimSeat ? replacedRecord.slot : -1,
    seats: room.seats.map(s => ({
      slot: s.slot,
      name: s.name,
      charId: s.charId || getCharacterById('', s.slot).id,
      isHost: s.slot === room.hostSlot,
      isMe: s.clientId === requesterClientId,
      connected: !s.disconnectedAt,
      lastSeen: s.lastSeen
    })),
    chat: Array.isArray(room.chat) ? room.chat : [],
    game: room.game || null
  };
}

function replaceSeatWithBot(room, slot, reasonText, now) {
  let changed = false;

  const seatIdx = room.seats.findIndex(s => s.slot === slot);
  let oldName = 'لاعب';
  let removedClientId = '';
  let removedCharId = getCharacterById('', slot).id;
  if (seatIdx >= 0) {
    oldName = room.seats[seatIdx].name || oldName;
    removedClientId = room.seats[seatIdx].clientId || '';
    removedCharId = room.seats[seatIdx].charId || removedCharId;
    room.seats.splice(seatIdx, 1);
    changed = true;
  }

  const cleanOriginalName = String(oldName).replace(/\s*\((Bot|روبوت)\)\s*$/i, '').trim() || 'لاعب';

  if (removedClientId) {
    if (!Array.isArray(room.botReplacedClients)) room.botReplacedClients = [];
    if (!room.botReplacedClients.includes(removedClientId)) {
      room.botReplacedClients.push(removedClientId);
    }
    if (!Array.isArray(room.botReplacedSeats)) room.botReplacedSeats = [];
    room.botReplacedSeats = room.botReplacedSeats.filter(
      r => r.clientId !== removedClientId && r.slot !== slot
    );
    room.botReplacedSeats.push({
      clientId: removedClientId,
      slot,
      name: cleanOriginalName,
      charId: removedCharId,
      replacedAt: now
    });
  }

  // Promote next connected human to Host if Host departed
  if (slot === room.hostSlot && room.seats.length > 0) {
    const connectedSeat = room.seats.find(s => !s.disconnectedAt) || room.seats[0];
    room.hostSlot = connectedSeat.slot;
    changed = true;
  }

  if (room.status === 'playing' && room.game && Array.isArray(room.game.players)) {
    const p = room.game.players.find(pl => pl.id === slot);
    if (p && !p.isBot) {
      oldName = p.name || oldName;
      p.isBot = true;
      p.autoPlay = false;
      p.replacedOffline = true;
      if (!p.name.includes('روبوت') && !p.name.includes('Bot')) {
        p.name = `${p.name} (Bot)`;
      }
      changed = true;

      if (
        room.game.pendingTrade &&
        (room.game.pendingTrade.fromId === slot || room.game.pendingTrade.toId === slot)
      ) {
        room.game.pendingTrade = null;
      }

      if (room.game.activeAuction && Array.isArray(room.game.activeAuction.bidders)) {
        const entry = room.game.activeAuction.bidders.find(b => b.playerId === slot);
        if (entry && !entry.folded) {
          entry.aiMax = Math.max(0, Math.floor((Math.max(0, p.cash - 120) * 0.5) / 10) * 10);
        }
      }

      const toastMsg = `🤖 ${oldName} ${reasonText} وتم تعويضه بروبوت!`;
      room.game.toastEvent = {
        id: `botrep_${now}_${slot}`,
        text: toastMsg
      };
      if (room.game.players[room.game.currentPlayerIndex]?.id === slot) {
        room.game.centerPrompt = toastMsg;
      }
    }
  }

  return changed;
}

function canClientSyncGame(room, clientId) {
  const seat = room.seats.find(s => s.clientId === clientId);
  if (!seat) return false;
  if (seat.slot === room.hostSlot) return true;
  const g = room.game;
  if (!g || !Array.isArray(g.players)) return false;

  if (g.activeAuction && g.activeAuction.currentBidderId === seat.slot) return true;
  if (g.pendingTrade && (g.pendingTrade.toId === seat.slot || g.pendingTrade.fromId === seat.slot)) {
    return true;
  }
  const current = g.players[g.currentPlayerIndex];
  if (current && current.id === seat.slot) return true;

  return false;
}

export class GameRoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Keep mobile WebSockets alive with zero DO wakeups or billable compute
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async loadRoom() {
    return (await this.ctx.storage.get('room')) || null;
  }

  async saveRoom(room) {
    await this.ctx.storage.put('room', room);
  }

  hasActiveSocketForClient(clientId, excludeWs = null) {
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      if (ws === excludeWs) continue;
      const att = ws.deserializeAttachment();
      if (att && att.clientId === clientId) return true;
    }
    return false;
  }

  async scheduleNextAlarm(room) {
    if (!room) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const graceMs = room.status === 'playing' ? DISCONNECT_GRACE_MS : LOBBY_GRACE_MS;
    let earliest = (room.updatedAt || Date.now()) + ROOM_TTL_MS;

    for (const seat of room.seats) {
      if (seat.disconnectedAt) {
        const deadline = seat.disconnectedAt + graceMs;
        if (deadline < earliest) earliest = deadline;
      }
    }

    await this.ctx.storage.setAlarm(Math.max(Date.now() + 250, earliest));
  }

  sendJson(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch (_) {}
  }

  broadcastRoom(room, ackTargetWs = null, ackReqId = null) {
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      const att = ws.deserializeAttachment() || {};
      const payload = {
        type: 'room_state',
        version: room.version,
        room: sanitizeRoomForClient(room, att.clientId || '')
      };
      if (ackTargetWs && ws === ackTargetWs && ackReqId) {
        payload.ackReqId = ackReqId;
      }
      this.sendJson(ws, payload);
    }
  }

  broadcastChat(chatMsg) {
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      this.sendJson(ws, { type: 'chat_message', message: chatMsg });
    }
  }

  pickAvailableCharId(room, preferredCharId, fallbackSlot = 0) {
    const clean = sanitizeCharId(preferredCharId);
    const taken = new Set(room.seats.map(s => s.charId).filter(Boolean));
    if (clean && !taken.has(clean)) return clean;
    const free = MOROCCAN_CHARACTERS.find(c => !taken.has(c.id));
    return free ? free.id : getCharacterById(clean, fallbackSlot).id;
  }

  // --- RPC Methods ---

  async roomExists() {
    const room = await this.loadRoom();
    return Boolean(room);
  }

  async createRoom({ code, hostName, clientId, charId = '', startingCash = 1500, botCount = 0 }) {
    const now = Date.now();
    const cleanCash = ALLOWED_STARTING_CASH.includes(Number(startingCash))
      ? Number(startingCash)
      : 1500;
    const cleanBots = Math.min(MAX_PLAYERS - 1, Math.max(0, Number(botCount) || 0));
    const hostCharId = sanitizeCharId(charId) || MOROCCAN_CHARACTERS[0].id;

    const room = {
      code,
      status: 'lobby',
      version: 1,
      createdAt: now,
      updatedAt: now,
      startingCash: cleanCash,
      botCount: cleanBots,
      hostSlot: 0,
      isQuickMatch: false,
      botReplacedClients: [],
      seats: [
        {
          slot: 0,
          name: sanitizeName(hostName, 'أمين'),
          charId: hostCharId,
          clientId,
          joinedAt: now,
          lastSeen: now,
          hasConnectedOnce: false,
          disconnectedAt: now // Cleared as soon as host opens WebSocket
        }
      ],
      chat: [],
      game: null
    };

    await this.saveRoom(room);
    await this.scheduleNextAlarm(room);

    console.log(JSON.stringify({ event: 'room_created', code, hostName: room.seats[0].name }));
    return {
      ok: true,
      version: room.version,
      room: sanitizeRoomForClient(room, clientId)
    };
  }

  async createMatchedRoom({ code, playersMeta, botCount = 0, startingCash = 1500 }) {
    const now = Date.now();
    const usedChars = new Set();
    const seats = playersMeta.slice(0, MAX_PLAYERS).map((pm, idx) => {
      let cid = sanitizeCharId(pm.charId);
      if (!cid || usedChars.has(cid)) {
        const free = MOROCCAN_CHARACTERS.find(c => !usedChars.has(c.id));
        cid = free ? free.id : getCharacterById('', idx).id;
      }
      usedChars.add(cid);
      return {
        slot: idx,
        name: sanitizeName(pm.name, `لاعب ${idx + 1}`),
        charId: cid,
        clientId: pm.clientId,
        joinedAt: now,
        lastSeen: now,
        hasConnectedOnce: false,
        disconnectedAt: now // Each matched client clears this upon WebSocket connect within 20s
      };
    });

    const safeBots = Math.min(Math.max(0, MAX_PLAYERS - seats.length), Math.max(0, Number(botCount) || 0));
    const game = buildInitialOnlineGame(seats, safeBots, startingCash, true);

    const room = {
      code,
      status: 'playing',
      version: 1,
      createdAt: now,
      updatedAt: now,
      startingCash,
      botCount: safeBots,
      hostSlot: 0,
      isQuickMatch: true,
      botReplacedClients: [],
      seats,
      chat: [],
      game
    };

    await this.saveRoom(room);
    await this.scheduleNextAlarm(room);

    console.log(
      JSON.stringify({
        event: 'quick_match_room_created',
        code,
        humans: seats.length,
        bots: safeBots
      })
    );

    return { ok: true, code };
  }

  // --- WebSocket Upgrade Handler ---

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
    const rawName = url.searchParams.get('name') || '';
    const rawCharId = sanitizeCharId(url.searchParams.get('charId') || '');

    if (!clientId) {
      return new Response(JSON.stringify({ ok: false, error: 'معرّف اللاعب ناقص.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    const room = await this.loadRoom();
    if (!room) {
      return new Response(
        JSON.stringify({ ok: false, error: 'الغرفة غير موجودة أو انتهت صلاحيتها.' }),
        { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    }

    // Close any previous open WebSocket from the exact same clientId (e.g., tab reload / reconnect)
    for (const existingWs of this.ctx.getWebSockets()) {
      const att = existingWs.deserializeAttachment();
      if (att && att.clientId === clientId) {
        try {
          existingWs.close(4001, 'Replaced by newer connection');
        } catch (_) {}
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      clientId,
      name: sanitizeName(rawName, ''),
      charId: rawCharId,
      lastChatAt: 0
    });

    await this.handleJoin(room, clientId, rawName, rawCharId, server);

    return new Response(null, { status: 101, webSocket: client });
  }

  async handleJoin(room, clientId, rawName, rawCharId, ws) {
    const now = Date.now();
    // If this player went offline during an active game and was replaced by a bot,
    // let them join as a spectator with the option to exit bot mode and reclaim their seat.
    const hasReplacedRecord =
      (Array.isArray(room.botReplacedSeats) && room.botReplacedSeats.some(r => r.clientId === clientId)) ||
      (Array.isArray(room.botReplacedClients) && room.botReplacedClients.includes(clientId));
    if (room.status === 'playing' && hasReplacedRecord) {
      const sanitized = sanitizeRoomForClient(room, clientId);
      this.sendJson(ws, {
        type: 'room_state',
        version: room.version,
        spectator: true,
        replacedByBot: true,
        canReclaimSeat: sanitized.canReclaimSeat,
        room: sanitized
      });
      return;
    }

    const existing = room.seats.find(s => s.clientId === clientId);

    if (existing) {
      const wasDisconnected = Boolean(existing.disconnectedAt);
      existing.lastSeen = now;
      existing.hasConnectedOnce = true;
      existing.disconnectedAt = null;
      let bumped = wasDisconnected;

      if (room.status === 'lobby' && rawName) {
        const clean = sanitizeName(rawName, existing.name);
        if (clean !== existing.name) {
          existing.name = clean;
          bumped = true;
        }
      }
      if (room.status === 'lobby' && rawCharId && rawCharId !== existing.charId) {
        const takenByOther = room.seats.some(s => s.clientId !== clientId && s.charId === rawCharId);
        if (!takenByOther) {
          existing.charId = rawCharId;
          bumped = true;
        }
      }

      if (bumped) {
        room.version += 1;
        room.updatedAt = now;
      }

      await this.saveRoom(room);
      await this.scheduleNextAlarm(room);

      if (bumped) {
        this.broadcastRoom(room);
      } else {
        this.sendJson(ws, {
          type: 'room_state',
          version: room.version,
          reconnected: true,
          room: sanitizeRoomForClient(room, clientId)
        });
      }
      return;
    }

    if (room.status !== 'lobby') {
      // Join live as spectator
      this.sendJson(ws, {
        type: 'room_state',
        version: room.version,
        spectator: true,
        room: sanitizeRoomForClient(room, clientId)
      });
      return;
    }

    if (room.seats.length >= MAX_PLAYERS) {
      this.sendJson(ws, {
        type: 'error',
        code: 'ROOM_FULL',
        error: 'الغرفة ممتلئة (الحد الأقصى 8 لاعبين).'
      });
      try {
        ws.close(4003, 'Room full');
      } catch (_) {}
      return;
    }

    const usedSlots = new Set(room.seats.map(s => s.slot));
    let nextSlot = 0;
    while (usedSlots.has(nextSlot)) nextSlot += 1;

    room.seats.push({
      slot: nextSlot,
      name: sanitizeName(rawName, `لاعب ${room.seats.length + 1}`),
      charId: this.pickAvailableCharId(room, rawCharId, nextSlot),
      clientId,
      joinedAt: now,
      lastSeen: now,
      hasConnectedOnce: true,
      disconnectedAt: null
    });

    const maxBots = Math.max(0, MAX_PLAYERS - room.seats.length);
    if (room.botCount > maxBots) room.botCount = maxBots;

    room.version += 1;
    room.updatedAt = now;
    await this.saveRoom(room);
    await this.scheduleNextAlarm(room);
    this.broadcastRoom(room);
  }

  async handleReclaimSeat(room, clientId, ackReqId, ws) {
    const now = Date.now();
    const alreadySeated = room.seats.find(s => s.clientId === clientId);
    if (alreadySeated) {
      this.sendJson(ws, {
        type: 'room_state',
        version: room.version,
        reclaimed: true,
        ackReqId,
        room: sanitizeRoomForClient(room, clientId)
      });
      return;
    }

    if (room.status !== 'playing' || !room.game || !Array.isArray(room.game.players)) {
      this.sendJson(ws, { type: 'error', ackReqId, error: 'لا يمكن استرجاع المقعد الآن.' });
      return;
    }

    const rec = Array.isArray(room.botReplacedSeats)
      ? room.botReplacedSeats.find(r => r.clientId === clientId)
      : null;

    if (!rec) {
      this.sendJson(ws, { type: 'error', ackReqId, error: 'لا يوجد مقعد محفوظ لهذا اللاعب.' });
      return;
    }

    if (room.seats.some(s => s.slot === rec.slot)) {
      this.sendJson(ws, { type: 'error', ackReqId, error: 'المقعد مشغول حالياً.' });
      return;
    }

    const player = room.game.players.find(pl => pl.id === rec.slot);
    if (!player || player.bankrupt) {
      this.sendJson(ws, { type: 'error', ackReqId, error: 'لا يمكنك استرجاع مقعد مفلس أو غير موجود.' });
      return;
    }

    room.seats.push({
      slot: rec.slot,
      name: rec.name || player.name || `لاعب ${rec.slot + 1}`,
      charId: rec.charId || player.charId || getCharacterById('', rec.slot).id,
      clientId,
      joinedAt: now,
      lastSeen: now,
      hasConnectedOnce: true,
      disconnectedAt: null
    });
    room.seats.sort((a, b) => a.slot - b.slot);

    if (Array.isArray(room.botReplacedSeats)) {
      room.botReplacedSeats = room.botReplacedSeats.filter(r => r.clientId !== clientId && r.slot !== rec.slot);
    }
    if (Array.isArray(room.botReplacedClients)) {
      room.botReplacedClients = room.botReplacedClients.filter(id => id !== clientId);
    }

    player.isBot = false;
    player.autoPlay = false;
    player.replacedOffline = false;
    player.name = rec.name || String(player.name || '').replace(/\s*\((Bot|روبوت)\)\s*$/i, '').trim() || `لاعب ${rec.slot + 1}`;

    if (!room.seats.some(s => s.slot === room.hostSlot) || room.seats.length === 1) {
      room.hostSlot = rec.slot;
    }

    const toastMsg = `👤 ${player.name} عاد للعب وخرج من وضع الروبوت!`;
    room.game.toastEvent = {
      id: `reclaim_${now}_${rec.slot}`,
      text: toastMsg
    };
    if (room.game.players[room.game.currentPlayerIndex]?.id === rec.slot) {
      room.game.centerPrompt = toastMsg;
    }

    room.version += 1;
    room.updatedAt = now;
    await this.saveRoom(room);
    await this.scheduleNextAlarm(room);

    this.sendJson(ws, {
      type: 'room_state',
      version: room.version,
      reclaimed: true,
      ackReqId,
      room: sanitizeRoomForClient(room, clientId)
    });
    this.broadcastRoom(room, ws);
    console.log(JSON.stringify({ event: 'seat_reclaimed', code: room.code, slot: rec.slot }));
  }

  // --- Hibernation WebSocket Handlers ---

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
      this.sendJson(ws, { type: 'error', error: 'رسالة غير صالحة.' });
      return;
    }

    const att = ws.deserializeAttachment() || {};
    const clientId = String(att.clientId || msg.clientId || '').slice(0, 64);
    if (!clientId) {
      this.sendJson(ws, { type: 'error', error: 'معرّف اللاعب ناقص.' });
      return;
    }

    const room = await this.loadRoom();
    if (!room) {
      this.sendJson(ws, {
        type: 'error',
        code: 'NOT_FOUND',
        error: 'الغرفة غير موجودة أو انتهت صلاحيتها.'
      });
      try {
        ws.close(4004, 'Room not found');
      } catch (_) {}
      return;
    }

    const now = Date.now();
    const action = String(msg.type || msg.action || '');

    // Refresh presence on any active message
    const senderSeat = room.seats.find(s => s.clientId === clientId);
    if (senderSeat) {
      senderSeat.lastSeen = now;
      senderSeat.disconnectedAt = null;
    }

    if (action === 'join') {
      await this.handleJoin(room, clientId, msg.name || att.name || '', sanitizeCharId(msg.charId || att.charId || ''), ws);
      return;
    }

    if (action === 'reclaim_seat') {
      await this.handleReclaimSeat(room, clientId, msg.ackReqId || null, ws);
      return;
    }

    if (action === 'set_char') {
      if (!senderSeat || room.status !== 'lobby') return;
      const desired = sanitizeCharId(msg.charId);
      if (!desired) return;
      const takenByOther = room.seats.some(s => s.clientId !== clientId && s.charId === desired);
      if (takenByOther) {
        this.sendJson(ws, { type: 'error', error: 'هاد الشخصية مختارة بالفعل من طرف لاعب آخر.' });
        return;
      }
      senderSeat.charId = desired;
      room.version += 1;
      room.updatedAt = now;
      await this.saveRoom(room);
      this.broadcastRoom(room);
      return;
    }

    if (action === 'chat') {
      const text = sanitizeChatText(msg.text);
      if (!text) return;
      if (now - (att.lastChatAt || 0) < 500) return; // Basic anti-spam throttle
      ws.serializeAttachment({ ...att, lastChatAt: now });

      const ch = senderSeat
        ? getCharacterById(senderSeat.charId, senderSeat.slot)
        : getCharacterById(att.charId, 0);
      const chatMsg = {
        id: `c_${now}_${Math.random().toString(36).slice(2, 6)}`,
        senderSlot: senderSeat ? senderSeat.slot : -1,
        senderName: senderSeat ? senderSeat.name : (att.name || 'متفرج'),
        senderCharId: ch.id,
        senderToken: ch.token,
        senderColor: ch.color,
        text,
        ts: now
      };

      if (!Array.isArray(room.chat)) room.chat = [];
      room.chat.push(chatMsg);
      if (room.chat.length > MAX_CHAT_HISTORY) {
        room.chat = room.chat.slice(-MAX_CHAT_HISTORY);
      }
      room.updatedAt = now;
      await this.saveRoom(room);
      this.broadcastChat(chatMsg);
      return;
    }

    if (action === 'config') {
      if (!senderSeat || senderSeat.slot !== room.hostSlot) {
        this.sendJson(ws, { type: 'error', error: 'فقط منشئ الغرفة يمكنه تعديل الإعدادات.' });
        return;
      }
      if (room.status !== 'lobby') {
        this.sendJson(ws, { type: 'error', error: 'اللعبة بدات بالفعل.' });
        return;
      }
      if (msg.startingCash !== undefined) {
        const cash = Number(msg.startingCash);
        if (ALLOWED_STARTING_CASH.includes(cash)) room.startingCash = cash;
      }
      if (msg.botCount !== undefined) {
        const maxBots = Math.max(0, MAX_PLAYERS - room.seats.length);
        room.botCount = Math.min(maxBots, Math.max(0, Number(msg.botCount) || 0));
      }
      room.version += 1;
      room.updatedAt = now;
      await this.saveRoom(room);
      await this.scheduleNextAlarm(room);
      this.broadcastRoom(room);
      return;
    }

    if (action === 'kick') {
      if (!senderSeat || senderSeat.slot !== room.hostSlot || room.status !== 'lobby') {
        this.sendJson(ws, { type: 'error', error: 'غير مسموح.' });
        return;
      }
      const targetSlot = Number(msg.targetSlot);
      if (targetSlot === room.hostSlot) {
        this.sendJson(ws, { type: 'error', error: 'لا يمكن طرد منشئ الغرفة.' });
        return;
      }
      const kickedSeat = room.seats.find(s => s.slot === targetSlot);
      room.seats = room.seats.filter(s => s.slot !== targetSlot);
      room.version += 1;
      room.updatedAt = now;
      await this.saveRoom(room);
      await this.scheduleNextAlarm(room);

      if (kickedSeat) {
        for (const sock of this.ctx.getWebSockets()) {
          const sAtt = sock.deserializeAttachment();
          if (sAtt && sAtt.clientId === kickedSeat.clientId) {
            this.sendJson(sock, {
              type: 'kicked',
              error: 'تمت إزالتك من الغرفة من طرف المضيف.'
            });
            try {
              sock.close(4005, 'Kicked by host');
            } catch (_) {}
          }
        }
      }
      this.broadcastRoom(room);
      return;
    }

    if (action === 'start') {
      if (!senderSeat || senderSeat.slot !== room.hostSlot) {
        this.sendJson(ws, { type: 'error', error: 'فقط منشئ الغرفة يمكنه بدء اللعب.' });
        return;
      }
      if (!msg.game || !Array.isArray(msg.game.players) || msg.game.players.length < 2) {
        this.sendJson(ws, {
          type: 'error',
          error: 'خاص على الأقل لاعبين اثنين باش تبدا اللعبة.'
        });
        return;
      }

      room.seats.sort((a, b) => a.slot - b.slot);
      room.seats.forEach((s, i) => {
        if (s.slot === room.hostSlot) room.hostSlot = i;
        s.slot = i;
        s.lastSeen = now;
      });

      room.status = 'playing';
      room.game = msg.game;
      room.version += 1;
      room.updatedAt = now;
      await this.saveRoom(room);
      await this.scheduleNextAlarm(room);
      this.broadcastRoom(room);
      return;
    }

    if (action === 'rematch') {
      if (!senderSeat || senderSeat.slot !== room.hostSlot) {
        this.sendJson(ws, { type: 'error', error: 'فقط منشئ الغرفة يمكنه إعادة الجولة.' });
        return;
      }
      room.status = 'lobby';
      room.game = null;
      room.botReplacedClients = [];
      room.version += 1;
      room.updatedAt = now;
      await this.saveRoom(room);
      await this.scheduleNextAlarm(room);
      this.broadcastRoom(room);
      return;
    }

    if (action === 'leave') {
      const idx = room.seats.findIndex(s => s.clientId === clientId);
      if (idx >= 0) {
        const leaving = room.seats[idx];
        if (room.status === 'lobby') {
          room.seats.splice(idx, 1);
          if (room.seats.length === 0) {
            await this.ctx.storage.delete('room');
            await this.ctx.storage.deleteAlarm();
            try {
              ws.close(4000, 'Left room');
            } catch (_) {}
            return;
          }
          if (leaving.slot === room.hostSlot) {
            room.hostSlot = room.seats[0].slot;
          }
        } else {
          replaceSeatWithBot(room, leaving.slot, 'غادر اللعبة', now);
          if (room.seats.length === 0) {
            await this.ctx.storage.delete('room');
            await this.ctx.storage.deleteAlarm();
            try {
              ws.close(4000, 'Left room');
            } catch (_) {}
            return;
          }
        }
        room.version += 1;
        room.updatedAt = now;
        await this.saveRoom(room);
        await this.scheduleNextAlarm(room);
      }

      try {
        ws.close(4000, 'Left room');
      } catch (_) {}
      this.broadcastRoom(room);
      return;
    }

    if (action === 'sync') {
      if (room.status !== 'playing') {
        this.sendJson(ws, { type: 'error', error: 'الغرفة ليست في حالة لعب.' });
        return;
      }
      if (!senderSeat) {
        this.sendJson(ws, { type: 'error', error: 'لست لاعباً في هذه الغرفة.' });
        return;
      }

      const allowSelfAutoPlay = Boolean(msg.selfAutoPlayToggle);
      if (!allowSelfAutoPlay && !canClientSyncGame(room, clientId)) {
        this.sendJson(ws, {
          type: 'stale',
          ackReqId: msg.reqId || null,
          version: room.version,
          room: sanitizeRoomForClient(room, clientId)
        });
        return;
      }

      const baseVersion = Number(msg.baseVersion || 0);
      if (baseVersion > 0 && baseVersion < room.version) {
        this.sendJson(ws, {
          type: 'stale',
          ackReqId: msg.reqId || null,
          version: room.version,
          room: sanitizeRoomForClient(room, clientId)
        });
        return;
      }

      if (!msg.game) {
        this.sendJson(ws, { type: 'error', ackReqId: msg.reqId || null, error: 'بيانات الحالة ناقصة.' });
        return;
      }

      room.game = msg.game;
      room.version += 1;
      room.updatedAt = now;
      await this.saveRoom(room);
      await this.scheduleNextAlarm(room);
      this.broadcastRoom(room, ws, msg.reqId || null);
      return;
    }

    this.sendJson(ws, { type: 'error', error: 'إجراء غير معروف.' });
  }

  async handleSocketDisconnect(ws, code) {
    // 4000 = intentional leave, 4001 = replaced by newer socket, 4003/4004/4005 = rejected/kicked
    if (code === 4000 || code === 4001 || code === 4003 || code === 4004 || code === 4005) {
      return;
    }

    const att = ws.deserializeAttachment();
    if (!att || !att.clientId) return;

    if (this.hasActiveSocketForClient(att.clientId, ws)) {
      return;
    }

    const room = await this.loadRoom();
    if (!room) return;

    const seat = room.seats.find(s => s.clientId === att.clientId);
    if (!seat) return;

    const now = Date.now();
    // If the game is already in progress and the player had connected,
    // going offline PERMANENTLY turns them into a bot — they cannot resume if they come back!
    if (room.status === 'playing' && seat.hasConnectedOnce !== false) {
      if (replaceSeatWithBot(room, seat.slot, 'انقطع اتصاله', now)) {
        room.version += 1;
        room.updatedAt = now;
        await this.saveRoom(room);
        await this.scheduleNextAlarm(room);
        this.broadcastRoom(room);
        console.log(JSON.stringify({ event: 'offline_replaced_with_bot', code: room.code, slot: seat.slot }));
        return;
      }
    }

    seat.disconnectedAt = now;
    await this.saveRoom(room);
    await this.scheduleNextAlarm(room);
  }

  async webSocketClose(ws, code) {
    await this.handleSocketDisconnect(ws, code);
  }

  async webSocketError(ws) {
    await this.handleSocketDisconnect(ws, 1006);
  }

  async alarm() {
    const room = await this.loadRoom();
    if (!room) return;

    const now = Date.now();

    // Expire abandoned rooms after 24h
    if (now >= (room.updatedAt || room.createdAt || now) + ROOM_TTL_MS && this.ctx.getWebSockets().length === 0) {
      await this.ctx.storage.delete('room');
      console.log(JSON.stringify({ event: 'room_expired', code: room.code }));
      return;
    }

    const graceMs = room.status === 'playing' ? DISCONNECT_GRACE_MS : LOBBY_GRACE_MS;
    let changed = false;

    const expiredSeats = room.seats.filter(
      s => s.disconnectedAt && now - s.disconnectedAt >= graceMs && !this.hasActiveSocketForClient(s.clientId)
    );

    if (expiredSeats.length > 0) {
      if (room.status === 'playing') {
        for (const stale of expiredSeats) {
          if (replaceSeatWithBot(room, stale.slot, 'انقطع اتصاله', now)) {
            changed = true;
          }
        }
      } else {
        const expiredIds = new Set(expiredSeats.map(s => s.clientId));
        room.seats = room.seats.filter(s => !expiredIds.has(s.clientId));
        changed = true;
        if (room.seats.length > 0 && !room.seats.some(s => s.slot === room.hostSlot)) {
          room.hostSlot = room.seats[0].slot;
        }
      }
    }

    if (room.seats.length === 0 && this.ctx.getWebSockets().length === 0) {
      await this.ctx.storage.delete('room');
      console.log(JSON.stringify({ event: 'room_deleted_empty', code: room.code }));
      return;
    }

    if (changed) {
      room.version += 1;
      room.updatedAt = now;
      await this.saveRoom(room);
      this.broadcastRoom(room);
      console.log(JSON.stringify({ event: 'room_disconnect_cleanup', code: room.code, remaining: room.seats.length }));
    }

    await this.scheduleNextAlarm(room);
  }
}
