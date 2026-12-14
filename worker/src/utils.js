export const ROOM_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DISCONNECT_GRACE_MS = 20_000; // 20s grace window for mobile reconnects / app switching
export const LOBBY_GRACE_MS = 25_000; // 25s grace window in lobby
export const MAX_PLAYERS = 8;
export const ALLOWED_STARTING_CASH = [1200, 1500, 2000, 2500];

export const MAX_CHAT_HISTORY = 50;

export const MOROCCAN_CHARACTERS = [
  { id: 'berrad',   name: 'البراد',     color: '#f59e0b', token: '🫖' },
  { id: 'zellige',  name: 'الفسيفساء',  color: '#0ea5e9', token: '💠' },
  { id: 'tajine',   name: 'الطاجين',    color: '#ea580c', token: '🍲' },
  { id: 'tarbouch', name: 'الطربوش',    color: '#e11d48', token: '🎩' },
  { id: 'belgha',   name: 'البلغة',     color: '#eab308', token: '🥿' },
  { id: 'jamal',    name: 'الجمل',      color: '#10b981', token: '🐪' },
  { id: 'khamsa',   name: 'الخميسة',    color: '#8b5cf6', token: '🪬' },
  { id: 'fanous',   name: 'الفانوس',    color: '#06b6d4', token: '🏮' }
];

export const PLAYER_PALETTE = MOROCCAN_CHARACTERS;

export function getCharacterById(charId, fallbackIdx = 0) {
  const found = MOROCCAN_CHARACTERS.find(c => c.id === charId);
  return found || MOROCCAN_CHARACTERS[Math.abs(fallbackIdx) % MOROCCAN_CHARACTERS.length];
}

export function sanitizeCharId(raw) {
  const id = String(raw || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20);
  return MOROCCAN_CHARACTERS.some(c => c.id === id) ? id : '';
}

export function sanitizeChatText(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}

export const DEFAULT_BOT_NAMES = [
  'ياسين',
  'كنزة',
  'عمر',
  'نادية',
  'طارق',
  'ليلى',
  'سلمى',
  'كريم'
];

export function normalizeCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function sanitizeName(raw, fallback = 'لاعب') {
  const cleaned = String(raw || '').trim().slice(0, 20);
  return cleaned || fallback;
}

export function generateRoomCode(length = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

export function buildCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    Vary: 'Origin'
  };
}

export function jsonResponse(data, status = 200, corsHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders
    }
  });
}

export function buildInitialOnlineGame(orderedSeats, botCount = 0, startingCash = 1500, isQuickMatch = false) {
  const players = [];
  const usedChars = new Set();

  orderedSeats.forEach((seat, i) => {
    let ch = getCharacterById(seat.charId, i);
    if (usedChars.has(ch.id)) {
      ch = MOROCCAN_CHARACTERS.find(c => !usedChars.has(c.id)) || ch;
    }
    usedChars.add(ch.id);
    players.push({
      id: i,
      name: seat.name,
      isBot: false,
      autoPlay: false,
      cash: startingCash,
      position: 0,
      inJail: false,
      jailTurns: 0,
      shields: 0,
      jailFreeCards: 0,
      bankrupt: false,
      charId: ch.id,
      color: ch.color,
      token: ch.token
    });
  });

  for (let b = 0; b < botCount; b++) {
    const idx = players.length;
    const ch = MOROCCAN_CHARACTERS.find(c => !usedChars.has(c.id)) || getCharacterById('', idx);
    usedChars.add(ch.id);
    const baseName = DEFAULT_BOT_NAMES[b % DEFAULT_BOT_NAMES.length] || `روبوت ${b + 1}`;
    players.push({
      id: idx,
      name: `${baseName} (روبوت)`,
      isBot: true,
      autoPlay: false,
      cash: startingCash,
      position: 0,
      inJail: false,
      jailTurns: 0,
      shields: 0,
      jailFreeCards: 0,
      bankrupt: false,
      charId: ch.id,
      color: ch.color,
      token: ch.token
    });
  }

  // Opening dice roll-off for Quick Match so turn order is strictly highest -> lowest roll!
  const rollDie = () => {
    const b = new Uint8Array(1);
    crypto.getRandomValues(b);
    return (b[0] % 6) + 1;
  };
  const rollHistory = players.map(() => []);
  const lastRoll = players.map(() => ({ d1: 1, d2: 1, total: 2 }));
  let contenders = players.map((_, idx) => idx);
  for (let roundGuard = 0; roundGuard < 8 && contenders.length > 1; roundGuard++) {
    let best = -1;
    for (const idx of contenders) {
      const d1 = rollDie();
      const d2 = rollDie();
      const total = d1 + d2;
      lastRoll[idx] = { d1, d2, total };
      rollHistory[idx].push(total);
      if (total > best) best = total;
    }
    const tied = contenders.filter(idx => lastRoll[idx].total === best);
    if (tied.length <= 1) break;
    contenders = tied;
  }

  const orderedIndices = players.map((_, idx) => idx).sort((a, b) => {
    const ha = rollHistory[a];
    const hb = rollHistory[b];
    const maxLen = Math.max(ha.length, hb.length);
    for (let r = 0; r < maxLen; r++) {
      const va = ha[r] ?? -1;
      const vb = hb[r] ?? -1;
      if (vb !== va) return vb - va;
    }
    return a - b;
  });

  const orderedPlayers = orderedIndices.map(i => players[i]);
  const openingRollOrder = orderedIndices.map((origIdx, rank) => ({
    rank: rank + 1,
    id: players[origIdx].id,
    name: players[origIdx].name,
    token: players[origIdx].token,
    d1: lastRoll[origIdx].d1,
    d2: lastRoll[origIdx].d2,
    total: lastRoll[origIdx].total
  }));

  const first = orderedPlayers[0];
  const winRoll = openingRollOrder[0] || { d1: 6, d2: 5, total: 11 };
  return {
    players: orderedPlayers,
    currentPlayerIndex: 0,
    openingRollOrder,
    round: 1,
    hasRolled: false,
    doublesCount: 0,
    extraRollPending: false,
    hasUsedTrainThisTurn: false,
    auctionedTileThisTurn: null,
    lastDiceTotal: winRoll.total,
    lastDie1: winRoll.d1,
    lastDie2: winRoll.d2,
    gameOver: false,
    selectedTileId: 0,
    tileOwnership: {},
    centerPrompt: `🎲 ${first.token} ${first.name} (${winRoll.total}) #1!`,
    pendingTrade: null,
    activeAuction: null,
    toastEvent: {
      id: `start_${Date.now()}`,
      text: `🏆 ${first.name} (${winRoll.d1}+${winRoll.d2}=${winRoll.total}) #1!`
    }
  };
}
