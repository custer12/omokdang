import { SIZE, COLUMN, boardFrom, chooseMove, forbiddenPositions, newGame, play, position } from "./rules.js";
import { API_ORIGIN } from "./api-origin.js";

const $ = (id) => document.getElementById(id);
const board = $("intersections");
const cells = [];
const modes = [...document.querySelectorAll("[data-mode]")];
const games = { ai: newGame(), local: newGame() };
const modeNames = { ai: "컴퓨터 대국", online: "온라인 대전", local: "둘이서 대국" };
let mode = "online";
let room = null;
let roomTimeOrigin = 0;
let roomBusy = false;
let chatBusy = false;
let publicRooms = [];
let lobbyLoaded = false;
let lobbyLoading = false;
let connected = true;
let nextAiMove = null;
let lastHistory = null;
let lastChat = "";
let lastResult = "";
let lastLobby = "";
let foulSignature = null;
let fouls = new Map();
let touchTarget = -1;
let touchContext = "";
let audio = null;
let sound = read(sessionStorage, "omok-sound") === "true";
let playerToken = read(sessionStorage, "omok-player") || makeToken();
save(sessionStorage, "omok-player", playerToken);

function read(storage, key) {
  try { return storage.getItem(key); } catch { return null; }
}

function save(storage, key, value) {
  try { storage.setItem(key, value); } catch { /* The current tab keeps the in-memory state. */ }
}

function makeToken() {
  const bytes = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
  return [bytes.slice(0, 8), bytes.slice(8, 12), bytes.slice(12, 16), bytes.slice(16, 20), bytes.slice(20)].join("-");
}

const emptyGame = newGame();
const gameNow = () => mode === "online" ? room?.game || emptyGame : games[mode];
const stoneClass = (color) => color === 2 ? "white" : "black";
const colorName = (color) => color === 1 ? "흑" : "백";
const coordinate = (x, y) => COLUMN[x] + (SIZE - y);

for (const id of ["columns-top", "columns-bottom", "rows-left", "rows-right"]) {
  const axis = id.startsWith("columns") ? [...COLUMN] : Array.from({ length: SIZE }, (_, i) => SIZE - i);
  $(id).replaceChildren(...axis.map((value) => {
    const span = document.createElement("span");
    span.textContent = value;
    return span;
  }));
}

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "cell";
    cell.tabIndex = x === 7 && y === 7 ? 0 : -1;
    cell.style.setProperty("--x", x);
    cell.style.setProperty("--y", y);
    cell.classList.toggle("star", (x === 7 && y === 7) || ([3, 11].includes(x) && [3, 11].includes(y)));
    let pointerType = "";
    cell.addEventListener("pointerdown", (event) => { pointerType = event.pointerType; });
    cell.addEventListener("pointercancel", () => { pointerType = ""; });
    cell.addEventListener("click", (event) => {
      const touch = event.pointerType === "touch" || (event.detail > 0 && pointerType === "touch");
      pointerType = "";
      if (cell.getAttribute("aria-disabled") === "true") return;
      const index = position(x, y);
      if (touch && touchTarget !== index) {
        touchTarget = index;
        render();
        return;
      }
      touchTarget = -1;
      place(x, y);
    });
    cell.addEventListener("keydown", (event) => {
      const delta = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
      if (!delta) return;
      event.preventDefault();
      const nx = Math.max(0, Math.min(SIZE - 1, x + delta[0]));
      const ny = Math.max(0, Math.min(SIZE - 1, y + delta[1]));
      cell.tabIndex = -1;
      cells[position(nx, ny)].tabIndex = 0;
      cells[position(nx, ny)].focus();
    });
    cells.push(cell);
    board.append(cell);
  }
}

function status(game) {
  if (mode === "online") {
    if (!room) return ["온라인 대전 준비", "방을 만들거나 번호를 입력하세요.", 0];
    if (!connected) return ["다시 연결하는 중", "잠시 후 대국이 자동으로 갱신됩니다.", room.color];
    if (!room.ready) return ["상대 입장 대기 중", "6자리 방 번호를 상대에게 알려주세요.", 1];
  }
  if (game.draw) return ["무승부", game.agreed ? "두 사람이 무승부에 동의했어요." : "바둑판이 모두 찼어요.", 0];
  if (game.winner) {
    const mine = mode === "online" ? room.color : 1;
    const title = mode === "local" || mode === "online" && !room.color ? colorName(game.winner) + " 승리" :
      game.winner === mine ? "승리했어요" : "상대가 이겼어요";
    return [title, game.resigned ? "기권으로 대국이 끝났어요." : colorName(game.winner) + "이 다섯 돌을 이었어요.", game.winner];
  }
  if (mode === "local") return [colorName(game.turn) + " 차례", "돌을 놓을 곳을 선택하세요.", game.turn];
  if (mode === "online" && !room.color) return [colorName(game.turn) + " 차례", "대국을 관전하고 있어요.", game.turn];
  if (game.turn === (mode === "online" ? room.color : 1)) return ["당신의 차례", colorName(game.turn) + "돌을 놓을 곳을 선택하세요.", game.turn];
  if (mode === "ai") return ["컴퓨터의 차례", "다음 수를 생각하고 있어요.", 2];
  const opponent = room.color === 1 ? room.whiteName : room.blackName;
  return [opponent + "님의 차례", "상대가 돌을 놓을 때까지 기다려 주세요.", game.turn];
}

function canPlay(game) {
  if (!game.turn) return false;
  if (mode === "online") return room?.ready && connected && !roomBusy && room.color === game.turn;
  return mode === "local" || game.turn === 1;
}

function render() {
  const game = gameNow();
  const online = mode === "online";
  const ended = Boolean(game.winner || game.draw);
  const [title, detail, color] = status(game);
  const lobby = online && !room;
  const seated = Boolean(room?.color);
  const turn = game.turn && (!online || (room?.ready && connected)) ? game.turn : 0;
  document.body.dataset.mode = mode;
  document.body.classList.toggle("in-room", Boolean(room));
  const statusPanel = $("status-panel");
  const statusColumn = online ? $("board-column") : $("game-sidebar");
  if (statusPanel.parentElement !== statusColumn) {
    if (online) statusColumn.append(statusPanel);
    else statusColumn.prepend(statusPanel);
  }
  $("lobby").hidden = !lobby;
  $("game-layout").hidden = lobby;
  $("page-title").textContent = lobby ? "온라인 대전" : online ? room.blackName + "님의 방" : modeNames[mode];
  $("page-description").textContent = lobby ? "공개방에 참가하거나 6자리 방 번호를 입력하세요." :
    online ? room.ready ? seated ? "온라인 대전" : "대국 관전 중" : "상대가 입장하면 대국이 시작됩니다." : "같은 색 돌을 다섯 개 이어 보세요.";
  $("board-mode").textContent = modeNames[mode];
  $("rule-label").textContent = "15 × 15 · " + (online && room?.rule === "renju" ? "렌주" : "자유룰");
  $("status-title").textContent = title;
  $("status-detail").textContent = detail;
  $("turn-stone").hidden = !color;
  $("turn-stone").className = "stone " + stoneClass(color);
  $("black-name").textContent = mode === "ai" ? "나" : online ? room?.blackName || "방장" : "플레이어 1";
  $("white-name").textContent = mode === "ai" ? "컴퓨터" : online ? room?.whiteName || "입장 대기" : "플레이어 2";
  $("black-player").classList.toggle("active", turn === 1);
  $("white-player").classList.toggle("active", turn === 2);
  $("turn-count").textContent = game.moves.length + "수";
  $("local-controls").hidden = online;
  $("level-label").hidden = mode !== "ai";
  $("undo-button").disabled = !game.moves.length;
  $("room-controls").hidden = !online || !room;
  $("room-active").hidden = !room;
  $("chat-panel").hidden = !online || !room;
  $("create-room").disabled = roomBusy;
  $("join-form").querySelector("button").disabled = roomBusy;
  $("leave-room").disabled = roomBusy;
  $("resign-button").hidden = !room?.ready || !seated || ended;
  $("resign-button").disabled = roomBusy || !connected;
  $("draw-button").hidden = !room?.ready || !seated || ended;
  $("draw-button").disabled = roomBusy || !connected || room?.drawOffer === room?.color;
  $("draw-button").textContent = room?.drawOffer ? room.drawOffer === room.color ? "응답 대기" : "무승부 수락" : "무승부 제안";
  $("rematch-button").hidden = !room?.ready || !seated || !ended;
  $("rematch-button").disabled = roomBusy || !connected || room?.rematch === room?.color;
  if (room) {
    $("room-code").textContent = room.code;
    $("room-detail").textContent = room.ready ? seated ? "내 돌은 " + colorName(room.color) + "입니다." : "관전 중입니다." : "상대에게 이 번호를 알려주세요.";
    $("rematch-button").querySelector("span").textContent = !room.rematch ? "다시 두기" :
      room.rematch === room.color ? "상대 응답 대기" : "재대국 수락";
  }
  renderChat();
  renderRoomScore();
  renderResult(game, title);
  for (const button of modes) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));

  const playable = canPlay(game);
  const occupied = boardFrom(game.moves);
  const signature = game.moves.map(({ x, y }) => coordinate(x, y)).join(",");
  const context = [mode, online ? room?.code : "", game.startedAt, game.turn, game.winner, signature].join("/");
  if (context !== touchContext) {
    touchContext = context;
    touchTarget = -1;
  }
  const showFouls = mode === "online" && room?.ready && room.rule === "renju" && game.turn === 1;
  if (showFouls && signature !== foulSignature) {
    foulSignature = signature;
    fouls = forbiddenPositions(occupied);
  }
  const last = game.moves.at(-1);
  const winners = new Set(game.line.map(([x, y]) => position(x, y)));
  board.classList.toggle("playable", playable);
  board.dataset.turn = game.turn;
  for (const [index, cell] of cells.entries()) {
    const x = index % SIZE;
    const y = Math.floor(index / SIZE);
    const value = occupied[index];
    const foul = showFouls ? fouls.get(index) : null;
    cell.classList.toggle("occupied", Boolean(value));
    cell.classList.toggle("black", value === 1);
    cell.classList.toggle("white", value === 2);
    cell.classList.toggle("last", last?.x === x && last?.y === y);
    cell.classList.toggle("winning", winners.has(index));
    cell.classList.toggle("forbidden", Boolean(foul));
    cell.classList.toggle("touch-preview", playable && !value && !foul && touchTarget === index);
    cell.title = foul ? foul + " 금수" : "";
    cell.setAttribute("aria-label", coordinate(x, y) + (foul ? " " + foul + " 금수" : value ? " " + colorName(value) : " 빈자리"));
    cell.setAttribute("aria-disabled", String(Boolean(value || foul || !playable)));
  }
  if (signature !== lastHistory) {
    lastHistory = signature;
    $("move-count").textContent = game.moves.length + "수";
    $("empty-history").hidden = Boolean(game.moves.length);
    $("history-list").hidden = !game.moves.length;
    $("history-list").replaceChildren(...game.moves.map(({ x, y, color: value }, i) => {
      const item = document.createElement("li");
      const number = document.createElement("span");
      number.className = "move-index";
      number.textContent = i + 1 + ".";
      const stone = document.createElement("span");
      stone.className = "stone " + stoneClass(value);
      stone.setAttribute("aria-label", colorName(value));
      item.append(number, stone, coordinate(x, y));
      return item;
    }));
    $("history-list").scrollTop = $("history-list").scrollHeight;
  }
}

function renderChat() {
  if (mode !== "online" || !room) return;
  $("chat-room-code").textContent = "#" + room.code;
  $("chat-status").textContent = !room.ready ? "상대가 입장하면 메시지를 보낼 수 있어요." :
    room.color ? "이 방의 두 플레이어가 대화할 수 있어요." : "관전 중에는 메시지를 읽을 수 있어요.";
  $("chat-form").hidden = !room.color;
  for (const input of $("chat-form").elements) input.disabled = !room.ready || chatBusy || !connected;
  const signature = room.code + ":" + room.chatVersion;
  if (signature === lastChat) return;
  lastChat = signature;
  const list = $("chat-list");
  list.replaceChildren(...room.chat.map((entry) => {
    const item = document.createElement("li");
    item.classList.toggle("mine", entry.color === room.color);
    const name = document.createElement("small");
    name.textContent = entry.color === 1 ? room.blackName : room.whiteName;
    const message = document.createElement("span");
    message.textContent = entry.text;
    item.append(name, message);
    return item;
  }));
  list.parentElement.scrollTop = list.parentElement.scrollHeight;
}

function formatMatchTime(game, currentTime) {
  const end = game.endedAt ?? currentTime ?? game.startedAt;
  const seconds = game.startedAt ? Math.max(0, Math.floor((end - game.startedAt) / 1000)) : 0;
  const minutes = Math.floor(seconds / 60);
  const clock = [String(minutes % 60).padStart(2, "0"), String(seconds % 60).padStart(2, "0")].join(":");
  return minutes >= 60 ? Math.floor(minutes / 60) + ":" + clock : clock;
}

function renderMatchClock() {
  if (mode !== "online" || !room) return;
  const time = $("match-time");
  const elapsed = formatMatchTime(room.game, roomTimeOrigin + performance.now());
  if (time.textContent !== elapsed) time.textContent = elapsed;
}

function renderRoomScore() {
  const visible = mode === "online" && Boolean(room);
  $("match-clock").hidden = !visible;
  $("room-score").hidden = !visible;
  if (!visible) return;
  renderMatchClock();
  const { blackWins = 0, whiteWins = 0, draws = 0 } = room.score ?? {};
  $("score-black-name").textContent = room.blackName || "흑";
  $("score-white-name").textContent = room.whiteName || "입장 대기";
  $("score-black-wins").textContent = blackWins;
  $("score-black-draws").textContent = draws;
  $("score-black-losses").textContent = whiteWins;
  $("score-white-wins").textContent = whiteWins;
  $("score-white-draws").textContent = draws;
  $("score-white-losses").textContent = blackWins;
}

function renderResult(game, title) {
  const overlay = $("result-overlay");
  if (!game.winner && !game.draw) {
    overlay.hidden = true;
    return;
  }
  const online = mode === "online";
  const seated = !online || Boolean(room.color);
  const key = mode + ":" + (room?.code || "") + ":" + game.endedAt;
  const pending = online && seated && room.rematch === room.color;
  const mine = online ? room.color : 1;
  overlay.dataset.outcome = game.draw || !seated || mode === "local" ? "neutral" : game.winner === mine ? "win" : "loss";
  $("result-title").textContent = title;
  $("result-moves").textContent = game.moves.length + "수";
  $("result-time").textContent = formatMatchTime(game);
  $("result-again").hidden = !seated;
  $("result-again").disabled = online && (roomBusy || pending || !connected);
  $("result-again").textContent = !online || !room.rematch ? "다시 두기" : pending ? "다시 두기" : "재대국 수락";
  $("result-detail").hidden = !pending;
  $("result-detail").textContent = "상대의 응답을 기다리는 중입니다.";
  if (key !== lastResult || overlay.hidden) {
    const newResult = key !== lastResult;
    lastResult = key;
    overlay.hidden = false;
    setResultCollapsed(!newResult);
    if (newResult) requestAnimationFrame(() => {
      if (overlay.hidden || overlay.classList.contains("is-collapsed")) return;
      const card = $("result-dialog");
      const arrowBottom = $("result-toggle").getBoundingClientRect().bottom;
      if (card.getBoundingClientRect().top < 12 || arrowBottom > innerHeight - 12) {
        card.scrollIntoView({ block: "center", inline: "nearest" });
      }
    });
  }
}

function setResultCollapsed(collapsed) {
  const overlay = $("result-overlay");
  const arrow = $("result-toggle");
  const label = collapsed ? "결과 다시 보기" : "바둑판 보기";
  overlay.classList.toggle("is-collapsed", collapsed);
  arrow.setAttribute("aria-expanded", String(!collapsed));
  arrow.setAttribute("aria-label", label);
  arrow.title = label;
  $("result-dialog").inert = collapsed;
}

new ResizeObserver(([entry]) => {
  const height = entry.target.offsetHeight;
  if (height) $("result-overlay").style.setProperty("--result-card-height", height + "px");
}).observe($("result-dialog"));

function updateSound() {
  $("sound").setAttribute("aria-pressed", String(sound));
  $("sound").setAttribute("aria-label", sound ? "착수음 끄기" : "착수음 켜기");
  $("sound").querySelector("use").setAttribute("href", sound ? "#audio" : "#mute");
}

function clickSound() {
  if (!sound || !audio || audio.state !== "running") return;
  const start = audio.currentTime;
  const tone = audio.createOscillator();
  const volume = audio.createGain();
  tone.type = "triangle";
  tone.frequency.setValueAtTime(440, start);
  tone.frequency.exponentialRampToValueAtTime(120, start + .07);
  volume.gain.setValueAtTime(.13, start);
  volume.gain.exponentialRampToValueAtTime(.001, start + .085);
  tone.connect(volume).connect(audio.destination);
  tone.start(start);
  tone.stop(start + .09);
}

function queueAi() {
  clearTimeout(nextAiMove);
  const game = games.ai;
  if (game.turn !== 2) return;
  nextAiMove = setTimeout(() => {
    const move = chooseMove(game, $("level").value);
    if (move && games.ai === game) {
      games.ai = recordTime(play(game, ...move, 2));
      if (mode === "ai") clickSound();
      render();
    }
  }, 360);
}

function place(x, y) {
  const game = gameNow();
  if (!canPlay(game) || boardFrom(game.moves)[position(x, y)]) return;
  if (mode === "online") {
    if (room.rule === "renju" && game.turn === 1 && fouls.has(position(x, y))) return;
    roomAction("move", { x, y });
    return;
  }
  const result = play(game, x, y, game.turn);
  if (!result) return;
  games[mode] = recordTime(result);
  clickSound();
  render();
  if (mode === "ai") queueAi();
}

function recordTime(game) {
  game.startedAt ??= Date.now();
  if (game.winner || game.draw) game.endedAt = Date.now();
  return game;
}

function setRoomMessage(text, isError = true) {
  for (const id of ["room-message", "lobby-message"]) {
    $(id).textContent = text;
    $(id).hidden = !text;
    $(id).classList.toggle("error", isError);
  }
}

function exitRoomView(message = "", closed = false) {
  const code = room?.code;
  room = null;
  connected = true;
  save(sessionStorage, "omok-room", "");
  save(sessionStorage, "omok-watch", "");
  if (closed && code) {
    publicRooms = publicRooms.filter((entry) => entry.code !== code);
    renderLobby();
  }
  setRoomMessage(message, false);
  render();
  if (mode === "online") refreshLobby();
}

async function api(path, body) {
  const headers = { "X-Omok-Player": playerToken };
  if (body) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(API_ORIGIN + "/api/rooms" + path, {
      headers, method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(API_ORIGIN && !room?.ready ? 30_000 : 6500),
    });
  } catch {
    throw new Error("서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.");
  }
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) {
    const error = new Error(value?.error || "대국방에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.");
    error.status = response.status;
    throw error;
  }
  return value;
}

function acceptRoom(value) {
  if (room?.code === value.code) {
    const chat = room.chatVersion > value.chatVersion ? room : value;
    const game = room.version > value.version ? room : value;
    value = { ...game, chat: chat.chat, chatVersion: chat.chatVersion };
    if (mode === "online" && room.game.moves.length < value.game.moves.length) clickSound();
  }
  if (room?.code !== value.code || room?.game.startedAt !== value.game.startedAt) {
    roomTimeOrigin = (value.serverTime ?? Date.now()) - performance.now();
  }
  room = value;
  connected = true;
  save(sessionStorage, "omok-room", room.code);
  save(sessionStorage, "omok-watch", room.color ? "" : "1");
}

async function enterRoom(path, payload) {
  if (roomBusy) return;
  roomBusy = true;
  setRoomMessage("");
  render();
  try {
    acceptRoom(await api(path, payload));
    mode = "online";
  } catch (error) {
    setRoomMessage(error.message);
  } finally {
    roomBusy = false;
    render();
  }
}

async function refreshRoom() {
  if (!room) return;
  const current = room;
  try {
    const wasDisconnected = !connected;
    const value = await api("/" + current.code + (current.color ? "" : "?watch=1"));
    if (room?.code !== current.code || mode !== "online") return;
    acceptRoom(value);
    if (wasDisconnected) setRoomMessage("");
    if (wasDisconnected || room.version !== current.version || room.chatVersion !== current.chatVersion) render();
  } catch (error) {
    if (room?.code !== current.code) return;
    if (error.status === 404 || error.status === 403) {
      exitRoomView(error.status === 404 ? "대국방이 닫혔어요." : error.message, error.status === 404);
      return;
    } else if (connected) {
      connected = false;
      setRoomMessage(error.message);
    }
    render();
  }
}

async function roomAction(action, payload = {}) {
  if (!room || roomBusy || !connected) return;
  const current = room;
  roomBusy = true;
  setRoomMessage("");
  render();
  try {
    const value = await api("/" + current.code + "/" + action, { ...payload, version: current.version });
    if (room?.code === current.code) acceptRoom(value);
  } catch (error) {
    await refreshRoom();
    if (room?.code === current.code) setRoomMessage(error.message);
  } finally {
    roomBusy = false;
    render();
  }
}

async function confirmAction(title, detail, action) {
  const dialog = $("confirm-dialog");
  $("confirm-title").textContent = title;
  $("confirm-detail").textContent = detail;
  $("confirm-action").textContent = action;
  dialog.returnValue = "cancel";
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
  return dialog.returnValue === "yes";
}

function lobbyName() {
  const name = $("display-name").value.trim();
  if (name) save(sessionStorage, "omok-name", name);
  return name;
}

function askToJoin(code, title) {
  if (roomBusy) return;
  const dialog = $("join-dialog");
  const input = $("join-nickname");
  dialog.dataset.code = code;
  $("join-target").textContent = title;
  input.value = $("display-name").value.trim() || read(sessionStorage, "omok-name") || "";
  input.setCustomValidity("");
  dialog.showModal();
}

function renderLobby() {
  const query = $("room-search").value.trim().toLocaleLowerCase("ko");
  const matches = publicRooms.filter((entry) => entry.black_name.toLocaleLowerCase("ko").includes(query) || entry.code.includes(query));
  const signature = JSON.stringify([lobbyLoaded, matches, query]);
  if (signature === lastLobby) return;
  lastLobby = signature;
  $("empty-rooms").hidden = Boolean(matches.length);
  $("empty-rooms").textContent = !lobbyLoaded ? "대국방을 불러오는 중입니다." :
    query ? "검색 조건에 맞는 방이 없어요." : "열려 있는 공개방이 없어요. 먼저 방을 만들어 보세요.";
  $("room-list").replaceChildren(...matches.map((entry) => {
    const item = document.createElement("li");
    item.className = entry.full ? "listed-room" : "listed-room waiting";
    const info = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = entry.black_name + "님의 방";
    const meta = document.createElement("small");
    const rule = entry.rule === "renju" ? "렌주" : "오목";
    meta.textContent = "#" + entry.code + " · " + rule + (entry.spectate ? " · 관전 허용" : "");
    info.append(name, meta);
    const occupancy = document.createElement("span");
    occupancy.className = "occupancy";
    occupancy.textContent = entry.full ? "관전 가능" : "참가 대기";
    const join = document.createElement("button");
    join.type = "button";
    join.className = entry.full ? "secondary" : "primary";
    join.textContent = entry.full ? "관전" : "참가";
    join.setAttribute("aria-label", name.textContent + " " + join.textContent);
    join.addEventListener("click", () => {
      if (entry.full) enterRoom("/" + entry.code + "/join", { watch: true });
      else askToJoin(entry.code, name.textContent);
    });
    item.append(info, occupancy, join);
    return item;
  }));
}

async function refreshLobby() {
  if (lobbyLoading) return;
  lobbyLoading = true;
  $("refresh-lobby").disabled = true;
  try {
    publicRooms = await api("");
    lobbyLoaded = true;
    renderLobby();
  } catch (error) {
    if (mode === "online" && !room && !lobbyLoaded) {
      $("empty-rooms").textContent = error.message;
      $("empty-rooms").hidden = false;
    }
  } finally {
    lobbyLoading = false;
    $("refresh-lobby").disabled = false;
  }
}

for (const button of modes) button.addEventListener("click", () => {
  mode = button.dataset.mode;
  render();
  if (mode === "online" && !room) refreshLobby();
});

$("help-button").addEventListener("click", () => $("rules-dialog").showModal());
$("sound").addEventListener("click", async () => {
  sound = !sound;
  if (sound) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (Audio) {
      audio ||= new Audio();
      await audio.resume().catch(() => {});
      clickSound();
    }
  }
  save(sessionStorage, "omok-sound", String(sound));
  updateSound();
});
window.addEventListener("pointerdown", () => {
  if (!sound || audio) return;
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (Audio) {
    audio = new Audio();
    audio.resume().catch(() => {});
  }
});

$("restart-button").addEventListener("click", async () => {
  const current = mode;
  const game = games[current];
  if (game.moves.length && game.turn &&
      !await confirmAction("새 대국을 시작할까요?", "현재 대국의 수순이 초기화됩니다.", "시작")) return;
  if (current === "ai") clearTimeout(nextAiMove);
  games[current] = newGame();
  render();
});

$("undo-button").addEventListener("click", () => {
  const game = games[mode];
  if (mode === "ai") clearTimeout(nextAiMove);
  const count = mode === "ai" && game.moves.at(-1)?.color === 2 ? 2 : 1;
  const moves = game.moves.slice(0, -count);
  games[mode] = { ...newGame(), moves, turn: moves.length % 2 + 1, startedAt: moves.length ? game.startedAt : null };
  render();
});

$("display-name").value = read(sessionStorage, "omok-name") || "";
$("room-search").addEventListener("input", renderLobby);
$("refresh-lobby").addEventListener("click", refreshLobby);
$("create-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = lobbyName();
  if (!name) {
    setRoomMessage("닉네임을 입력해 주세요.");
    $("display-name").focus();
    return;
  }
  enterRoom("", { name, private: $("private-room").checked, spectate: $("allow-spectate").checked, rule: $("room-rule").value });
});
$("room-input").addEventListener("input", (event) => {
  event.target.value = event.target.value.replace(/\D/g, "").slice(0, 6);
});
$("join-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const code = $("room-input").value;
  if (/^\d{6}$/.test(code)) askToJoin(code, "방 번호 " + code);
});
$("join-nickname").addEventListener("input", (event) => event.target.setCustomValidity(""));
$("nickname-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const dialog = $("join-dialog");
  const input = $("join-nickname");
  const name = input.value.trim();
  if (!name) {
    input.setCustomValidity("닉네임을 입력해 주세요.");
    input.reportValidity();
    return;
  }
  $("display-name").value = name;
  save(sessionStorage, "omok-name", name);
  dialog.close();
  enterRoom("/" + dialog.dataset.code + "/join", { name });
});
$("copy-room").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(room.code);
    setRoomMessage("방 번호를 복사했어요.", false);
  } catch {
    const selection = getSelection();
    const range = document.createRange();
    range.selectNodeContents($("room-code"));
    selection.removeAllRanges();
    selection.addRange(range);
    setRoomMessage("선택된 방 번호를 복사해 주세요.", false);
  }
});
$("resign-button").addEventListener("click", async () => {
  if (await confirmAction("기권할까요?", "상대의 승리로 대국이 끝납니다.", "기권")) roomAction("resign");
});
$("rematch-button").addEventListener("click", () => roomAction("rematch"));
$("draw-button").addEventListener("click", () => roomAction("draw"));
$("chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const current = room;
  const text = $("chat-input").value.trim();
  if (!current?.color || !text || chatBusy) return;
  chatBusy = true;
  $("chat-error").hidden = true;
  renderChat();
  try {
    const value = await api("/" + current.code + "/chat", { text });
    if (room?.code !== current.code) return;
    $("chat-input").value = "";
    acceptRoom(value);
  } catch (error) {
    if (room?.code !== current.code) return;
    $("chat-error").textContent = error.message;
    $("chat-error").hidden = false;
  } finally {
    chatBusy = false;
    render();
    if (room?.code === current.code && mode === "online") $("chat-input").focus();
  }
});

async function leaveRoom() {
  if (!room || roomBusy) return;
  const current = room;
  if (!current.color) {
    exitRoomView();
    return;
  }
  roomBusy = true;
  render();
  try {
    await api("/" + current.code + "/close", {});
    exitRoomView("", true);
  } catch (error) {
    if (error.status === 404) {
      exitRoomView("", true);
    } else {
      setRoomMessage(error.message);
    }
  } finally {
    roomBusy = false;
    render();
  }
}

$("leave-room").addEventListener("click", leaveRoom);
$("result-toggle").addEventListener("click", () => {
  setResultCollapsed(!$("result-overlay").classList.contains("is-collapsed"));
});
$("result-close").addEventListener("click", () => {
  setResultCollapsed(true);
  $("result-toggle").focus({ preventScroll: true });
});
$("result-overlay").addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  setResultCollapsed(true);
  $("result-toggle").focus({ preventScroll: true });
});
$("result-again").addEventListener("click", () => {
  if (mode === "online") {
    roomAction("rematch");
    return;
  }
  if (mode === "ai") clearTimeout(nextAiMove);
  games[mode] = newGame();
  render();
});
$("result-lobby").addEventListener("click", () => {
  if (mode === "online") leaveRoom();
  else {
    mode = "online";
    render();
    if (!room) refreshLobby();
  }
});

async function pollRoom() {
  if (mode === "online" && !roomBusy) {
    if (room) await refreshRoom();
    else if (!document.hidden) await refreshLobby();
  }
  setTimeout(pollRoom, document.hidden ? 4500 : room ? 1100 : 4000);
}

async function restoreRoom() {
  const code = read(sessionStorage, "omok-room");
  if (!code) return;
  mode = "online";
  roomBusy = true;
  render();
  try {
    acceptRoom(await api("/" + code + (read(sessionStorage, "omok-watch") ? "?watch=1" : "")));
  } catch (error) {
    if (error.status === 404 || error.status === 403) save(sessionStorage, "omok-room", "");
    setRoomMessage(error.message);
  } finally {
    roomBusy = false;
    render();
  }
}

updateSound();
render();
restoreRoom();
pollRoom();
setInterval(renderMatchClock, 250);
