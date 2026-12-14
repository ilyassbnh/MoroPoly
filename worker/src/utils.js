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

  const first = players[0];
  return {
    players,
    currentPlayerIndex: 0,
    round: 1,
    hasRolled: false,
    doublesCount: 0,
    extraRollPending: false,
    hasUsedTrainThisTurn: false,
    auctionedTileThisTurn: null,
    lastDiceTotal: 7,
    lastDie1: 6,
    lastDie2: 5,
    gameOver: false,
    selectedTileId: 0,
    tileOwnership: {},
    centerPrompt: `${isQuickMatch ? '⚡ بدات مباراة سريعة' : '🌐 بدات اللعبة أونلاين'}! دور ${first.token} ${first.name} دابا.`,
    pendingTrade: null,
    activeAuction: null,
    toastEvent: {
      id: `start_${Date.now()}`,
      text: isQuickMatch
        ? `⚡ تم العثور على مباراة سريعة (${players.length} لاعبين)! بالتوفيق!`
        : `🚀 بدات جولة دار المال أونلاين (${players.length} لاعبين)!`
    }
  };
}
