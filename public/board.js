/**
 * 飞行棋棋盘与规则（服务端和浏览器共用的纯函数）。
 *
 * 棋盘是 15 × 15 的格子，坐标 [row, col]。
 * - 外圈跑道 52 格，按 红→绿→黄→蓝 循环上色。
 * - 四个角是各色机场（基地），中间 3 × 3 是终点。
 * - 每架飞机用"进度"表示位置：
 *     -1      在机场
 *     0..50   外圈跑道（0 = 自己的起飞点）
 *     51..55  自己颜色的终点跑道
 *     56      到达终点
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FlyBoard = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const COLORS = ['r', 'g', 'y', 'b'];
  const COLOR_NAMES = { r: '红方', g: '绿方', y: '黄方', b: '蓝方' };
  const START = { r: 0, g: 13, y: 26, b: 39 };
  const HOME_ENTRY = 50;
  const GOAL = 56;
  const JUMP = 4;
  const FLY_FROM = 16;
  const FLY_TO = 28;
  const PLANES = 4;

  const TRACK = [];
  const add = (cells) => cells.forEach((cell) => TRACK.push(cell));
  const range = (a, b) => (a <= b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : Array.from({ length: a - b + 1 }, (_, i) => a - i));
  add(range(1, 5).map((c) => [6, c]));
  add(range(5, 0).map((r) => [r, 6]));
  add([[0, 7], [0, 8]]);
  add(range(1, 5).map((r) => [r, 8]));
  add(range(9, 14).map((c) => [6, c]));
  add([[7, 14], [8, 14]]);
  add(range(13, 9).map((c) => [8, c]));
  add(range(9, 14).map((r) => [r, 8]));
  add([[14, 7], [14, 6]]);
  add(range(13, 9).map((r) => [r, 6]));
  add(range(5, 0).map((c) => [8, c]));
  add([[7, 0], [6, 0]]);

  const LANES = {
    r: range(1, 5).map((c) => [7, c]),
    g: range(1, 5).map((r) => [r, 7]),
    y: range(13, 9).map((c) => [7, c]),
    b: range(13, 9).map((r) => [r, 7]),
  };
  // 各色机场所在的角（左上角格子坐标），机场占 6 × 6。
  const HANGAR = { r: [0, 0], g: [0, 9], y: [9, 9], b: [9, 0] };
  // 到达终点的飞机停在中心区域靠近自己一侧的位置。
  const GOAL_SPOT = { r: [7, 6.15], g: [6.15, 7], y: [7, 7.85], b: [7.85, 7] };

  const trackIndex = (color, progress) => (START[color] + progress) % TRACK.length;
  const trackColor = (index) => COLORS[index % COLORS.length];

  /** 某架飞机所在格子的中心点（浮点格坐标，用于绘制）。 */
  function cellOf(color, progress, planeIndex) {
    if (progress < 0) {
      const [r0, c0] = HANGAR[color];
      const slots = [[1.5, 1.5], [1.5, 3.5], [3.5, 1.5], [3.5, 3.5]];
      return [r0 + slots[planeIndex][0] + 0.5, c0 + slots[planeIndex][1] + 0.5];
    }
    if (progress >= GOAL) {
      const [r, c] = GOAL_SPOT[color];
      return [r + 0.5, c + 0.5];
    }
    if (progress > HOME_ENTRY) {
      const [r, c] = LANES[color][progress - HOME_ENTRY - 1];
      return [r + 0.5, c + 0.5];
    }
    const [r, c] = TRACK[trackIndex(color, progress)];
    return [r + 0.5, c + 0.5];
  }

  function movablePlanes(planes, color, roll) {
    const result = [];
    planes[color].forEach((progress, index) => {
      if (progress >= GOAL) return;
      if (progress < 0 && roll !== 6) return;
      result.push(index);
    });
    return result;
  }

  /**
   * 计算一步移动。不修改传入的 planes，返回：
   * { planes, path: [{ progress, kind }], captured: [{ color, plane }], jumped, flew }
   * kind：takeoff 起飞 / step 普通一步 / jump 同色跳跃 / fly 飞越。
   */
  function computeMove(planes, color, planeIndex, roll) {
    const next = {};
    for (const key of Object.keys(planes)) next[key] = planes[key].slice();
    const path = [];
    const captured = [];
    let jumped = false;
    let flew = false;

    const captureAt = (progress) => {
      if (progress < 0 || progress > HOME_ENTRY) return;
      const index = trackIndex(color, progress);
      for (const other of Object.keys(next)) {
        if (other === color) continue;
        next[other].forEach((otherProgress, otherPlane) => {
          if (otherProgress >= 0 && otherProgress <= HOME_ENTRY && trackIndex(other, otherProgress) === index) {
            next[other][otherPlane] = -1;
            captured.push({ color: other, plane: otherPlane, progress: otherProgress });
          }
        });
      }
    };

    let progress = next[color][planeIndex];
    if (progress < 0) {
      progress = 0;
      path.push({ progress, kind: 'takeoff' });
      captureAt(progress);
    } else {
      // 正向走，超过终点就往回弹。
      let direction = 1;
      for (let step = 0; step < roll; step++) {
        if (progress === GOAL) direction = -1;
        progress += direction;
        path.push({ progress, kind: 'step' });
      }
      captureAt(progress);
      if (progress <= HOME_ENTRY && trackColor(trackIndex(color, progress)) === color) {
        if (progress === FLY_FROM) {
          progress = FLY_TO;
          flew = true;
          path.push({ progress, kind: 'fly' });
          captureAt(progress);
        } else if (progress + JUMP <= HOME_ENTRY) {
          progress += JUMP;
          jumped = true;
          path.push({ progress, kind: 'jump' });
          captureAt(progress);
          if (progress === FLY_FROM) {
            progress = FLY_TO;
            flew = true;
            path.push({ progress, kind: 'fly' });
            captureAt(progress);
          }
        }
      }
    }
    next[color][planeIndex] = progress;
    return { planes: next, path, captured, jumped, flew };
  }

  return {
    COLORS, COLOR_NAMES, START, HOME_ENTRY, GOAL, JUMP, FLY_FROM, FLY_TO, PLANES,
    TRACK, LANES, HANGAR, trackIndex, trackColor, cellOf, movablePlanes, computeMove,
  };
}));
