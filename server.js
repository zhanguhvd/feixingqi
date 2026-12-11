const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const B = require('./public/board.js');

const PORT = Number(process.env.PORT) || 3000;
const ITEM_TYPES = new Set(['egg', 'tomato', 'flower', 'heart', 'slipper', 'bomb']);
// 入座顺序：两人时红黄对角，三四人再补绿、蓝。
const SEAT_ORDER = ['r', 'y', 'g', 'b'];
const MAX_PLAYERS = 4;
const NO_MOVE_DELAY = Number(process.env.NO_MOVE_DELAY) || 1300;
const app = express();
const server = http.createServer(app);
const io = new Server(server);
const rooms = new Map();

app.use(express.static(path.join(__dirname, 'public')));

function makeRoomCode() {
  let code;
  do {
    code = String(Math.floor(1000 + Math.random() * 9000));
  } while (rooms.has(code));
  return code;
}

const getPlayer = (room, socketId) => room.players.find((player) => player.socketId === socketId);
const activeColors = (room) => B.COLORS.filter((color) => room.players.some((player) => player.color === color && !player.out));
const rollDie = () => 1 + Math.floor(Math.random() * 6);

function emptyPlanes(room) {
  const planes = {};
  for (const player of room.players) planes[player.color] = Array(B.PLANES).fill(-1);
  return planes;
}

function log(room, text) {
  room.log.push(text);
  if (room.log.length > 40) room.log.shift();
}

function startGame(room) {
  for (const player of room.players) player.out = false;
  room.started = true;
  room.planes = emptyPlanes(room);
  room.turn = activeColors(room)[0];
  room.phase = 'roll';
  room.dice = null;
  room.sixStreak = 0;
  room.lastMove = null;
  room.result = null;
  room.rematchVotes.clear();
  room.log = [];
  room.gameNumber += 1;
  log(room, `第 ${room.gameNumber} 局开始，${B.COLOR_NAMES[room.turn]}先掷骰子。掷出 6 才能起飞。`);
}

function advanceTurn(room) {
  const colors = activeColors(room);
  if (!colors.length) return;
  const index = colors.indexOf(room.turn);
  room.turn = colors[(index + 1) % colors.length];
  room.phase = 'roll';
  room.sixStreak = 0;
}

function checkLastStanding(room) {
  if (!room.started || room.result) return;
  const colors = activeColors(room);
  if (colors.length === 1) {
    room.result = { winner: colors[0], reason: 'last' };
    room.phase = 'over';
    log(room, `其他玩家都已离开，${B.COLOR_NAMES[colors[0]]}获胜。`);
  }
}

function publicState(room, player) {
  const myTurn = room.started && !room.result && room.turn === player.color;
  return {
    code: room.code,
    myColor: player.color,
    isHost: room.hostId === player.socketId,
    players: room.players.map((participant) => ({
      color: participant.color,
      isYou: participant.socketId === player.socketId,
      isHost: participant.socketId === room.hostId,
      out: Boolean(participant.out),
      arrived: room.planes?.[participant.color]?.filter((progress) => progress >= B.GOAL).length || 0,
    })),
    started: room.started,
    turn: room.turn,
    phase: room.phase,
    dice: room.dice,
    planes: room.planes,
    movable: myTurn && room.phase === 'move' ? B.movablePlanes(room.planes, player.color, room.dice.value) : [],
    lastMove: room.lastMove,
    result: room.result,
    log: room.log.slice(-12),
    gameNumber: room.gameNumber,
    rematchRequested: room.rematchVotes.has(player.socketId),
    rematchVotes: room.rematchVotes.size,
  };
}

function broadcastRoom(room) {
  for (const player of room.players) io.to(player.socketId).emit('roomState', publicState(room, player));
}

const sendError = (socket, message) => socket.emit('gameError', message);

function currentContext(socket) {
  const room = rooms.get(socket.data.roomCode);
  const player = room && getPlayer(room, socket.id);
  if (!room || !player) {
    sendError(socket, '请先创建或加入房间。');
    return null;
  }
  return { room, player };
}

function requireMyTurn(socket, phase) {
  const ctx = currentContext(socket);
  if (!ctx) return null;
  const { room, player } = ctx;
  if (!room.started) return sendError(socket, '游戏还没有开始。'), null;
  if (room.result) return sendError(socket, '本局已经结束。'), null;
  if (player.out) return sendError(socket, '你已经退出本局。'), null;
  if (room.turn !== player.color) return sendError(socket, '还没有轮到你。'), null;
  if (room.phase !== phase) {
    return sendError(socket, phase === 'roll' ? '请先移动飞机。' : '请先掷骰子。'), null;
  }
  return ctx;
}

io.on('connection', (socket) => {
  socket.on('createRoom', () => {
    leaveCurrentRoom(socket);
    const code = makeRoomCode();
    const room = {
      code,
      hostId: socket.id,
      players: [{ socketId: socket.id, color: SEAT_ORDER[0], out: false }],
      started: false,
      turn: null,
      phase: 'lobby',
      dice: null,
      diceSeq: 0,
      moveSeq: 0,
      sixStreak: 0,
      planes: null,
      lastMove: null,
      result: null,
      log: [],
      gameNumber: 0,
      rematchVotes: new Set(),
    };
    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join(code);
    broadcastRoom(room);
  });

  socket.on('joinRoom', ({ code } = {}) => {
    const normalizedCode = String(code || '').trim();
    const room = rooms.get(normalizedCode);
    if (!/^\d{4}$/.test(normalizedCode) || !room) return sendError(socket, '房间码无效，请检查后重试。');
    if (room.players.some((player) => player.socketId === socket.id)) return broadcastRoom(room);
    if (room.started && !room.result) return sendError(socket, '这个房间正在对局，请等本局结束或创建新房间。');
    if (room.players.length >= MAX_PLAYERS) return sendError(socket, '这个房间已经满员了（最多 4 人）。');
    leaveCurrentRoom(socket);
    const color = SEAT_ORDER.find((seat) => !room.players.some((player) => player.color === seat));
    room.players.push({ socketId: socket.id, color, out: false });
    socket.data.roomCode = room.code;
    socket.join(room.code);
    broadcastRoom(room);
  });

  socket.on('startGame', () => {
    const ctx = currentContext(socket);
    if (!ctx) return;
    const { room } = ctx;
    if (room.hostId !== socket.id) return sendError(socket, '只有房主可以开始游戏。');
    if (room.started) return sendError(socket, '游戏已经开始了。');
    if (room.players.length < 2) return sendError(socket, '至少需要 2 名玩家才能开始。');
    startGame(room);
    broadcastRoom(room);
  });

  socket.on('rollDice', () => {
    const ctx = requireMyTurn(socket, 'roll');
    if (!ctx) return;
    const { room, player } = ctx;
    const value = rollDie();
    room.diceSeq += 1;
    room.dice = { value, color: player.color, seq: room.diceSeq };
    const name = B.COLOR_NAMES[player.color];
    room.sixStreak = value === 6 ? room.sixStreak + 1 : 0;

    if (room.sixStreak >= 3) {
      log(room, `${name}连续掷出三个 6，本轮作废。`);
      room.phase = 'wait';
      scheduleAdvance(room);
    } else if (B.movablePlanes(room.planes, player.color, value).length === 0) {
      log(room, `${name}掷出 ${value}，没有可以走的飞机。`);
      room.phase = 'wait';
      scheduleAdvance(room);
    } else {
      log(room, `${name}掷出 ${value}。`);
      room.phase = 'move';
    }
    broadcastRoom(room);
  });

  socket.on('movePlane', ({ plane } = {}) => {
    const ctx = requireMyTurn(socket, 'move');
    if (!ctx) return;
    const { room, player } = ctx;
    const roll = room.dice.value;
    if (!Number.isInteger(plane) || !B.movablePlanes(room.planes, player.color, roll).includes(plane)) {
      return sendError(socket, '这架飞机现在不能走。');
    }
    const from = room.planes[player.color][plane];
    const outcome = B.computeMove(room.planes, player.color, plane, roll);
    room.planes = outcome.planes;
    room.moveSeq += 1;
    room.lastMove = {
      seq: room.moveSeq, color: player.color, plane, from, path: outcome.path, captured: outcome.captured,
      jumped: outcome.jumped, flew: outcome.flew,
    };

    const name = B.COLOR_NAMES[player.color];
    const to = room.planes[player.color][plane];
    if (from < 0) log(room, `${name}的一架飞机起飞了。`);
    else if (to >= B.GOAL) log(room, `${name}的一架飞机到达终点！`);
    if (outcome.flew) log(room, `${name}沿虚线飞越！`);
    else if (outcome.jumped) log(room, `${name}落在同色格，向前跳了 4 格。`);
    for (const hit of outcome.captured) log(room, `${name}撞回了${B.COLOR_NAMES[hit.color]}的一架飞机！`);

    if (room.planes[player.color].every((progress) => progress >= B.GOAL)) {
      room.result = { winner: player.color, reason: 'finish' };
      room.phase = 'over';
      log(room, `${name}的四架飞机全部到达终点，获胜！`);
    } else if (roll === 6) {
      room.phase = 'roll';
      log(room, `${name}掷出 6，再掷一次。`);
    } else {
      advanceTurn(room);
    }
    broadcastRoom(room);
  });

  socket.on('resign', () => {
    const ctx = currentContext(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    if (!room.started || room.result) return sendError(socket, '现在没有进行中的对局。');
    if (player.out) return sendError(socket, '你已经退出本局。');
    knockOut(room, player, `${B.COLOR_NAMES[player.color]}认输，退出本局。`);
    broadcastRoom(room);
  });

  socket.on('throwItem', ({ item, target } = {}) => {
    const ctx = currentContext(socket);
    if (!ctx) return socket.emit('itemError', '请先加入房间。');
    const { room, player } = ctx;
    if (room.players.length < 2) return socket.emit('itemError', '房间里至少有两人时才能扔道具。');
    if (!ITEM_TYPES.has(item)) return socket.emit('itemError', '这个道具无效。');
    const targetPlayer = room.players.find((participant) => participant.color === target && participant.socketId !== socket.id);
    if (!targetPlayer) return socket.emit('itemError', '请先点选一个要扔的对手。');

    const now = Date.now();
    const throwTimes = (socket.data.itemThrowTimes || []).filter((time) => now - time < 10_000);
    if (now - (socket.data.lastItemThrowAt || 0) < 2_000) {
      socket.data.itemThrowTimes = throwTimes;
      return socket.emit('itemError', '道具冷却中，请稍后再扔。');
    }
    if (throwTimes.length >= 5) {
      socket.data.itemThrowTimes = throwTimes;
      return socket.emit('itemError', '扔得太频繁了，请稍后再试。');
    }
    throwTimes.push(now);
    socket.data.itemThrowTimes = throwTimes;
    socket.data.lastItemThrowAt = now;
    // 道具动画所有人都能看到，但特效只落在被扔的人身上；不影响棋局。
    io.to(room.code).emit('itemThrown', { item, fromColor: player.color, toColor: targetPlayer.color });
  });

  socket.on('rematch', () => {
    const ctx = currentContext(socket);
    if (!ctx) return;
    const { room } = ctx;
    if (!room.result) return sendError(socket, '本局结束后才能申请再来一局。');
    room.rematchVotes.add(socket.id);
    if (room.rematchVotes.size >= room.players.length && room.players.length >= 2) startGame(room);
    broadcastRoom(room);
  });

  socket.on('leaveRoom', () => leaveCurrentRoom(socket));
  socket.on('disconnect', () => leaveCurrentRoom(socket));
});

function scheduleAdvance(room) {
  const key = `${room.gameNumber}:${room.diceSeq}`;
  setTimeout(() => {
    if (!rooms.has(room.code) || room.result || `${room.gameNumber}:${room.diceSeq}` !== key || room.phase !== 'wait') return;
    advanceTurn(room);
    broadcastRoom(room);
  }, NO_MOVE_DELAY);
}

/** 玩家认输或在对局中离开：飞机撤出棋盘，轮到他时直接跳过。 */
function knockOut(room, player, message) {
  player.out = true;
  if (room.planes?.[player.color]) room.planes[player.color] = Array(B.PLANES).fill(-1);
  log(room, message);
  if (room.turn === player.color && !room.result) {
    const colors = B.COLORS.filter((color) => color === player.color || activeColors(room).includes(color));
    const index = colors.indexOf(player.color);
    room.turn = colors[(index + 1) % colors.length];
    room.phase = 'roll';
    room.sixStreak = 0;
  }
  checkLastStanding(room);
}

function leaveCurrentRoom(socket) {
  const oldCode = socket.data.roomCode;
  if (!oldCode) return;
  const room = rooms.get(oldCode);
  socket.leave(oldCode);
  delete socket.data.roomCode;
  if (!room) return;
  const player = getPlayer(room, socket.id);
  if (!player) return;

  if (room.started && !room.result && !player.out) {
    knockOut(room, player, `${B.COLOR_NAMES[player.color]}离开了房间。`);
  }
  room.players = room.players.filter((participant) => participant.socketId !== socket.id);
  room.rematchVotes.delete(socket.id);
  if (room.planes) delete room.planes[player.color];
  if (room.players.length === 0) {
    rooms.delete(oldCode);
    return;
  }
  if (room.hostId === socket.id) room.hostId = room.players[0].socketId;
  // 对局结束后人数变化：剩下的人都同意了就直接开始新一局。
  if (room.result && room.rematchVotes.size >= room.players.length && room.players.length >= 2) startGame(room);
  if (room.result && room.players.length < 2) {
    // 只剩一个人时回到等待状态，可以再邀请别人加入。
    room.started = false;
    room.phase = 'lobby';
    room.result = null;
    room.planes = null;
    room.lastMove = null;
    room.rematchVotes.clear();
    io.to(room.code).emit('gameNotice', '其他玩家都已离开，房间回到等待状态，可以邀请新玩家加入。');
  }
  broadcastRoom(room);
}

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`飞行棋服务器已启动：http://localhost:${PORT}`);
  });
}

module.exports = { server, rooms, broadcastRoom };
