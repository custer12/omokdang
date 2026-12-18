export const SIZE = 15;
export const AXES = [[1, 0], [0, 1], [1, 1], [1, -1]];
export const COLUMN = "ABCDEFGHJKLMNOP";
export const inside = (x, y) => x >= 0 && y >= 0 && x < SIZE && y < SIZE;
export const other = (color) => 3 - color;
export const position = (x, y) => y * SIZE + x;

export function newGame() {
  return { moves: [], turn: 1, winner: 0, line: [], draw: false, resigned: false };
}

export function boardFrom(moves) {
  const board = new Uint8Array(SIZE * SIZE);
  for (const { x, y, color } of moves) board[position(x, y)] = color;
  return board;
}

function lengthAt(board, x, y, dx, dy) {
  return 1 + run(board, x, y, dx, dy, 1).length + run(board, x, y, -dx, -dy, 1).length;
}

function blackMoveType(board, x, y) {
  const lengths = AXES.map(([dx, dy]) => lengthAt(board, x, y, dx, dy));
  if (lengths.includes(5)) return "win";
  if (lengths.some((length) => length > 5)) return "6목";
  const fours = new Set();
  for (const [dx, dy] of AXES) {
    for (let start = -4; start <= 0; start++) {
      const segment = windowOnLine(board, x, y, dx, dy, start, 5);
      if (!segment || segment.filter(({ stone }) => stone === 1).length !== 4) continue;
      const gap = segment.find(({ stone }) => stone === 0);
      if (!gap || lengthAt(board, gap.x, gap.y, dx, dy) !== 5) continue;
      fours.add(segment.filter(({ stone }) => stone === 1).map(({ index }) => index).join(","));
      if (fours.size > 1) return "4·4";
    }
  }
  const threes = new Set();
  for (const [dx, dy] of AXES) {
    for (let start = -3; start <= 0; start++) {
      const segment = windowOnLine(board, x, y, dx, dy, start - 1, 6);
      if (!segment || segment[0].stone || segment[5].stone) continue;
      const core = segment.slice(1, 5);
      if (core.filter(({ stone }) => stone === 1).length !== 3) continue;
      const gap = core.find(({ stone }) => stone === 0);
      if (!gap) continue;
      const key = core.filter(({ stone }) => stone === 1).map(({ index }) => index).join(",");
      if (threes.has(key)) continue;
      board[gap.index] = 1;
      const straight = [segment[0], segment[5]].every((end) => lengthAt(board, end.x, end.y, dx, dy) === 5);
      const legal = straight && blackMoveType(board, gap.x, gap.y) === "legal";
      board[gap.index] = 0;
      if (legal) threes.add(key);
      if (threes.size > 1) return "3·3";
    }
  }
  return "legal";
}

function windowOnLine(board, x, y, dx, dy, start, length) {
  const segment = [];
  for (let step = start; step < start + length; step++) {
    const nx = x + dx * step;
    const ny = y + dy * step;
    if (!inside(nx, ny)) return null;
    const index = position(nx, ny);
    segment.push({ x: nx, y: ny, index, stone: board[index] });
  }
  return segment;
}

export function forbiddenMove(moves, x, y) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !inside(x, y)) return null;
  const board = boardFrom(moves);
  const index = position(x, y);
  if (board[index]) return null;
  return forbiddenAt(board, x, y, index);
}

function forbiddenAt(board, x, y, index) {
  board[index] = 1;
  const type = blackMoveType(board, x, y);
  board[index] = 0;
  return type === "win" || type === "legal" ? null : type;
}

export function forbiddenPositions(board) {
  const result = new Map();
  for (let index = 0; index < board.length; index++) {
    if (board[index]) continue;
    const reason = forbiddenAt(board, index % SIZE, Math.floor(index / SIZE), index);
    if (reason) result.set(index, reason);
  }
  return result;
}

function run(board, x, y, dx, dy, color) {
  const points = [];
  for (let nx = x + dx, ny = y + dy; inside(nx, ny) && board[position(nx, ny)] === color; nx += dx, ny += dy) {
    points.push([nx, ny]);
  }
  return points;
}

export function play(game, x, y, color, rule = "free") {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !inside(x, y)) return null;
  if (game.winner || game.draw || game.turn !== color) return null;
  const board = boardFrom(game.moves);
  if (board[position(x, y)]) return null;
  const exactFive = rule === "renju" && color === 1;
  if (exactFive && forbiddenMove(game.moves, x, y)) return null;
  const moves = [...game.moves, { x, y, color }];
  for (const [dx, dy] of AXES) {
    const line = [...run(board, x, y, -dx, -dy, color).reverse(), [x, y], ...run(board, x, y, dx, dy, color)];
    if (exactFive ? line.length === 5 : line.length >= 5) return { ...game, moves, turn: 0, winner: color, line };
  }
  if (moves.length === board.length) return { ...game, moves, turn: 0, draw: true };
  return { ...game, moves, turn: other(color) };
}

function valueAt(board, x, y, color) {
  let score = 0;
  let threats = 0;
  for (const [dx, dy] of AXES) {
    const left = run(board, x, y, -dx, -dy, color).length;
    const right = run(board, x, y, dx, dy, color).length;
    const length = 1 + left + right;
    if (length >= 5) return 100_000;
    let openings = 0;
    let bridges = 0;
    for (const [sign, distance] of [[-1, left + 1], [1, right + 1]]) {
      const nx = x + sign * distance * dx;
      const ny = y + sign * distance * dy;
      if (inside(nx, ny) && board[position(nx, ny)] === 0) {
        openings++;
        const extension = run(board, nx, ny, sign * dx, sign * dy, color).length;
        if (extension) bridges += length + extension >= 5 ? 300 : 13 * extension;
      }
    }
    const weights = [[0, 0, 0], [0, 1, 2], [0, 6, 32], [0, 40, 460], [0, 650, 12_000]];
    score += weights[length][openings] + bridges;
    if (length >= 3 && openings === 2) threats++;
  }
  return score + (threats >= 2 ? 1500 : 0);
}

export function chooseMove(game, level) {
  if (!game.moves.length) return [7, 7];
  const board = boardFrom(game.moves);
  const candidates = new Set();
  for (const { x, y } of game.moves) {
    for (let ny = y - 2; ny <= y + 2; ny++) {
      for (let nx = x - 2; nx <= x + 2; nx++) {
        if (inside(nx, ny) && !board[position(nx, ny)]) candidates.add(position(nx, ny));
      }
    }
  }
  let best = null;
  let highest = -Infinity;
  for (const index of candidates) {
    const x = index % SIZE;
    const y = Math.floor(index / SIZE);
    const attack = valueAt(board, x, y, game.turn);
    const defense = valueAt(board, x, y, other(game.turn));
    if (attack >= 100_000) return [x, y];
    const score = defense >= 100_000 ? 100_000 :
      attack + defense * (level === "hard" ? 1.08 : 0.68) +
      (level === "easy" ? Math.random() * 140 : Math.random() * 4) -
      0.2 * (Math.abs(x - 7) + Math.abs(y - 7));
    if (score > highest) {
      highest = score;
      best = [x, y];
    }
  }
  return best;
}
