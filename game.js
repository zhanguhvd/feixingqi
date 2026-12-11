/**
 * 双人任务飞行棋的规则（纯函数，便于单独测试）。
 *
 * 棋盘共 48 格：0 号是起点，47 号是终点，中间 46 格随机放任务格和奖惩格。
 * 每次开新局都会重新打乱，所以每局的棋盘都不一样。
 * 任务格上不预先写任务，踩到时才从卡池里抽，这样每次都不一样。
 */
const BOARD_SIZE = 48;
const FINISH = BOARD_SIZE - 1;

// 奖惩格的种类和数量；剩下的格子都是任务格。
const SPECIALS = [
  ...Array(2).fill({ type: 'forward', value: 3 }),
  ...Array(2).fill({ type: 'forward', value: 2 }),
  ...Array(3).fill({ type: 'again' }),
  ...Array(2).fill({ type: 'back', value: 2 }),
  ...Array(2).fill({ type: 'back', value: 3 }),
  ...Array(2).fill({ type: 'pause' }),
  { type: 'swap' },
];

function shuffle(list, rng = Math.random) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function createBoard(rng = Math.random) {
  const middleCount = BOARD_SIZE - 2;
  const taskCount = middleCount - SPECIALS.length;
  // 先摆好任务格，再把奖惩格插进任务格之间的空隙（每个空隙最多一个），
  // 这样两个奖惩格永远不会相邻；开头几格不放后退格，避免一开局就来回折腾。
  let middle;
  for (let attempt = 0; attempt < 200; attempt++) {
    const gaps = new Set(shuffle(Array.from({ length: taskCount + 1 }, (_, i) => i), rng).slice(0, SPECIALS.length));
    const specials = shuffle(SPECIALS, rng);
    middle = [];
    let specialIndex = 0;
    for (let gap = 0; gap <= taskCount; gap++) {
      if (gaps.has(gap)) middle.push({ ...specials[specialIndex++] });
      if (gap < taskCount) middle.push({ type: 'task' });
    }
    if (!middle.slice(0, 4).some((square) => square.type === 'back')) break;
  }
  const board = [{ type: 'start' }, ...middle];
  board.push({ type: 'finish' });
  return board;
}

const other = (color) => (color === 'r' ? 'b' : 'r');

/**
 * 掷出 roll 之后的结果。不修改传入的 positions。
 * 奖惩格只触发一次：被"前进/后退/交换"带到的新格子不再触发效果。
 */
function resolveRoll(board, positions, color, roll) {
  const next = { ...positions };
  const path = [];
  const outcome = { positions: next, path, effect: null, again: false, pause: false, task: null, finished: false };

  let position = next[color];
  for (let step = 0; step < roll; step++) {
    position = Math.min(FINISH, position + 1);
    path.push(position);
    if (position === FINISH) break;
  }
  next[color] = position;
  if (position === FINISH) {
    outcome.finished = true;
    return outcome;
  }

  const square = board[position];
  outcome.effect = square.type;
  switch (square.type) {
    case 'forward':
      for (let step = 0; step < square.value && position < FINISH; step++) {
        position += 1;
        path.push(position);
      }
      next[color] = position;
      outcome.finished = position === FINISH;
      break;
    case 'back':
      for (let step = 0; step < square.value && position > 0; step++) {
        position -= 1;
        path.push(position);
      }
      next[color] = position;
      break;
    case 'again':
      outcome.again = true;
      break;
    case 'pause':
      outcome.pause = true;
      break;
    case 'swap': {
      const rival = other(color);
      [next[color], next[rival]] = [next[rival], next[color]];
      path.push(next[color]);
      break;
    }
    case 'task':
      outcome.task = { square: position };
      break;
    default:
      break;
  }
  return outcome;
}

module.exports = { BOARD_SIZE, FINISH, SPECIALS, createBoard, resolveRoll, shuffle, other };
