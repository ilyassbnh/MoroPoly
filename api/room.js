import { Redis } from '@upstash/redis';
import { metric } from '@vercel/functions';

const ROOM_TTL_SECONDS = 60 * 60 * 24; // 24 hours
const MAX_PLAYERS = 8;
const HEARTBEAT_WRITE_INTERVAL_MS = 10000; // Update lastSeen in Redis at most every 10s
const DISCONNECT_TIMEOUT_MS = 35000; // Replace vanished player with Bot after 35s offline
const LOBBY_TIMEOUT_MS = 50000; // Remove vanished non-host from lobby after 50s offline

let _redis = null;
function getRedis() {
  if (_redis) return _redis;
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) {
    throw new Error('Redis environment variables are not configured.');
  }
  _redis = new Redis({ url, token });
  return _redis;
}

function roomKey(code) {
  return `moropoly:room:${code}`;
}

function normalizeCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

function sanitizeName(raw, fallback = 'لاعب') {
  const cleaned = String(raw || '').trim().slice(0, 20);
  return cleaned || fallback;
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function sanitizeRoomForClient(room, requesterClientId) {
  if (!room) return null;
  const mySeat = room.seats.find(s => s.clientId === requesterClientId);
  const replacedByBot = Boolean(
    Array.isArray(room.botReplacedClients) &&
    requesterClientId &&
    room.botReplacedClients.includes(requesterClientId)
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
    mySlot: mySeat ? mySeat.slot : -1,
    isHost: Boolean(mySeat && mySeat.slot === room.hostSlot),
    replacedByBot,
    seats: room.seats.map(s => ({
      slot: s.slot,
      name: s.name,
      isHost: s.slot === room.hostSlot,
      isMe: s.clientId === requesterClientId,
      lastSeen: s.lastSeen
    })),
    game: room.game || null
  };
}

function replaceSeatWithBot(room, slot, reasonText, now) {
  let changed = false;

  // Remove the departed human seat so host transfer & reconnection stay clean
  const seatIdx = room.seats.findIndex(s => s.slot === slot);
  let oldName = 'لاعب';
  let removedClientId = '';
  if (seatIdx >= 0) {
    oldName = room.seats[seatIdx].name || oldName;
    removedClientId = room.seats[seatIdx].clientId || '';
    room.seats.splice(seatIdx, 1);
    changed = true;
  }

  if (removedClientId) {
    if (!Array.isArray(room.botReplacedClients)) room.botReplacedClients = [];
    if (!room.botReplacedClients.includes(removedClientId)) {
      room.botReplacedClients.push(removedClientId);
    }
  }

  // Promote next connected human to Host if the Host departed
  if (slot === room.hostSlot && room.seats.length > 0) {
    room.hostSlot = room.seats[0].slot;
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

      // Clear any pending trade involving the player who quit so nobody gets stuck waiting
      if (room.game.pendingTrade &&
          (room.game.pendingTrade.fromId === slot || room.game.pendingTrade.toId === slot)) {
        room.game.pendingTrade = null;
      }

      // Update active auction bidder AI limit if an auction is running
      if (room.game.activeAuction && Array.isArray(room.game.activeAuction.bidders)) {
        const entry = room.game.activeAuction.bidders.find(b => b.playerId === slot);
        if (entry && !entry.folded) {
          entry.aiMax = Math.max(0, Math.floor(Math.max(0, p.cash - 120) * 0.5 / 10) * 10);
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
  if (seat.slot === room.hostSlot) return true; // Host can drive bots, auctions, rematch, recovery
  const g = room.game;
  if (!g || !Array.isArray(g.players)) return false;

  // Active auction bidder
  if (g.activeAuction && g.activeAuction.currentBidderId === seat.slot) return true;

  // Pending trade receiver or sender (accept / reject / counter / cancel)
  if (g.pendingTrade && (g.pendingTrade.toId === seat.slot || g.pendingTrade.fromId === seat.slot)) {
    return true;
  }

  // Current turn player
  const current = g.players[g.currentPlayerIndex];
  if (current && current.id === seat.slot) return true;

  // Any human player toggling their own autoPlay or handling debt rescue
  return false;
}

export default async function handler(req, res) {
  const startedAt = performance.now();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  try {
    const redis = getRedis();

    if (req.method === 'GET') {
      const code = normalizeCode(req.query?.code);
      const clientId = String(req.query?.clientId || '').slice(0, 64);
      const since = Number(req.query?.since || 0);

      if (!code) {
        return res.status(400).json({ ok: false, error: 'رمز الغرفة غير صالح.' });
      }

      const room = await redis.get(roomKey(code));
      if (!room) {
        metric('rooms.poll', 1, { outcome: 'not_found' });
        return res.status(404).json({ ok: false, error: 'الغرفة غير موجودة أو انتهت صلاحيتها.' });
      }

      const now = Date.now();
      let dirty = false;
      let versionBumped = false;

      // 1. Heartbeat for the polling player
      const mySeat = room.seats.find(s => s.clientId === clientId);
      if (mySeat && now - (mySeat.lastSeen || 0) > HEARTBEAT_WRITE_INTERVAL_MS) {
        mySeat.lastSeen = now;
        dirty = true;
      }

      // 2. Auto-replace disconnected players with AI Bots (after 35s without polling)
      if (room.status === 'playing' && room.game && !room.game.gameOver && room.seats.length > 0) {
        const staleSeats = room.seats.filter(s =>
          s.clientId !== clientId && (now - (s.lastSeen || room.updatedAt || now) > DISCONNECT_TIMEOUT_MS)
        );
        for (const stale of staleSeats) {
          if (replaceSeatWithBot(room, stale.slot, 'انقطع اتصاله', now)) {
            versionBumped = true;
            dirty = true;
          }
        }
      } else if (room.status === 'lobby' && room.seats.length > 1) {
        const staleGuests = room.seats.filter(s =>
          s.clientId !== clientId &&
          s.slot !== room.hostSlot &&
          (now - (s.lastSeen || s.joinedAt || now) > LOBBY_TIMEOUT_MS)
        );
        if (staleGuests.length > 0) {
          const staleSlots = new Set(staleGuests.map(s => s.slot));
          room.seats = room.seats.filter(s => !staleSlots.has(s.slot));
          versionBumped = true;
          dirty = true;
        }
      }

      if (versionBumped) {
        room.version += 1;
        room.updatedAt = now;
      }
      if (dirty) {
        await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
      }

      if (since > 0 && room.version === since) {
        return res.status(200).json({ ok: true, unchanged: true, version: room.version });
      }

      metric('rooms.poll', 1, { outcome: 'updated' });
      return res.status(200).json({
        ok: true,
        unchanged: false,
        version: room.version,
        room: sanitizeRoomForClient(room, clientId)
      });
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const action = String(body.action || '');
      const clientId = String(body.clientId || '').slice(0, 64);

      if (!clientId) {
        return res.status(400).json({ ok: false, error: 'معرّف اللاعب ناقص.' });
      }

      // 1. CREATE ROOM
      if (action === 'create') {
        let code = generateRoomCode();
        for (let attempt = 0; attempt < 5; attempt++) {
          const exists = await redis.exists(roomKey(code));
          if (!exists) break;
          code = generateRoomCode();
        }

        const hostName = sanitizeName(body.name, 'أمين');
        const startingCash = [1200, 1500, 2000, 2500].includes(Number(body.startingCash))
          ? Number(body.startingCash)
          : 1500;
        const botCount = Math.min(MAX_PLAYERS - 1, Math.max(0, Number(body.botCount) || 0));
        const now = Date.now();

        const room = {
          code,
          status: 'lobby',
          version: 1,
          createdAt: now,
          updatedAt: now,
          startingCash,
          botCount,
          hostSlot: 0,
          seats: [
            {
              slot: 0,
              name: hostName,
              clientId,
              joinedAt: now,
              lastSeen: now
            }
          ],
          game: null
        };

        await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
        metric('rooms.created', 1, { outcome: 'success' });
        metric('rooms.duration_ms', performance.now() - startedAt, { action: 'create' });

        return res.status(200).json({
          ok: true,
          version: room.version,
          room: sanitizeRoomForClient(room, clientId)
        });
      }

      const code = normalizeCode(body.code);
      if (!code) {
        return res.status(400).json({ ok: false, error: 'أدخل رمز الغرفة بشكل صحيح.' });
      }

      const room = await redis.get(roomKey(code));
      if (!room) {
        return res.status(404).json({ ok: false, error: 'الغرفة غير موجودة أو انتهت مدتها.' });
      }

      const now = Date.now();

      // 2. JOIN / RECONNECT ROOM
      if (action === 'join') {
        if (
          room.status === 'playing' &&
          Array.isArray(room.botReplacedClients) &&
          room.botReplacedClients.includes(clientId)
        ) {
          metric('rooms.joined', 1, { outcome: 'replaced_by_bot' });
          return res.status(200).json({
            ok: true,
            spectator: true,
            replacedByBot: true,
            version: room.version,
            room: sanitizeRoomForClient(room, clientId)
          });
        }
        const existing = room.seats.find(s => s.clientId === clientId);
        if (existing) {
          existing.lastSeen = now;
          if (room.status === 'lobby' && body.name) {
            existing.name = sanitizeName(body.name, existing.name);
            room.version += 1;
          }
          room.updatedAt = now;
          await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
          metric('rooms.joined', 1, { outcome: 'reconnected' });
          return res.status(200).json({
            ok: true,
            reconnected: true,
            version: room.version,
            room: sanitizeRoomForClient(room, clientId)
          });
        }

        if (room.status !== 'lobby') {
          // Allow joining as live spectator if game already started
          metric('rooms.joined', 1, { outcome: 'spectator' });
          return res.status(200).json({
            ok: true,
            spectator: true,
            version: room.version,
            room: sanitizeRoomForClient(room, clientId)
          });
        }

        if (room.seats.length >= MAX_PLAYERS) {
          return res.status(409).json({ ok: false, error: 'الغرفة ممتلئة (الحد الأقصى 8 لاعبين).' });
        }

        const usedSlots = new Set(room.seats.map(s => s.slot));
        let nextSlot = 0;
        while (usedSlots.has(nextSlot)) nextSlot += 1;

        const playerName = sanitizeName(body.name, `لاعب ${room.seats.length + 1}`);
        room.seats.push({
          slot: nextSlot,
          name: playerName,
          clientId,
          joinedAt: now,
          lastSeen: now
        });

        // Automatically trim bot count if humans + bots would exceed 8
        const maxBots = Math.max(0, MAX_PLAYERS - room.seats.length);
        if (room.botCount > maxBots) room.botCount = maxBots;

        room.version += 1;
        room.updatedAt = now;
        await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
        metric('rooms.joined', 1, { outcome: 'success' });
        metric('rooms.duration_ms', performance.now() - startedAt, { action: 'join' });

        return res.status(200).json({
          ok: true,
          version: room.version,
          room: sanitizeRoomForClient(room, clientId)
        });
      }

      // 3. UPDATE LOBBY CONFIG (Host only)
      if (action === 'config') {
        const seat = room.seats.find(s => s.clientId === clientId);
        if (!seat || seat.slot !== room.hostSlot) {
          return res.status(403).json({ ok: false, error: 'فقط منشئ الغرفة يمكنه تعديل الإعدادات.' });
        }
        if (room.status !== 'lobby') {
          return res.status(409).json({ ok: false, error: 'اللعبة بدات بالفعل.' });
        }

        if (body.startingCash !== undefined) {
          const cash = Number(body.startingCash);
          if ([1200, 1500, 2000, 2500].includes(cash)) room.startingCash = cash;
        }
        if (body.botCount !== undefined) {
          const maxBots = Math.max(0, MAX_PLAYERS - room.seats.length);
          room.botCount = Math.min(maxBots, Math.max(0, Number(body.botCount) || 0));
        }

        room.version += 1;
        room.updatedAt = now;
        await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
        return res.status(200).json({
          ok: true,
          version: room.version,
          room: sanitizeRoomForClient(room, clientId)
        });
      }

      // 4. KICK PLAYER IN LOBBY (Host only)
      if (action === 'kick') {
        const seat = room.seats.find(s => s.clientId === clientId);
        if (!seat || seat.slot !== room.hostSlot || room.status !== 'lobby') {
          return res.status(403).json({ ok: false, error: 'غير مسموح.' });
        }
        const targetSlot = Number(body.targetSlot);
        if (targetSlot === room.hostSlot) {
          return res.status(400).json({ ok: false, error: 'لا يمكن طرد منشئ الغرفة.' });
        }
        room.seats = room.seats.filter(s => s.slot !== targetSlot);
        room.version += 1;
        room.updatedAt = now;
        await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
        return res.status(200).json({
          ok: true,
          version: room.version,
          room: sanitizeRoomForClient(room, clientId)
        });
      }

      // 5. LEAVE ROOM (In-game leave immediately replaces player with AI Bot + transfers Host!)
      if (action === 'leave') {
        const idx = room.seats.findIndex(s => s.clientId === clientId);
        if (idx >= 0) {
          const leaving = room.seats[idx];
          if (room.status === 'lobby') {
            room.seats.splice(idx, 1);
            if (room.seats.length === 0) {
              await redis.del(roomKey(code));
              return res.status(200).json({ ok: true, deleted: true });
            }
            if (leaving.slot === room.hostSlot) {
              room.hostSlot = room.seats[0].slot;
            }
          } else {
            replaceSeatWithBot(room, leaving.slot, 'غادر اللعبة', now);
            if (room.seats.length === 0) {
              await redis.del(roomKey(code));
              return res.status(200).json({ ok: true, deleted: true });
            }
          }
          room.version += 1;
          room.updatedAt = now;
          await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
        }
        return res.status(200).json({ ok: true });
      }

      // 6. START GAME (Host only)
      if (action === 'start') {
        const seat = room.seats.find(s => s.clientId === clientId);
        if (!seat || seat.slot !== room.hostSlot) {
          return res.status(403).json({ ok: false, error: 'فقط منشئ الغرفة يمكنه بدء اللعب.' });
        }
        if (!body.game || !Array.isArray(body.game.players) || body.game.players.length < 2) {
          return res.status(400).json({ ok: false, error: 'خاص على الأقل لاعبين اثنين باش تبدا اللعبة.' });
        }

        // Re-index human seats cleanly to match game player IDs 0..humans-1 & refresh presence
        room.seats.sort((a, b) => a.slot - b.slot);
        room.seats.forEach((s, i) => {
          if (s.slot === room.hostSlot) room.hostSlot = i;
          s.slot = i;
          s.lastSeen = now;
        });

        room.status = 'playing';
        room.game = body.game;
        room.version += 1;
        room.updatedAt = now;
        await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
        metric('rooms.started', 1, { outcome: 'success', players: String(body.game.players.length) });
        metric('rooms.duration_ms', performance.now() - startedAt, { action: 'start' });

        return res.status(200).json({
          ok: true,
          version: room.version,
          room: sanitizeRoomForClient(room, clientId)
        });
      }

      // 7. REMATCH / BACK TO LOBBY (Host only)
      if (action === 'rematch') {
        const seat = room.seats.find(s => s.clientId === clientId);
        if (!seat || seat.slot !== room.hostSlot) {
          return res.status(403).json({ ok: false, error: 'فقط منشئ الغرفة يمكنه إعادة الجولة.' });
        }
        room.status = 'lobby';
        room.game = null;
        room.botReplacedClients = [];
        room.version += 1;
        room.updatedAt = now;
        await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
        return res.status(200).json({
          ok: true,
          version: room.version,
          room: sanitizeRoomForClient(room, clientId)
        });
      }

      // 8. SYNC GAME STATE
      if (action === 'sync') {
        if (room.status !== 'playing') {
          return res.status(409).json({ ok: false, error: 'الغرفة ليست في حالة لعب.' });
        }

        const allowSelfAutoPlay = Boolean(body.selfAutoPlayToggle);
        const seat = room.seats.find(s => s.clientId === clientId);
        if (!seat) {
          return res.status(403).json({ ok: false, error: 'لست لاعباً في هذه الغرفة.' });
        }

        if (!allowSelfAutoPlay && !canClientSyncGame(room, clientId)) {
          return res.status(409).json({
            ok: false,
            stale: true,
            version: room.version,
            room: sanitizeRoomForClient(room, clientId)
          });
        }

        // Guard against stale overwrites when client is behind server version
        const baseVersion = Number(body.baseVersion || 0);
        if (baseVersion > 0 && baseVersion < room.version) {
          return res.status(409).json({
            ok: false,
            stale: true,
            version: room.version,
            room: sanitizeRoomForClient(room, clientId)
          });
        }

        if (!body.game) {
          return res.status(400).json({ ok: false, error: 'بيانات الحالة ناقصة.' });
        }

        seat.lastSeen = now;
        room.game = body.game;
        room.version += 1;
        room.updatedAt = now;
        await redis.set(roomKey(code), room, { ex: ROOM_TTL_SECONDS });
        metric('rooms.sync', 1, { outcome: 'success' });
        metric('rooms.duration_ms', performance.now() - startedAt, { action: 'sync' });

        return res.status(200).json({
          ok: true,
          version: room.version,
          room: sanitizeRoomForClient(room, clientId)
        });
      }

      return res.status(400).json({ ok: false, error: 'إجراء غير معروف.' });
    }

    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  } catch (err) {
    console.error('MoroPoly room API error:', err);
    metric('rooms.error', 1, { outcome: 'error' });
    return res.status(500).json({ ok: false, error: 'حدث خطأ في خادم الغرف. حاول مجدداً.' });
  }
}
