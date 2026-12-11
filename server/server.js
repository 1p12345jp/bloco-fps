"use strict";

const http = require("node:http");
const { randomInt } = require("node:crypto");
const WebSocket = require("ws");

const PORT = Number(process.env.PORT || 3000);
const MAX_PLAYERS = 8;
const ROOM_MODES = new Set(["deathmatch", "1v1"]);

function roomCapacity(mode) {
  return mode === "1v1" ? 2 : MAX_PLAYERS;
}
const rooms = new Map();
const waiting = new Set();

const SUPABASE_URL = (process.env.SUPABASE_URL || "https://wiczgmicoxxnnnqmhbbx.supabase.co").replace(/\/$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "sb_publishable_2TOcTQFmX3jz775ndlLiMw_esmO2P-P";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ALLOWED_ORIGIN = "https://1p12345jp.github.io";

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true, service: "bloco-fps-multiplayer", rooms: rooms.size }));
  }
  if (req.method === "GET" && req.url === "/api/wallet") {
    try {
      if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
        res.writeHead(503, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "Carteira ainda não configurada no servidor." }));
      }
      const auth = req.headers.authorization || "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (!token) { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "Não autenticado." })); }
      let verify;
      try { verify = await fetch(SUPABASE_URL + "/auth/v1/user", {
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + token }
      }); } catch (error) { console.error("WALLET_AUTH_FETCH_FAILED", error); throw error; }
      if (!verify.ok) { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "Sessão inválida." })); }
      const user = await verify.json();
      let walletRes;
      try { walletRes = await fetch(SUPABASE_URL + "/rest/v1/wallets?user_id=eq." + encodeURIComponent(user.id) + "&select=balance", {
        headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: "Bearer " + SUPABASE_SERVICE_ROLE_KEY }
      }); } catch (error) { console.error("WALLET_DB_FETCH_FAILED", error); throw error; }
      if (!walletRes.ok) { const detail = await walletRes.text(); console.error("WALLET_QUERY_FAILED", walletRes.status, detail.slice(0, 500)); throw new Error("Falha ao consultar carteira: HTTP " + walletRes.status); }
      const rows = await walletRes.json();
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(JSON.stringify({ balance: Number(rows[0]?.balance || 0) }));
    } catch (error) {
      console.error("WALLET_API_ERROR", error && error.message ? error.message : "unknown");
      res.writeHead(500, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "Erro ao consultar saldo." }));
    }
  }
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
  res.end("BLOCO FPS multiplayer server is online.");
});

const wss = new WebSocket.Server({ server, maxPayload: 16 * 1024 });

function send(ws, type, data = {}) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, ...data }));
  }
}

function roomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function leaveRoom(ws) {
  waiting.delete(ws);
  const code = ws.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  ws.roomCode = null;
  if (!room) return;
  room.players.delete(ws);
  for (const player of room.players) {
    send(player, "player_left", { playerId: ws.playerId });
  }
  if (room.players.size === 0) rooms.delete(code);
  else if (room.hostId === ws.playerId) {
    room.hostId = room.players.values().next().value.playerId;
    for (const player of room.players) send(player, "host_changed", { hostId: room.hostId });
  }
}

function joinRoom(ws, code, isPrivate = true) {
  const room = rooms.get(code);
  if (!room) return send(ws, "error", { message: "Sala não encontrada." });
  if (room.players.size >= room.maxPlayers) return send(ws, "error", { message: room.mode === "1v1" ? "A sala 1v1 já está cheia." : "Sala cheia." });
  leaveRoom(ws);
  room.players.add(ws);
  ws.roomCode = code;
  waiting.delete(ws);
  send(ws, "joined_room", {
    code,
    private: room.private,
    mode: room.mode,
    maxPlayers: room.maxPlayers,
    hostId: room.hostId,
    players: [...room.players].map(p => ({ id: p.playerId, name: p.playerName }))
  });
  // Envia imediatamente os estados mais recentes dos jogadores que já estavam na sala.
  for (const player of room.players) {
    if (player !== ws && player.lastState) {
      send(ws, "game_event", { playerId: player.playerId, event: "state", data: player.lastState });
    }
  }
  for (const player of room.players) {
    if (player !== ws) send(player, "player_joined", { player: { id: ws.playerId, name: ws.playerName } });
  }
}

wss.on("connection", ws => {
  ws.playerId = randomInt(1, 0x7fffffff).toString(36);
  ws.playerName = "Jogador";
  ws.roomCode = null;
  send(ws, "connected", { playerId: ws.playerId });

  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); }
    catch { return send(ws, "error", { message: "Mensagem inválida." }); }

    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "set_name") {
      if (typeof msg.name === "string") ws.playerName = msg.name.trim().slice(0, 18) || "Jogador";
      return send(ws, "name_set", { name: ws.playerName });
    }

    if (msg.type === "create_room") {
      leaveRoom(ws);
      const mode = typeof msg.mode === "string" && ROOM_MODES.has(msg.mode) ? msg.mode : "deathmatch";
      const code = roomCode();
      const room = { private: true, mode, maxPlayers: roomCapacity(mode), hostId: ws.playerId, players: new Set([ws]) };
      rooms.set(code, room);
      ws.roomCode = code;
      return send(ws, "room_created", { code, private: true, mode, maxPlayers: room.maxPlayers, hostId: ws.playerId, players: [{ id: ws.playerId, name: ws.playerName }] });
    }

    if (msg.type === "join_room") {
      const code = typeof msg.code === "string" ? msg.code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) : "";
      return joinRoom(ws, code, true);
    }

    if (msg.type === "find_public") {
      leaveRoom(ws);
      let room = [...rooms.values()].find(r => !r.private && r.players.size < MAX_PLAYERS);
      if (!room) {
        const code = roomCode();
        room = { private: false, mode: "deathmatch", maxPlayers: MAX_PLAYERS, hostId: ws.playerId, players: new Set() };
        rooms.set(code, room);
      }
      const code = [...rooms.entries()].find(([, value]) => value === room)[0];
      return joinRoom(ws, code, false);
    }

    if (msg.type === "leave_room") {
      leaveRoom(ws);
      return send(ws, "left_room");
    }

    // Relaya atualizações de jogo apenas para os integrantes da mesma sala.
    // O cliente deve enviar estados pequenos e nunca confiar no cliente para pontuação.
    if (msg.type === "game_event") {
      const room = rooms.get(ws.roomCode);
      if (!room || !room.players.has(ws)) return;
      if (typeof msg.event !== "string" || msg.event.length > 32) return;
      if (msg.event === "state") {
        const d = msg.data;
        if (!d || ![d.x, d.y, d.z, d.yaw, d.pitch].every(Number.isFinite)) return;
        ws.lastState = { x: d.x, y: d.y, z: d.z, yaw: d.yaw, pitch: d.pitch, wi: Number.isInteger(d.wi) ? d.wi : 1, reloading: !!d.reloading, alive: d.alive !== false };
      }
      const payload = JSON.stringify({
        type: "game_event",
        playerId: ws.playerId,
        event: msg.event,
        data: msg.data && typeof msg.data === "object" ? msg.data : {}
      });
      for (const player of room.players) {
        if (player !== ws && player.readyState === WebSocket.OPEN) player.send(payload);
      }
    }
  });

  ws.on("close", () => leaveRoom(ws));
  ws.on("error", () => leaveRoom(ws));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

wss.on("connection", ws => {
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`BLOCO FPS multiplayer listening on port ${PORT}`);
});

function shutdown() {
  clearInterval(heartbeat);
  for (const ws of wss.clients) ws.close(1001, "Server shutting down");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
