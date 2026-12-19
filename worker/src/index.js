import { GameRoomDO } from './GameRoomDO.js';
import { MatchmakerDO } from './MatchmakerDO.js';
import {
  buildCorsHeaders,
  generateRoomCode,
  jsonResponse,
  normalizeCode
} from './utils.js';

export { GameRoomDO, MatchmakerDO };

export default {
  async fetch(request, env) {
    const corsHeaders = buildCorsHeaders(request);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // Health check
      if (path === '/api/health' && request.method === 'GET') {
        return jsonResponse({ ok: true, service: 'darelmal-realtime', time: Date.now() }, 200, corsHeaders);
      }

      // Live online server presence & quick-match queue count
      if (path === '/api/online-stats' && (request.method === 'GET' || request.method === 'POST')) {
        const clientId = String(url.searchParams.get('clientId') || '').slice(0, 64);
        const stub = env.MATCHMAKER.getByName('global-matchmaker');
        const stats = await stub.heartbeatAndStats(clientId);
        return jsonResponse(stats, 200, corsHeaders);
      }

      // Create a private room and return its unique 6-character code
      if (path === '/api/room/create' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const clientId = String(body.clientId || '').slice(0, 64);
        if (!clientId) {
          return jsonResponse({ ok: false, error: 'معرّف اللاعب ناقص.' }, 400, corsHeaders);
        }

        let code = generateRoomCode(6);
        let stub = env.GAME_ROOMS.getByName(code);
        for (let attempt = 0; attempt < 5; attempt++) {
          const exists = await stub.roomExists();
          if (!exists) break;
          code = generateRoomCode(6);
          stub = env.GAME_ROOMS.getByName(code);
        }

        const result = await stub.createRoom({
          code,
          hostName: body.name,
          clientId,
          charId: body.charId,
          startingCash: body.startingCash,
          botCount: body.botCount
        });

        return jsonResponse({ ...result, code }, 200, corsHeaders);
      }

      // WebSocket endpoint for a specific game room: /ws/room/:code
      const roomMatch = path.match(/^\/ws\/room\/([A-Za-z0-9]{4,8})$/);
      if (roomMatch) {
        const code = normalizeCode(roomMatch[1]);
        const stub = env.GAME_ROOMS.getByName(code);
        return stub.fetch(request);
      }

      // WebSocket endpoint for public Quick Match queue: /ws/matchmaker
      if (path === '/ws/matchmaker') {
        const stub = env.MATCHMAKER.getByName('global-matchmaker');
        return stub.fetch(request);
      }

      return jsonResponse({ ok: false, error: 'Not Found' }, 404, corsHeaders);
    } catch (err) {
      console.error(JSON.stringify({ event: 'worker_error', path, message: err?.message || String(err) }));
      return jsonResponse({ ok: false, error: 'حدث خطأ في خادم اللعب المباشر.' }, 500, corsHeaders);
    }
  }
};
