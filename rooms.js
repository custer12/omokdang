import { forbiddenMove, newGame, other, play } from "./docs/rules.js";

const LIFETIME = 24 * 60 * 60 * 1000;
const json = (body, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store" },
});
const error = (message, status) => json({ error: message }, status);
const expires = () => Date.now() + LIFETIME;
const player = (room, token) => token === room.black ? 1 : token === room.white ? 2 : 0;
const cleanName = (value) => typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 20) : "";

function scoreFor(game) {
  // The current result stays in the round. Carry it forward only when a rematch starts.
  const { blackWins = 0, whiteWins = 0, draws = 0 } = game.previousScore ?? {};
  return {
    blackWins: blackWins + Number(game.winner === 1),
    whiteWins: whiteWins + Number(game.winner === 2),
    draws: draws + Number(game.draw === true),
  };
}

function view(room, color) {
  const game = JSON.parse(room.game);
  return json({
    code: room.code, color, ready: Boolean(room.white), game,
    score: scoreFor(game), serverTime: Date.now(),
    version: room.version, rematch: room.rematch, drawOffer: room.draw_offer,
    chat: JSON.parse(room.chat), chatVersion: room.chat_version,
    blackName: room.black_name, whiteName: room.white_name, rule: room.rule,
  });
}

async function create(db, token, settings) {
  const name = cleanName(settings.name);
  if (!name) return error("이름을 입력해 주세요.", 400);
  // Reclaim expired numbers in bounded batches.
  await db.prepare("DELETE FROM rooms WHERE code IN (SELECT code FROM rooms WHERE expires < ? LIMIT 32)").bind(Date.now()).run();
  for (let attempt = 0; attempt < 12; attempt++) {
    const random = crypto.getRandomValues(new Uint32Array(1))[0];
    const code = String(100000 + random % 900000);
    const room = { code, black: token, white: null, game: JSON.stringify(newGame()), version: 0, rematch: 0,
      black_name: name, rule: settings.rule === "renju" ? "renju" : "free", chat: "[]", chat_version: 0, draw_offer: 0 };
    const result = await db.prepare("INSERT OR IGNORE INTO rooms (code, black, black_name, game, private, spectate, rule, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(code, token, name, room.game, Number(settings.private === true), Number(settings.spectate !== false), room.rule, expires()).run();
    if (result.meta.changes) return view(room, 1);
  }
  return error("방 번호를 발급하지 못했어요. 다시 시도해 주세요.", 503);
}

export async function rooms(request, db) {
  const path = new URL(request.url).pathname;
  const { method } = request;
  if (method !== "GET" && method !== "POST") return error("지원하지 않는 요청입니다.", 405);
  const token = request.headers.get("X-Omok-Player");
  if (!/^[0-9a-f-]{36}$/.test(token || "")) return error("플레이어를 확인할 수 없어요.", 401);
  if (path === "/api/rooms" && method === "GET") {
    const result = await db.prepare("SELECT code, black_name, white IS NOT NULL AS full, spectate, rule FROM rooms WHERE private = 0 AND expires >= ? AND (white IS NULL OR spectate = 1) ORDER BY full, expires DESC LIMIT 80").bind(Date.now()).all();
    return json(result.results);
  }
  let payload = {};
  if (method === "POST") {
    try {
      if (Number(request.headers.get("Content-Length")) > 2048) return error("요청이 너무 큽니다.", 413);
      const raw = await request.text();
      if (raw.length > 2048) return error("요청이 너무 큽니다.", 413);
      payload = JSON.parse(raw);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return error("잘못된 요청입니다.", 400);
    } catch {
      return error("요청을 읽을 수 없어요.", 400);
    }
  }
  if (path === "/api/rooms" && method === "POST") return create(db, token, payload);
  const match = /^\/api\/rooms\/(\d{6})(?:\/(join|move|resign|rematch|draw|chat|close))?$/.exec(path);
  if (!match || (method === "GET") !== !match[2]) return error("잘못된 요청입니다.", 404);
  const [, code, action] = match;
  const room = await db.prepare("SELECT * FROM rooms WHERE code = ? AND expires >= ?").bind(code, Date.now()).first();
  if (!room) return error("이 번호의 방을 찾을 수 없어요.", 404);
  const color = player(room, token);
  if (action === "join") {
    if (color) return view(room, color);
    if (payload.watch === true) return room.spectate ? view(room, 0) : error("이 방은 관전을 허용하지 않아요.", 403);
    const name = cleanName(payload.name) || "친구";
    const game = JSON.stringify({ ...newGame(), startedAt: Date.now() });
    const result = await db.prepare("UPDATE rooms SET white = ?, white_name = ?, game = ?, version = version + 1, expires = ? WHERE code = ? AND white IS NULL AND expires >= ?")
      .bind(token, name, game, expires(), code, Date.now()).run();
    if (!result.meta.changes) {
      const current = await db.prepare("SELECT * FROM rooms WHERE code = ? AND expires >= ?").bind(code, Date.now()).first();
      if (current && player(current, token)) return view(current, player(current, token));
      return error("이미 두 사람이 두고 있는 방이에요.", 409);
    }
    return view({ ...room, white: token, white_name: name, game, version: room.version + 1 }, 2);
  }
  if (!action && (color || room.spectate && new URL(request.url).searchParams.get("watch") === "1")) return view(room, color);
  if (!color) return error("방 번호를 입력해 먼저 참가해 주세요.", 403);
  if (action === "close") {
    const closed = await db.prepare("DELETE FROM rooms WHERE code = ? AND (black = ? OR white = ?)")
      .bind(code, token, token).run();
    return closed.meta.changes ? json({ closed: true }) : error("대국방이 닫혔어요.", 404);
  }
  if (!room.white) return error("친구가 입장하면 대국을 시작할 수 있어요.", 409);
  if (action === "chat") {
    const message = typeof payload.text === "string" ? payload.text.trim() : "";
    if (!message || message.length > 180) return error("메시지는 1~180자로 입력해 주세요.", 400);
    let current = room;
    for (let retry = 0; retry < 4 && current; retry++) {
      const chat = JSON.parse(current.chat);
      const now = Date.now();
      if (now - (chat.findLast((entry) => entry.color === color)?.time ?? 0) < 650) return error("잠시 후 다시 메시지를 보내 주세요.", 429);
      chat.push({ color, text: message, time: now });
      const encoded = JSON.stringify(chat.slice(-60));
      const changed = await db.prepare("UPDATE rooms SET chat = ?, chat_version = chat_version + 1 WHERE code = ? AND chat_version = ?")
        .bind(encoded, code, current.chat_version).run();
      if (changed.meta.changes) return view({ ...current, chat: encoded, chat_version: current.chat_version + 1 }, color);
      current = await db.prepare("SELECT * FROM rooms WHERE code = ? AND expires >= ?").bind(code, Date.now()).first();
    }
    return error("메시지를 보내지 못했어요. 다시 시도해 주세요.", 409);
  }
  if (payload?.version !== room.version) return error("대국이 업데이트됐어요. 다시 시도해 주세요.", 409);
  let game = JSON.parse(room.game);
  let rematch = room.rematch;
  let drawOffer = room.draw_offer;
  const ended = game.winner || game.draw;
  if (action === "move") {
    if (room.rule === "renju" && color === 1 && game.turn === 1) {
      const foul = forbiddenMove(game.moves, payload.x, payload.y);
      if (foul) return error("렌주에서 흑의 " + foul + "은 금수입니다.", 422);
    }
    const next = play(game, payload.x, payload.y, color, room.rule);
    if (!next) return error("지금은 그 자리에 둘 수 없어요.", 409);
    game = next;
    if (drawOffer === other(color)) drawOffer = 0;
  } else if (action === "resign") {
    if (ended) return error("이미 끝난 대국이에요.", 409);
    game = { ...game, turn: 0, winner: other(color), resigned: true };
  } else if (action === "draw") {
    if (ended) return error("이미 끝난 대국이에요.", 409);
    if (drawOffer === other(color)) game = { ...game, turn: 0, draw: true, agreed: true };
    else drawOffer = color;
  } else {
    if (!ended) return error("진행 중인 대국이에요.", 409);
    if (rematch === other(color)) {
      game = { ...newGame(), startedAt: Date.now(), previousScore: scoreFor(game) };
      rematch = 0;
    } else {
      rematch = color;
    }
  }
  if (game.winner || game.draw) {
    game.endedAt ??= Date.now();
    drawOffer = 0;
  }
  const saved = await db.prepare("UPDATE rooms SET game = ?, rematch = ?, draw_offer = ?, version = version + 1, expires = ? WHERE code = ? AND version = ? AND expires >= ?")
    .bind(JSON.stringify(game), rematch, drawOffer, expires(), code, room.version, Date.now()).run();
  if (!saved.meta.changes) return error("대국이 업데이트됐어요. 다시 시도해 주세요.", 409);
  return view({ ...room, game: JSON.stringify(game), rematch, draw_offer: drawOffer, version: room.version + 1 }, color);
}

