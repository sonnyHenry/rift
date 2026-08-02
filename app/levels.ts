// 关卡几何数据。与渲染层分离，便于在 node --test 中直接导入做布局校验。
//
// 画布 v0.7 起为 1200 × 750（16:10）。放大的目的是容纳更多砖块而不是更大的砖块：
// 砖块单元尺寸基本保持不变，多出来的横向空间换成更多列。

export const W = 1200;
export const H = 750;
export const PADDLE_Y = 696;
export const BALL_R = 6;
export const PADDLE_BASE_W = 145;
export const PADDLE_WIDE_W = 220;

/** 球在画布边缘反弹的位置比可视边缘内缩 8px；砖块不应贴到这条线以内。 */
export const EDGE_INSET = BALL_R + 8;

export type PowerType = "wide" | "multi" | "laser";
export type GateSide = "bottom" | "left" | "right" | "top";
export type Brick = { id: number; x: number; y: number; w: number; h: number; hp: number; maxHp: number; hue: number; gate?: boolean; gateSide?: GateSide; inner?: boolean; drop?: PowerType };
export type Wall = { x1: number; y1: number; x2: number; y2: number; width: number };

export function addBrick(bricks: Brick[], id: number, x: number, y: number, w: number, h: number, hue: number, opts: Partial<Brick> = {}) {
  bricks.push({ id, x, y, w, h, hp: 1, maxHp: 1, hue, ...opts });
}

export function addBrickMask(bricks: Brick[], startId: number, rows: string[], x: number, y: number, cellW: number, cellH: number, stepX: number, stepY: number, baseHue: number) {
  let id = startId;
  const fixedDrops: Partial<Record<string, PowerType>> = { W: "wide", M: "multi", L: "laser" };
  rows.forEach((row, r) => [...row].forEach((cell, c) => {
    if (cell === "." || cell === " ") return;
    const hp = cell === "2" ? 2 : cell === "3" ? 3 : 1;
    addBrick(bricks, id++, x + c * stepX, y + r * stepY, cellW, cellH, baseHue + (c * 13 + r * 17) % 120, {
      hp,
      maxHp: hp,
      inner: true,
      drop: fixedDrops[cell],
    });
  }));
  return id;
}

export function makeLevel(level: number) {
  const bricks: Brick[] = [];
  const walls: Wall[] = [];
  let id = 0;
  const wall = (x1: number, y1: number, x2: number, y2: number, width = 14) => walls.push({ x1, y1, x2, y2, width });
  // 用正交台阶模拟斜边。碰撞系统只处理轴对齐矩形，所以斜向边界必须拆成阶梯。
  // 每级台阶不小于 20px：physics 的 chooseCornerAxis() 在近等入射时固定选 Y 轴，
  // 台阶过小会在内凹角产生难以预期的弹向。
  const stair = (x1: number, y1: number, x2: number, y2: number, steps: number, width = 12) => {
    let cx = x1; let cy = y1;
    for (let i = 1; i <= steps; i++) {
      const nx = Math.round(x1 + (x2 - x1) * i / steps);
      const ny = Math.round(y1 + (y2 - y1) * i / steps);
      wall(cx, cy, nx, cy, width);
      wall(nx, cy, nx, ny, width);
      cx = nx; cy = ny;
    }
  };
  // 把矩形外框的四个角削成正交台阶。落在被削掉的角里的砖由 carve() 统一清掉。
  const chamfer = (left: number, top: number, right: number, bottom: number, cut: number, steps = 3) => {
    stair(left + cut, top, left, top + cut, steps);
    stair(right - cut, top, right, top + cut, steps);
    stair(left, bottom - cut, left + cut, bottom, steps);
    stair(right, bottom - cut, right - cut, bottom, steps);
  };
  /**
   * 金属骨架穿过砖阵时自动让出一条通道。有了它就可以先画骨架（回、田、目、螺旋……）
   * 再铺砖，而不必为每一道内墙手工挖洞。padding 13 保证通道宽到球能贴着围栏走。
   */
  /** 与 physics.wallToAabb 同一套换算：围栏是轴对齐矩形，端点不会长出圆角。 */
  const toRect = (w: Wall) => {
    const horizontal = Math.abs(w.x2 - w.x1) >= Math.abs(w.y2 - w.y1);
    return {
      x: horizontal ? Math.min(w.x1, w.x2) : Math.min(w.x1, w.x2) - w.width / 2,
      y: horizontal ? Math.min(w.y1, w.y2) - w.width / 2 : Math.min(w.y1, w.y2),
      w: horizontal ? Math.abs(w.x2 - w.x1) : w.width,
      h: horizontal ? w.width : Math.abs(w.y2 - w.y1),
    };
  };
  /**
   * 只保留容器内部的砖。以入口正上方为种子做洪水填充，落在容器外面的砖直接删掉。
   *
   * 有了它才能画任意形状的容器——碗、瓶、葫芦、细口大肚——然后随手丢一片规则砖阵进去，
   * 让容器自己把砖阵裁成对应的形状，而不必为每个怪形状手工算砖块边界。
   * 顶部敞开的关卡（浮岛、斗场、蜂巢）填充会漫到整块画布，等于自动不生效。
   */
  const keepInterior = (seedX: number, seedY: number) => {
    const cell = 6; const cols = Math.ceil(W / cell); const rows = Math.ceil(H / cell);
    const blocked = new Uint8Array(cols * rows);
    // 围栏与入口砖都算阻挡，并各向外扩 7px：入口与围栏之间那 13px 的缝正好被封住，
    // 填充不会从缝里漏到容器外面去。
    const block = (x: number, y: number, w: number, h: number) => {
      const gx0 = Math.max(0, Math.floor((x - 7) / cell)); const gx1 = Math.min(cols - 1, Math.floor((x + w + 7) / cell));
      const gy0 = Math.max(0, Math.floor((y - 7) / cell)); const gy1 = Math.min(rows - 1, Math.floor((y + h + 7) / cell));
      for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) blocked[gy * cols + gx] = 1;
    };
    for (const w of walls) { const r = toRect(w); block(r.x, r.y, r.w, r.h); }
    for (const b of bricks) if (b.gate) block(b.x, b.y, b.w, b.h);

    const seen = new Uint8Array(cols * rows);
    const start = Math.floor(seedY / cell) * cols + Math.floor(seedX / cell);
    if (blocked[start]) throw new RangeError(`Level ${level}: keepInterior seed (${seedX}, ${seedY}) is inside a wall or gate`);
    const stack = [start]; seen[start] = 1;
    while (stack.length) {
      const i = stack.pop() as number; const gx = i % cols; const gy = (i / cols) | 0;
      if (gx > 0 && !seen[i - 1] && !blocked[i - 1]) { seen[i - 1] = 1; stack.push(i - 1); }
      if (gx < cols - 1 && !seen[i + 1] && !blocked[i + 1]) { seen[i + 1] = 1; stack.push(i + 1); }
      if (gy > 0 && !seen[i - cols] && !blocked[i - cols]) { seen[i - cols] = 1; stack.push(i - cols); }
      if (gy < rows - 1 && !seen[i + cols] && !blocked[i + cols]) { seen[i + cols] = 1; stack.push(i + cols); }
    }
    for (let i = bricks.length - 1; i >= 0; i--) {
      const b = bricks[i]; if (b.gate) continue;
      const gx = Math.min(cols - 1, Math.floor((b.x + b.w / 2) / cell));
      const gy = Math.min(rows - 1, Math.floor((b.y + b.h / 2) / cell));
      if (!seen[gy * cols + gx]) bricks.splice(i, 1);
    }
  };
  const carve = (padding = 7) => {
    const lanes = [
      ...walls.map(toRect),
      // 入口砖也要让开，否则砖阵会直接压在门上。
      ...bricks.filter(b => b.gate).map(b => ({ x: b.x, y: b.y, w: b.w, h: b.h })),
    ].map(r => ({ x: r.x - padding, y: r.y - padding, w: r.w + padding * 2, h: r.h + padding * 2 }));
    for (let i = bricks.length - 1; i >= 0; i--) {
      const b = bricks[i];
      if (b.gate) continue;
      if (lanes.some(r => b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y)) bricks.splice(i, 1);
    }
  };
  /**
   * 裁剪之后按文档的位置原则补回缺失的固定掉落：多球放地形最深处、扩大挡板放中段、
   * 激光放边缘。必须是每关的最后一步，否则补好的砖可能又被 keepInterior 裁掉。
   */
  const ensureDrops = () => {
    const inner = bricks.filter(b => !b.gate);
    const pick = (score: (b: Brick) => number) => inner.filter(b => !b.drop).sort((a, c) => score(a) - score(c))[0];
    if (!inner.some(b => b.drop === "multi")) { const b = pick(x => x.y); if (b) b.drop = "multi"; }
    if (!inner.some(b => b.drop === "wide")) { const b = pick(x => Math.abs(x.x + x.w / 2 - W / 2)); if (b) b.drop = "wide"; }
    if (!inner.some(b => b.drop === "laser")) { const b = pick(x => -Math.abs(x.x + x.w / 2 - W / 2)); if (b) b.drop = "laser"; }
  };
  const gateHp = Math.min(6, 3 + Math.floor((level - 1) / 3));
  /**
   * 入口耐久下调表。tests/support/simulate.mjs 用 15 组不同起手角重放整关，发现这些关按
   * 文档耐久几乎凿不开门——破口率不到一半。表里的数字是扫出来的：取"能把破口率拉到 70%
   * 以上"的**最高**耐久，而不是一味调低，免得门失去"值得专门凿"的意义。
   * 第 6 关只到 47%、第 39 关只到 53%，是这条路能做到的上限，剩下的要靠改地形。
   */
  const gateHpOverride: Record<number, { safe: number; prize: number }> = {
    2: { safe: 2, prize: 3 },
    6: { safe: 3, prize: 4 },
    14: { safe: 4, prize: 5 },
    17: { safe: 2, prize: 3 },
    28: { safe: 3, prize: 4 },
    36: { safe: 2, prize: 3 },
    39: { safe: 2, prize: 3 },
  };

  if (level === 1) {
    // 碗：穹顶盖住，碗壁向下收拢到平底，两道门开在碗底。教学关，形状最容易读。
    wall(430, 110, 770, 110);
    stair(430, 110, 140, 190, 4); stair(770, 110, 1060, 190, 4);
    wall(140, 190, 140, 300); wall(1060, 190, 1060, 300);
    stair(140, 300, 300, 420, 4); stair(1060, 300, 900, 420, 4);
    wall(300, 420, 446, 420); wall(554, 420, 646, 420); wall(754, 420, 900, 420);
    wall(360, 250, 520, 250, 10); wall(680, 250, 840, 250, 10);
    addBrick(bricks, id++, 459, 401, 82, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 659, 401, 82, 28, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    for (let r = 0; r < 7; r++) for (let c = 0; c < 16; c++) {
      const x = 150 + c * 63 + (r % 2 ? 18 : 0); const y = 130 + r * 43;
      const preset: PowerType | undefined = r === 1 && c === 3 ? "wide" : r === 3 && c === 7 ? "multi" : r === 4 && c === 10 ? "wide" : r === 5 && c === 2 ? "laser" : undefined;
      addBrick(bricks, id++, x, y, 51, 24, 184 + c * 10 + r * 7, { inner: true, drop: preset });
    }
    carve(); keepInterior(600, 300); ensureDrops();
  } else if (level === 2) {
    // 斜口碗：左壁陡而高，右壁缓而外撇，碗口整体向右倾。故意不对称。
    wall(360, 70, 700, 70);
    stair(360, 70, 120, 210, 4);
    wall(120, 210, 120, 330);
    stair(120, 330, 280, 440, 3);
    wall(280, 440, 552, 440); wall(648, 440, 860, 440);
    stair(860, 440, 1010, 330, 3);
    wall(1010, 180, 1010, 217); wall(1010, 313, 1010, 330);
    stair(1010, 180, 700, 70, 5);
    wall(300, 300, 470, 300, 10); wall(620, 240, 800, 240, 10);
    addBrick(bricks, id++, 565, 421, 70, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 996, 230, 28, 70, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "right" });
    for (let r = 0; r < 8; r++) for (let c = 0; c < 16; c++) {
      const x = 140 + c * 62 + (r % 2 ? 10 : 0); const y = 90 + r * 44;
      const presets: Record<string, PowerType> = { "1-3": "multi", "3-11": "laser", "5-2": "wide", "6-8": "wide" };
      addBrick(bricks, id++, x, y, 50, 23, 174 + c * 12 + r * 8, { inner: true, drop: presets[`${r}-${c}`] });
    }
    carve(); keepInterior(560, 360); ensureDrops();
  } else if (level === 3) {
    // 漏斗瓶：上腔又宽又高，中间收成 80px 细颈，下腹再张开。
    // 细口大肚——球要先穿过细颈才能进主腔，进去之后很难再出来。
    wall(300, 40, 550, 40); wall(650, 40, 900, 40);
    stair(300, 40, 110, 160, 4); stair(900, 40, 1090, 160, 4);
    wall(110, 160, 110, 230); wall(1090, 160, 1090, 230);
    stair(110, 230, 560, 320, 4); stair(1090, 230, 640, 320, 4);
    wall(560, 320, 560, 370); wall(640, 320, 640, 370);
    stair(560, 370, 360, 460, 3); stair(640, 370, 840, 460, 3);
    wall(360, 460, 546, 460); wall(646, 460, 840, 460);
    addBrick(bricks, id++, 559, 441, 74, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 563, 26, 74, 28, 302, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "top" });
    for (let r = 0; r < 10; r++) for (let c = 0; c < 18; c++) {
      const x = 110 + c * 59 + (r % 2 ? 12 : 0); const y = 64 + r * 43;
      const presets: Record<string, PowerType> = { "1-8": "multi", "2-2": "laser", "3-14": "wide", "5-4": "wide", "9-8": "multi" };
      addBrick(bricks, id++, x, y, 47, 22, 178 + c * 11 + r * 9, { inner: true, drop: presets[`${r}-${c}`] });
    }
    carve(); keepInterior(600, 180); ensureDrops();
  } else if (level === 4) {
    // 双翼夹击：三个入口围绕左右双腔，中央竖井让球群分流。
    // 回字：外框之内再套一圈内环，砖阵挤在两环之间的回廊里，四面各留一个缺口。
    chamfer(127, 26, 1073, 444, 75);
    wall(202, 26, 440, 26); wall(440, 26, 440, 74); wall(440, 74, 760, 74); wall(760, 26, 760, 74); wall(760, 26, 998, 26);
    wall(127, 101, 127, 192); wall(127, 296, 127, 369); wall(1073, 101, 1073, 192); wall(1073, 296, 1073, 369);
    wall(202, 444, 550, 444); wall(650, 444, 998, 444);
    wall(330, 158, 540, 158, 11); wall(660, 158, 870, 158, 11);
    wall(330, 350, 540, 350, 11); wall(660, 350, 870, 350, 11);
    wall(330, 158, 330, 222, 11); wall(330, 286, 330, 350, 11);
    wall(870, 158, 870, 222, 11); wall(870, 286, 870, 350, 11);
    addBrick(bricks, id++, 563, 425, 74, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 113, 205, 28, 78, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1059, 205, 28, 78, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "right" });
    for (let r = 0; r < 7; r++) for (let c = 0; c < 14; c++) {
      const x = 165 + c * 62 + (r % 2 ? 8 : 0); const y = 102 + r * 45;
      if (x > 1000 || (c === 7 && r > 0) || (r === 3 && (c === 4 || c === 10))) continue;
      const drop: PowerType | undefined = r === 1 && c === 2 ? "multi" : r === 2 && c === 10 ? "laser" : r === 5 && c === 5 ? "wide" : undefined;
      addBrick(bricks, id++, x, y, 50, 23, 160 + (c * 13 + r * 9) % 180, { inner: true, drop });
    }
    carve(); ensureDrops();
  } else if (level === 5) {
    // 双冠门：顶部双入口配合右侧捷径，内部形成高低错位的王冠轮廓。
    // 田字：整条十字贯穿到底，四个缺口全在臂端，球只能贴着四角在四间之间绕。
    chamfer(101, 26, 1099, 450, 75);
    wall(176, 26, 320, 26); wall(320, 26, 320, 66); wall(320, 66, 339, 66); wall(435, 66, 765, 66); wall(861, 66, 880, 66); wall(880, 26, 880, 66); wall(880, 26, 1024, 26);
    wall(101, 101, 101, 375); wall(1099, 101, 1099, 192); wall(1099, 294, 1099, 375);
    wall(176, 450, 552, 450); wall(648, 450, 1024, 450);
    wall(600, 130, 600, 392, 11);
    wall(178, 262, 1022, 262, 11);
    addBrick(bricks, id++, 352, 52, 70, 28, 302, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "top" });
    addBrick(bricks, id++, 778, 52, 70, 28, 302, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "top" });
    addBrick(bricks, id++, 565, 431, 70, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 1085, 205, 28, 76, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "right" });
    for (let r = 0; r < 7; r++) for (let c = 0; c < 15; c++) {
      const x = 160 + c * 59 + (r % 2 ? 7 : 0); const y = 94 + r * 47;
      if (x > 1000 || (r === 2 && c > 4 && c < 9) || (r === 4 && c > 5 && c < 9)) continue;
      const drop: PowerType | undefined = r === 0 && c === 3 ? "wide" : r === 3 && c === 11 ? "multi" : r === 5 && c === 2 ? "laser" : undefined;
      addBrick(bricks, id++, x, y, 47, 23, 155 + (c * 14 + r * 11) % 190, { inner: true, drop });
    }
    carve(); ensureDrops();
  } else if (level === 6) {
    // 螺旋腔：顶部与侧面完全封闭，唯一底门把球送入不易逃逸的缓冲腔。
    chamfer(83, 26, 1117, 468, 80);
    wall(163, 26, 440, 26); wall(440, 26, 440, 62); wall(440, 62, 760, 62); wall(760, 26, 760, 62); wall(760, 26, 1037, 26);
    wall(83, 106, 83, 388); wall(1117, 106, 1117, 388);
    wall(163, 468, 550, 468); wall(650, 468, 1037, 468);
    wall(206, 164, 968, 164, 10); wall(968, 164, 968, 374, 10); wall(337, 374, 968, 374, 10); wall(337, 248, 337, 374, 10); wall(337, 248, 823, 248, 10); wall(823, 248, 823, 332, 10); wall(482, 332, 823, 332, 10);
    addBrick(bricks, id++, 563, 449, 74, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    for (let r = 0; r < 7; r++) for (let c = 0; c < 16; c++) {
      const x = 114 + c * 61 + (r % 2 ? 8 : 0); const y = 88 + r * 42;
      if (x > 1045 || (r === 2 && c > 1 && c < 15) || (r === 4 && c > 3 && c < 12) || (r === 6 && c > 5 && c < 12)) continue;
      const drop: PowerType | undefined = r === 1 && c === 1 ? "multi" : r === 3 && c === 13 ? "wide" : r === 5 && c === 3 ? "laser" : undefined;
      addBrick(bricks, id++, x, y, 48, 21, 150 + (c * 15 + r * 12) % 195, { inner: true, drop });
    }
    carve(); ensureDrops();
  } else if (level === 7) {
    // 三叉底门：五个高耐久入口通向三条相互隔开的反弹竖井。
    // 山字三井：天花板做成三座峰，峰下正对三条竖井。
    wall(240, 30, 380, 30); wall(380, 30, 380, 96); wall(380, 96, 520, 96); wall(520, 30, 520, 96); wall(520, 30, 680, 30);
    wall(680, 30, 680, 96); wall(680, 96, 820, 96); wall(820, 30, 820, 96); wall(820, 30, 960, 30);
    stair(240, 30, 72, 140, 4); stair(960, 30, 1128, 140, 4);
    wall(72, 140, 72, 157); wall(72, 257, 72, 396); wall(1128, 140, 1128, 247); wall(1128, 347, 1128, 396);
    stair(72, 396, 152, 476, 3); stair(1128, 396, 1048, 476, 3);
    wall(152, 476, 252, 476); wall(344, 476, 553, 476); wall(645, 476, 854, 476); wall(946, 476, 1048, 476);
    wall(363, 125, 363, 245, 11); wall(363, 305, 363, 390, 11); wall(599, 90, 599, 190, 11); wall(599, 250, 599, 390, 11); wall(835, 125, 835, 245, 11); wall(835, 305, 835, 390, 11);
    addBrick(bricks, id++, 265, 457, 66, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 566, 457, 66, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 867, 457, 66, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 58, 170, 28, 74, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1114, 260, 28, 74, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "right" });
    for (let r = 0; r < 8; r++) for (let c = 0; c < 17; c++) {
      const x = 104 + c * 59 + (r % 2 ? 6 : 0); const y = 82 + r * 42;
      if (x > 1060 || ((c === 4 || c === 8 || c === 12) && r > 0 && r < 7)) continue;
      const drop: PowerType | undefined = r === 1 && c === 2 ? "wide" : r === 2 && c === 14 ? "multi" : r === 5 && c === 6 ? "laser" : r === 7 && c === 10 ? "wide" : undefined;
      addBrick(bricks, id++, x, y, 46, 21, 148 + (c * 15 + r * 13) % 200, { inner: true, drop });
    }
    carve(); ensureDrops();
  } else if (level === 8) {
    // 六向十字：上下各两门、左右各一门，中央十字把路线拆成四个小腔。
    chamfer(68, 26, 1132, 480, 80);
    wall(148, 26, 300, 26); wall(300, 26, 300, 54); wall(300, 54, 322, 54); wall(414, 54, 786, 54); wall(878, 54, 900, 54); wall(900, 26, 900, 54); wall(900, 26, 1052, 26);
    wall(68, 106, 68, 197); wall(68, 297, 68, 400); wall(1132, 106, 1132, 197); wall(1132, 297, 1132, 400);
    wall(148, 480, 322, 480); wall(414, 480, 786, 480); wall(878, 480, 1052, 480);
    // 目字三层：两道横梁把腔室叠成三层，上下开口错开，球必须逐层穿。
    wall(68, 186, 720, 186, 11); wall(840, 186, 1132, 186, 11);
    wall(68, 344, 380, 344, 11); wall(500, 344, 1132, 344, 11);
    addBrick(bricks, id++, 335, 40, 66, 28, 302, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "top" });
    addBrick(bricks, id++, 799, 40, 66, 28, 302, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "top" });
    addBrick(bricks, id++, 335, 461, 66, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 799, 461, 66, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 54, 210, 28, 74, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1118, 210, 28, 74, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "right" });
    for (let r = 0; r < 9; r++) for (let c = 0; c < 16; c++) {
      const x = 119 + c * 61 + (r % 2 ? 7 : 0); const y = 80 + r * 43;
      if (x > 1050 || (c === 8 && r > 0 && r < 7) || (r === 4 && c > 1 && c < 14)) continue;
      const drop: PowerType | undefined = r === 0 && c === 5 ? "multi" : r === 2 && c === 1 ? "laser" : r === 5 && c === 13 ? "wide" : r === 7 && c === 7 ? "wide" : undefined;
      addBrick(bricks, id++, x, y, 46, 21, 145 + (c * 16 + r * 14) % 205, { inner: true, drop });
    }
    carve(); ensureDrops();
  } else if (level === 9) {
    // 核心环：六个五耐久入口包围双层环形围栏，是首批关卡的终局压力测试。
    chamfer(64, 26, 1136, 484, 70);
    wall(134, 26, 520, 26); wall(520, 26, 520, 50); wall(520, 50, 554, 50); wall(646, 50, 680, 50); wall(680, 26, 680, 50); wall(680, 26, 1066, 26);
    wall(64, 96, 64, 122); wall(64, 218, 64, 287); wall(64, 383, 64, 414); wall(1136, 96, 1136, 122); wall(1136, 218, 1136, 287); wall(1136, 383, 1136, 414);
    wall(134, 484, 554, 484); wall(646, 484, 1066, 484);
    // 品字三腔：一道横梁隔出上间，下面再由一根立柱分成左右两间。
    wall(150, 214, 1050, 214, 11);
    wall(600, 276, 600, 422, 11);
    addBrick(bricks, id++, 567, 36, 66, 28, 302, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "top" });
    addBrick(bricks, id++, 567, 465, 66, 28, 332, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 50, 135, 28, 70, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 50, 300, 28, 70, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1122, 135, 28, 70, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "right" });
    addBrick(bricks, id++, 1122, 300, 28, 70, 318, { hp: gateHp, maxHp: gateHp, gate: true, gateSide: "right" });
    for (let r = 0; r < 9; r++) for (let c = 0; c < 17; c++) {
      const x = 114 + c * 58 + (r % 2 ? 5 : 0); const y = 78 + r * 39;
      const inCoreGap = r > 3 && r < 7 && c > 5 && c < 12;
      const onOuterRing = (r === 1 || r === 7) && c > 1 && c < 15;
      if (x > 1050 || inCoreGap || onOuterRing || ((c === 2 || c === 14) && r > 1 && r < 8)) continue;
      const drop: PowerType | undefined = r === 0 && c === 2 ? "multi" : r === 2 && c === 15 ? "laser" : r === 5 && c === 3 ? "wide" : r === 8 && c === 12 ? "wide" : undefined;
      addBrick(bricks, id++, x, y, 44, 19, 142 + (c * 17 + r * 15) % 210, { inner: true, drop });
    }
    carve(); ensureDrops();
  } else if (level === 10) {
    // 折线峡谷：可破坏砖脊围出双通道，承重砖让峡谷按转折点逐段瓦解。
    // 人字峡谷：天花板做成与砖峡谷同向的人字顶。
    stair(64, 210, 600, 34, 6); stair(1136, 210, 600, 34, 6);
    wall(64, 210, 64, 400); wall(1136, 210, 1136, 400);
    stair(64, 400, 144, 480, 3); stair(1136, 400, 1056, 480, 3);
    wall(144, 480, 354, 480); wall(446, 480, 754, 480); wall(846, 480, 1056, 480);
    addBrick(bricks, id++, 367, 461, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 767, 461, 66, 28, 320, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    addBrickMask(bricks, id, [
      "......###.M.###......",
      ".....#W##...##L#.....",
      "....#####...#####....",
      "...######...######...",
      "..2######...######2..",
      "...######...######...",
      "....#####...#####....",
      ".....####...####.....",
    ], 100, 82, 40, 22, 48, 43, 168);
    carve(); ensureDrops();
  } else if (level === 11) {
    // 浮岛群：七座砖岛悬在开放腔室中，多球会同时侵入不同岛屿。
    // 浮岛群：没有天花板，只保留底面、两截侧墙和四片弹射短墙，砖岛自己就是轮廓。
    wall(72, 150, 72, 192); wall(72, 288, 72, 400); wall(1128, 150, 1128, 400);
    stair(72, 400, 152, 480, 3); stair(1128, 400, 1048, 480, 3);
    wall(152, 480, 554, 480); wall(646, 480, 1048, 480);
    wall(300, 262, 400, 262, 10); wall(800, 262, 900, 262, 10);
    wall(196, 130, 276, 130, 10); wall(924, 130, 1004, 130, 10);
    addBrick(bricks, id++, 567, 461, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 58, 205, 28, 70, 316, { hp: 6, maxHp: 6, gate: true, gateSide: "left" });
    id = addBrickMask(bricks, id, [
      ".###.",
      "##2##",
      "#.W.#",
      ".###.",
    ], 140, 86, 38, 22, 44, 29, 178);
    id = addBrickMask(bricks, id, [
      ".###.",
      "##2##",
      "#.L.#",
      ".###.",
    ], 846, 86, 38, 22, 44, 29, 238);
    id = addBrickMask(bricks, id, [
      "..###..",
      ".##2##.",
      "##...##",
      "#..3..#",
      "##.M.##",
      ".#####.",
    ], 449, 168, 38, 22, 44, 31, 194);
    id = addBrickMask(bricks, id, [
      "###",
      "#2#",
      ".#.",
    ], 100, 250, 38, 22, 44, 29, 134);
    id = addBrickMask(bricks, id, [
      "###",
      "#2#",
      ".#.",
    ], 974, 250, 38, 22, 44, 29, 278);
    id = addBrickMask(bricks, id, [
      ".###.",
      "##2##",
      ".#.#.",
    ], 210, 342, 38, 22, 44, 31, 154);
    addBrickMask(bricks, id, [
      ".###.",
      "##2##",
      ".#.#.",
    ], 776, 342, 38, 22, 44, 31, 258);
    carve(); ensureDrops();
  } else if (level === 12) {
    // 双螺旋：两条砖带在中心交错，承重砖延缓跨带通道的形成。
    // 双螺旋：六边形外框，上下两条平顶，四条斜肩。
    wall(360, 30, 840, 30); stair(360, 30, 72, 172, 6); stair(840, 30, 1128, 172, 6);
    wall(72, 172, 72, 192); wall(72, 288, 72, 400); wall(1128, 172, 1128, 192); wall(1128, 288, 1128, 400);
    stair(72, 400, 200, 480, 4); stair(1128, 400, 1000, 480, 4);
    wall(200, 480, 554, 480); wall(646, 480, 1000, 480);
    addBrick(bricks, id++, 567, 461, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 58, 205, 28, 70, 316, { hp: 6, maxHp: 6, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1114, 205, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    addBrickMask(bricks, id, [
      "####W...........L####",
      "...2####.....####2...",
      "......###...###......",
      "........##3##........",
      "......###...###......",
      "...2####.....####2...",
      "####W...........L####",
      "...2####.....####2...",
      ".......##M.M##.......",
    ], 100, 80, 40, 22, 48, 39, 166);
    carve(); ensureDrops();
  } else if (level === 13) {
    // 霓虹梯田：五层错位砖带让球沿交替开口逐层穿行。
    chamfer(72, 26, 1128, 480, 80);
    wall(152, 26, 880, 26); wall(880, 26, 880, 54); wall(880, 54, 903, 54); wall(995, 54, 1010, 54); wall(1010, 26, 1010, 54); wall(1010, 26, 1048, 26);
    wall(72, 106, 72, 400); wall(1128, 106, 1128, 400);
    wall(152, 480, 554, 480); wall(646, 480, 1048, 480);
    addBrick(bricks, id++, 567, 461, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 916, 40, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "top" });
    addBrickMask(bricks, id, [
      "####...W###2##...####",
      "2...###L###...2######",
      "##2###...3####2#...##",
      "##...2###M###...2####",
      "#####2##...W###2#...#",
    ], 100, 90, 40, 22, 48, 65, 158);
    carve(); ensureDrops();
  } else if (level === 14) {
    // 齿轮啮合：两个可破坏砖环由中央齿桥连接，轴心最后瓦解。
    chamfer(72, 26, 1128, 480, 80);
    wall(152, 26, 440, 26); wall(440, 26, 440, 54); wall(440, 54, 760, 54); wall(760, 26, 760, 54); wall(760, 26, 1048, 26);
    wall(72, 106, 72, 192); wall(72, 288, 72, 400); wall(1128, 106, 1128, 192); wall(1128, 288, 1128, 400);
    wall(152, 480, 554, 480); wall(646, 480, 1048, 480);
    addBrick(bricks, id++, 567, 461, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 58, 205, 28, 70, 316, { hp: 6, maxHp: 6, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1114, 205, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    id = addBrickMask(bricks, id, [
      "..#####..",
      ".##...##.",
      "##..2..##",
      "#...3...#",
      "##..2..##",
      ".##...##.",
      "..#W###..",
    ], 120, 92, 37, 22, 43, 43, 172);
    id = addBrickMask(bricks, id, ["###M###"], 511, 221, 22, 22, 26, 43, 212);
    addBrickMask(bricks, id, [
      "..#####..",
      ".##...##.",
      "##..2..##",
      "#...3...#",
      "##..2..##",
      ".##...##.",
      "..#L###..",
    ], 699, 92, 37, 22, 43, 43, 232);
    carve(); ensureDrops();
  } else if (level === 15) {
    // 断桥群：强化桥头维持平台，普通桥面被击碎后将长带切成孤岛。
    // 工字：上下两条横梁加一根中柱，两侧完全敞开，球可以绕到砖带外侧。
    wall(220, 54, 554, 54); wall(646, 54, 980, 54);
    wall(600, 96, 600, 176, 11); wall(600, 300, 600, 438, 11);
    stair(220, 54, 140, 134, 3); stair(980, 54, 1060, 134, 3);
    wall(140, 134, 140, 190); wall(1060, 134, 1060, 190);
    wall(140, 400, 140, 440); wall(1060, 400, 1060, 440);
    stair(140, 440, 100, 480, 2); stair(1060, 440, 1100, 480, 2);
    wall(100, 480, 554, 480); wall(646, 480, 1100, 480);
    addBrick(bricks, id++, 567, 461, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 567, 40, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "top" });
    addBrickMask(bricks, id, [
      "#####2.###M3##.2#####",
      ".....................",
      "######.#W#3###.######",
      ".....................",
      "#####2.###L3##.2#####",
      ".....................",
      "######.###3###.######",
    ], 100, 92, 40, 22, 48, 45, 148);
    carve(); ensureDrops();
  } else if (level === 16) {
    // 蛇形回廊：砖墙围出连续窄路，强化拐点让蛇形轮廓分段瓦解。
    chamfer(64, 26, 1136, 480, 80);
    wall(144, 26, 440, 26); wall(440, 26, 440, 54); wall(440, 54, 760, 54); wall(760, 26, 760, 54); wall(760, 26, 1056, 26);
    wall(64, 106, 64, 400); wall(1136, 106, 1136, 400);
    wall(144, 480, 354, 480); wall(446, 480, 754, 480); wall(846, 480, 1056, 480);
    addBrick(bricks, id++, 367, 461, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 767, 461, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    addBrickMask(bricks, id, [
      "#############...#####",
      "#W......2.....#.....#",
      "#.###########.#.###.#",
      "#.#.....#.......#.#.#",
      "#.#.###.#########.#.#",
      "#.#.#M#.........#.#.#",
      "#.#.###.#########.#.#",
      "#L...........2......#",
      "#####2.......2#######",
    ], 100, 78, 40, 22, 48, 38, 152);
    carve(); ensureDrops();
  } else if (level === 17) {
    // 镜像裂变：双翼几何对称，但右侧多球翼以三点锚心换取更高收益。
    // 沙漏：上下两段都向中间收腰，腰口正好夹住中央菱形。
    wall(152, 30, 1048, 30);
    stair(152, 30, 72, 150, 3); stair(1048, 30, 1128, 150, 3);
    wall(72, 150, 72, 192); wall(72, 288, 72, 330); wall(1128, 150, 1128, 192); wall(1128, 288, 1128, 330);
    stair(72, 330, 200, 430, 4); stair(1128, 330, 1000, 430, 4);
    wall(200, 430, 200, 480); wall(1000, 430, 1000, 480);
    wall(200, 480, 554, 480); wall(646, 480, 1000, 480);
    addBrick(bricks, id++, 567, 461, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 58, 205, 28, 70, 316, { hp: 5, maxHp: 5, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1114, 205, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    id = addBrickMask(bricks, id, [
      "..#####..",
      ".##...##.",
      "##..2..##",
      "#...W...#",
      "##..2..##",
      ".##...##.",
      "..#####..",
    ], 120, 92, 37, 22, 43, 43, 164);
    id = addBrickMask(bricks, id, [
      "...#...",
      "..###..",
      "###L###",
      "..###..",
      "...#...",
    ], 511, 135, 22, 22, 26, 43, 204);
    addBrickMask(bricks, id, [
      "..#####..",
      ".##...##.",
      "##..2..##",
      "#...M...#",
      "##..3..##",
      ".##...##.",
      "..#####..",
    ], 699, 92, 37, 22, 43, 43, 244);
    carve(); ensureDrops();
  } else if (level === 18) {
    // 事件视界：三层错口砖环包围多球核心，环带从不同方向逐层崩塌。
    // 事件视界：四个角削掉一大块，外框接近菱形，四向入口分列四条短边。
    chamfer(72, 26, 1128, 480, 150, 4);
    wall(222, 26, 520, 26); wall(520, 26, 520, 54); wall(520, 54, 554, 54); wall(646, 54, 680, 54); wall(680, 26, 680, 54); wall(680, 26, 978, 26);
    wall(72, 176, 72, 192); wall(72, 288, 72, 330); wall(1128, 176, 1128, 192); wall(1128, 288, 1128, 330);
    wall(222, 480, 554, 480); wall(646, 480, 978, 480);
    addBrick(bricks, id++, 567, 40, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "top" });
    addBrick(bricks, id++, 567, 461, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 58, 205, 28, 70, 316, { hp: 5, maxHp: 5, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1114, 205, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    addBrickMask(bricks, id, [
      "##L####.......#######",
      "#..2##..#########2..#",
      "#..#..#######.#..#..#",
      "...2..3.......3..2..#",
      "...#..#.M.....#..#...",
      "#..2..3.......3..2...",
      "#..#..#.###W###..#..#",
      "#..2#########..##2..#",
      "#####...#############",
    ], 100, 82, 40, 22, 48, 38, 142);
    carve(); ensureDrops();
  } else if (level === 19) {
    // 无框裂片：没有外框，画布边缘自己反弹。只有一段底面和两道阶梯肩，
    // 玩家看到的"外圈"是悬浮砖体本身的菱形轮廓。
    stair(30, 300, 180, 520, 5); stair(1170, 300, 1020, 520, 5);
    wall(180, 520, 404, 520); wall(496, 520, 704, 520); wall(796, 520, 1020, 520);
    addBrick(bricks, id++, 417, 501, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 717, 501, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    addBrickMask(bricks, id, [
      ".........#2#.........",
      ".......#######.......",
      ".....W#########L.....",
      "...####.......####...",
      ".######...3...######.",
      "2######...M...######2",
      ".######...3...######.",
      "...####.......####...",
      ".....###########.....",
      ".......#######.......",
      ".........#2#.........",
    ], 100, 64, 40, 22, 48, 38, 186);
  } else if (level === 20) {
    // 漏斗竖井：两道阶梯肩把球收回中央竖井，阶梯屋顶把腔室封成一个只有两道门的
    // 封闭空间——球一旦进去就很难跑掉，正是滚雪球需要的形状。
    stair(40, 130, 430, 500, 8); stair(1160, 130, 770, 500, 8);
    stair(40, 130, 480, 50, 4); stair(1160, 130, 720, 50, 4);
    wall(480, 50, 554, 50); wall(646, 50, 720, 50);
    wall(430, 500, 554, 500); wall(646, 500, 770, 500);
    addBrick(bricks, id++, 567, 481, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 567, 36, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "top" });
    addBrickMask(bricks, id, [
      "###W###.###L###",
      "#######.#######",
      ".2#####.#####2.",
      ".######.######.",
      "..2####.####2..",
      "..#####.#####..",
      "...###3.3###...",
      "....###.###....",
      ".....#M.##.....",
    ], 240, 140, 40, 22, 48, 38, 196);
  } else if (level === 21) {
    // 断崖天际线：左半边天花板高、右半边低，中间一条竖井烟囱连通两区。
    wall(72, 60, 620, 60); wall(620, 60, 620, 280); wall(620, 280, 1128, 280);
    wall(72, 60, 72, 500); wall(1128, 280, 1128, 500);
    wall(72, 500, 287, 500); wall(379, 500, 837, 500); wall(929, 500, 1128, 500);
    addBrick(bricks, id++, 300, 481, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 850, 481, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    id = addBrickMask(bricks, id, [
      "##W#######",
      "##########",
      "###..###2#",
      "#2#..#####",
      "#####..###",
      "###2#..###",
      "##########",
      "#..###3###",
      "####M#####",
    ], 110, 82, 38, 22, 46, 42, 176);
    addBrickMask(bricks, id, [
      "####L#####",
      "##2####2##",
      "#..####..#",
      "###3######",
    ], 650, 302, 38, 22, 46, 42, 246);
  } else if (level === 22) {
    // 蜕壳：外壳是可破坏的八边形砖环，不是金属。壳被咬穿后场地扩张成整块画布。
    stair(60, 380, 160, 520, 4); stair(1140, 380, 1040, 520, 4);
    wall(160, 520, 421, 520); wall(513, 520, 721, 520); wall(813, 520, 1040, 520);
    addBrick(bricks, id++, 434, 501, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 734, 501, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    addBrickMask(bricks, id, [
      "......####W####......",
      "....#############....",
      "..2###.........###2..",
      ".###.............###.",
      "2##......3#3......##2",
      "###.....##M##.....###",
      "2##......3#3......##2",
      ".###.............###.",
      "..2###.........###2..",
      "....#############....",
      "......####L####......",
    ], 100, 60, 40, 22, 48, 40, 158);
  } else if (level === 23) {
    // 环形跑道：八边形外墙与中央砖岛之间留出一圈正交回路，球进跑道后能绕圈刮砖。
    wall(330, 60, 870, 60);
    stair(870, 60, 1140, 280, 6); stair(330, 60, 60, 280, 6);
    wall(1140, 280, 1140, 327); wall(1140, 423, 1140, 440);
    wall(60, 280, 60, 440);
    stair(1140, 440, 930, 530, 4); stair(60, 440, 270, 530, 4);
    wall(270, 530, 554, 530); wall(646, 530, 930, 530);
    addBrick(bricks, id++, 567, 511, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 1126, 340, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    addBrickMask(bricks, id, [
      "....#########....",
      "..2#####W#####2..",
      ".###############.",
      "###....###....###",
      "##.....3M3.....##",
      "###....###....###",
      ".###############.",
      "..2#####L#####2..",
      "....#########....",
    ], 200, 90, 40, 22, 48, 42, 208);
  } else if (level === 24) {
    // 双菱交叠：六边形腔由四道阶梯削出，两个菱形点阵在中央互相咬合。
    stair(60, 240, 300, 70, 6); stair(1140, 240, 900, 70, 6);
    wall(300, 70, 900, 70);
    wall(60, 240, 60, 400); wall(1140, 240, 1140, 400);
    stair(1140, 400, 900, 520, 5); stair(60, 400, 300, 520, 5);
    wall(300, 520, 434, 520); wall(526, 520, 674, 520); wall(766, 520, 900, 520);
    addBrick(bricks, id++, 447, 501, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 687, 501, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    addBrickMask(bricks, id, [
      "......W.....#......",
      ".....###...###.....",
      "....2####.####2....",
      "...###.##3##.###...",
      "..###.M.###.L.###..",
      "...###.##3##.###...",
      "....2####.####2....",
      ".....###...###.....",
      "......#.....#......",
    ], 160, 100, 40, 22, 48, 42, 226);
  } else if (level === 25) {
    // 斗场：没有顶框，侧墙只在下半场出现，底部两对弹射鳍把落向死角的球踢回场内。
    wall(72, 200, 72, 430); wall(1128, 200, 1128, 430);
    stair(72, 430, 240, 540, 4); stair(1128, 430, 960, 540, 4);
    wall(240, 540, 434, 540); wall(526, 540, 674, 540); wall(766, 540, 960, 540);
    addBrick(bricks, id++, 447, 521, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 687, 521, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    // 砖阵收窄到 280–918，两侧留出通往弹射鳍的竖直通道。
    addBrickMask(bricks, id, [
      "##############",
      "#2#W######L#2#",
      "####......####",
      "##..........##",
      "#....3##3....#",
      "##..........##",
      "####......####",
      "######M#######",
    ], 280, 150, 40, 24, 46, 44, 134);
  } else if (level === 26) {
    // 蜂巢：完全没有外框，十四个六边形砖巢自己画出轮廓，靠两道底角弹射阶梯兜球。
    stair(40, 390, 120, 520, 3); stair(1160, 390, 1080, 520, 3);
    wall(120, 520, 434, 520); wall(526, 520, 674, 520); wall(766, 520, 1080, 520);
    addBrick(bricks, id++, 447, 501, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 687, 501, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    const cell = [".###.", "#...#", ".###."];
    const cellW = [".###.", "#.W.#", ".###."];
    const cellL = [".###.", "#.L.#", ".###."];
    const cellM = [".2#2.", "#.M.#", ".###."];
    const anchor = [".2#2.", "#.3.#", ".2#2."];
    const nest = [
      [cell, 130, 60, 150], [cellW, 380, 60, 174], [cell, 630, 60, 198], [cellL, 880, 60, 222],
      [anchor, 255, 170, 162], [cell, 505, 170, 186], [anchor, 755, 170, 210],
      [cell, 130, 280, 246], [cellM, 380, 280, 258], [cell, 630, 280, 270], [cell, 880, 280, 282],
      [cell, 255, 390, 234], [anchor, 505, 390, 294], [cell, 755, 390, 306],
    ] as const;
    for (const [rows, x, y, hue] of nest) id = addBrickMask(bricks, id, rows as unknown as string[], x, y, 38, 22, 44, 40, hue);
  } else if (level === 27) {
    // 坍缩：终章。漏斗肩把球压向中央，三层错口砖环从外向内逐层崩塌。
    stair(30, 120, 400, 520, 8); stair(1170, 120, 800, 520, 8);
    wall(400, 520, 454, 520); wall(546, 520, 654, 520); wall(746, 520, 800, 520);
    addBrick(bricks, id++, 467, 501, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 667, 501, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    addBrickMask(bricks, id, [
      "#####...L...#####",
      "#...####W####...#",
      "2.#.#.......#.#.2",
      "..#.#...3...#.#..",
      "..#.#..3M3..#.#..",
      "..#.#.#...#.#.#..",
      "..2.#########.2..",
      "...#.#.....#.#...",
      "....##.....##....",
    ], 200, 90, 40, 22, 48, 42, 320);
  } else if (level === 28) {
    // 细口大肚坛：肚子占满上半场且右侧更鼓，细颈偏在左下角往下伸出一截，门吊在颈底。
    wall(300, 40, 860, 40);
    stair(300, 40, 130, 170, 4); stair(860, 40, 1100, 190, 5);
    wall(130, 170, 130, 360); wall(1100, 190, 1100, 247); wall(1100, 353, 1100, 400);
    stair(130, 360, 260, 450, 3); stair(1100, 400, 940, 450, 2);
    wall(260, 450, 360, 450); wall(470, 450, 940, 450);
    wall(360, 450, 360, 545); wall(470, 450, 470, 545);
    addBrick(bricks, id++, 380, 526, 70, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 1086, 260, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    for (let r = 0; r < 9; r++) for (let c = 0; c < 15; c++) {
      const hp = (r + c) % 7 === 0 ? 2 : 1;
      addBrick(bricks, id++, 150 + c * 60 + (r % 2 ? 12 : 0), 60 + r * 42, 48, 22, 186 + (c * 13 + r * 11) % 170, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(600, 250); ensureDrops();
  } else if (level === 29) {
    // 葫芦：上下两个肚子由细腰连接，下肚更大且明显偏右。
    wall(450, 40, 540, 40); wall(640, 40, 730, 40);
    stair(450, 40, 320, 120, 3); stair(730, 40, 880, 120, 3);
    wall(320, 120, 320, 190); wall(880, 120, 880, 190);
    stair(320, 190, 500, 260, 3); stair(880, 190, 700, 260, 3);
    wall(500, 260, 500, 310); wall(700, 260, 700, 310);
    stair(500, 310, 220, 390, 4); stair(700, 310, 1040, 390, 5);
    wall(220, 390, 220, 460); wall(1040, 390, 1040, 480);
    stair(220, 460, 340, 530, 3); stair(1040, 480, 920, 530, 3);
    wall(340, 530, 546, 530); wall(646, 530, 920, 530);
    addBrick(bricks, id++, 559, 511, 74, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 553, 26, 74, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "top" });
    for (let r = 0; r < 11; r++) for (let c = 0; c < 14; c++) {
      const hp = (r * 2 + c) % 8 === 0 ? 2 : 1;
      addBrick(bricks, id++, 240 + c * 58 + (r % 2 ? 10 : 0), 56 + r * 40, 46, 22, 214 + (c * 15 + r * 9) % 160, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(600, 420); ensureDrops();
  } else if (level === 30) {
    // 螺旋壶：壶身包住一条从外盘到内的螺旋墙，球进壶之后要一圈圈往里啃。
    wall(360, 50, 840, 50);
    stair(360, 50, 150, 170, 4); stair(840, 50, 1050, 170, 4);
    wall(150, 170, 150, 237); wall(150, 333, 150, 400); wall(1050, 170, 1050, 400);
    stair(150, 400, 300, 490, 3); stair(1050, 400, 900, 490, 3);
    wall(300, 490, 546, 490); wall(646, 490, 900, 490);
    wall(230, 210, 950, 210, 10); wall(950, 210, 950, 420, 10);
    wall(360, 420, 950, 420, 10); wall(360, 290, 360, 420, 10);
    wall(360, 290, 830, 290, 10); wall(830, 290, 830, 370, 10);
    wall(500, 370, 830, 370, 10);
    addBrick(bricks, id++, 559, 471, 74, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 136, 250, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "left" });
    for (let r = 0; r < 10; r++) for (let c = 0; c < 15; c++) {
      const hp = (r + c * 3) % 9 === 0 ? 2 : 1;
      addBrick(bricks, id++, 175 + c * 59 + (r % 2 ? 10 : 0), 66 + r * 41, 47, 22, 146 + (c * 12 + r * 14) % 180, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(600, 455); ensureDrops();
  } else if (level === 31) {
    // 三颈瓶：瓶底伸下三条长短不一的细颈，各挂一道门。走哪条颈决定你从哪里进主腔。
    wall(340, 40, 860, 40);
    stair(340, 40, 110, 170, 4); stair(860, 40, 1090, 170, 4);
    wall(110, 170, 110, 380); wall(1090, 170, 1090, 380);
    stair(110, 380, 250, 450, 3); stair(1090, 380, 950, 450, 3);
    wall(250, 450, 310, 450); wall(420, 450, 560, 450); wall(670, 450, 810, 450); wall(920, 450, 950, 450);
    wall(310, 450, 310, 560); wall(420, 450, 420, 560);
    wall(560, 450, 560, 510); wall(670, 450, 670, 510);
    wall(810, 450, 810, 545); wall(920, 450, 920, 545);
    addBrick(bricks, id++, 330, 541, 70, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 580, 491, 70, 28, 320, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 830, 526, 70, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    for (let r = 0; r < 9; r++) for (let c = 0; c < 16; c++) {
      const hp = (r * 3 + c) % 8 === 0 ? 2 : 1;
      addBrick(bricks, id++, 130 + c * 59 + (r % 2 ? 12 : 0), 62 + r * 42, 47, 22, 254 + (c * 11 + r * 13) % 150, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(600, 250); ensureDrops();
  } else if (level === 32) {
    // 偏心碗：左浅右深，碗口整体倾斜。左边有一层浅台，右边是深腔，两侧节奏完全不同。
    wall(200, 40, 700, 40);
    stair(200, 40, 90, 150, 3);
    wall(90, 150, 90, 280);
    stair(90, 280, 240, 380, 4);
    wall(240, 380, 297, 380); wall(389, 380, 440, 380);
    stair(440, 380, 600, 500, 4);
    wall(600, 500, 727, 500); wall(819, 500, 1000, 500);
    stair(1000, 500, 1120, 380, 4);
    wall(1120, 160, 1120, 237); wall(1120, 333, 1120, 380);
    stair(1120, 160, 700, 40, 6);
    addBrick(bricks, id++, 740, 481, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 310, 361, 66, 28, 320, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 1106, 250, 28, 70, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "right" });
    for (let r = 0; r < 11; r++) for (let c = 0; c < 17; c++) {
      const hp = (r + c * 2) % 9 === 0 ? 2 : 1;
      addBrick(bricks, id++, 110 + c * 58 + (r % 2 ? 8 : 0), 60 + r * 40, 46, 22, 118 + (c * 14 + r * 12) % 190, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(800, 440); ensureDrops();
  } else if (level === 33) {
    // 圆底烧瓶：细长瓶颈朝上、球形肚子在下。终章——顶门要绕到瓶颈上方才打得到。
    wall(555, 60, 555, 200); wall(645, 60, 645, 200);
    stair(555, 200, 300, 270, 4); stair(645, 200, 900, 270, 4);
    stair(300, 270, 120, 390, 4); stair(900, 270, 1080, 390, 4);
    stair(120, 390, 300, 505, 4); stair(1080, 390, 900, 505, 4);
    wall(300, 505, 546, 505); wall(646, 505, 900, 505);
    addBrick(bricks, id++, 559, 486, 74, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 575, 46, 50, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "top" });
    for (let r = 0; r < 8; r++) for (let c = 0; c < 17; c++) {
      const hp = (r * 2 + c * 3) % 10 === 0 ? 2 : 1;
      addBrick(bricks, id++, 130 + c * 58 + (r % 2 ? 10 : 0), 214 + r * 38, 46, 22, 286 + (c * 13 + r * 15) % 140, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(600, 380); ensureDrops();
  } else if (level === 34) {
    // 右口坛：顶、左、底全封死，两道门都开在右壁。球必须绕到坛子右边去打。
    wall(280, 60, 820, 60);
    stair(280, 60, 100, 160, 3); stair(820, 60, 1060, 160, 4);
    wall(100, 160, 100, 420);
    stair(100, 420, 240, 500, 3);
    wall(240, 500, 960, 500);
    stair(960, 500, 1060, 420, 3);
    wall(1060, 160, 1060, 187); wall(1060, 283, 1060, 307); wall(1060, 403, 1060, 420);
    addBrick(bricks, id++, 1046, 200, 28, 70, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "right" });
    addBrick(bricks, id++, 1046, 320, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    for (let r = 0; r < 9; r++) for (let c = 0; c < 16; c++) {
      const hp = (r * 2 + c) % 8 === 0 ? 2 : 1;
      addBrick(bricks, id++, 130 + c * 58 + (r % 2 ? 10 : 0), 92 + r * 42, 46, 22, 96 + (c * 13 + r * 11) % 170, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(560, 300); ensureDrops();
  } else if (level === 35) {
    // 仰口漏斗：细颈朝上、偏在左边，底部完全封死。球要绕到坛口上方才能灌进去。
    wall(380, 70, 380, 190); wall(470, 70, 470, 190);
    stair(380, 190, 180, 280, 4); stair(470, 190, 1000, 300, 8);
    wall(180, 280, 180, 307); wall(180, 403, 180, 420);
    wall(1000, 300, 1000, 440);
    stair(180, 420, 300, 500, 3); stair(1000, 440, 880, 500, 3);
    wall(300, 500, 880, 500);
    addBrick(bricks, id++, 400, 56, 50, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "top" });
    addBrick(bricks, id++, 166, 320, 28, 70, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "left" });
    for (let r = 0; r < 9; r++) for (let c = 0; c < 15; c++) {
      const hp = (r + c * 3) % 9 === 0 ? 2 : 1;
      addBrick(bricks, id++, 200 + c * 58 + (r % 2 ? 10 : 0), 210 + r * 40, 46, 22, 172 + (c * 15 + r * 9) % 160, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(600, 400); ensureDrops();
  } else if (level === 36) {
    // 双嘴壶：左右各伸出一条横向壶嘴，长短与高度都不同，门吊在嘴口。底部封死。
    wall(300, 60, 880, 60);
    stair(300, 60, 180, 160, 3); stair(880, 60, 1000, 160, 3);
    wall(180, 160, 180, 250); wall(180, 330, 180, 420);
    wall(60, 250, 180, 250); wall(60, 330, 180, 330);
    wall(1000, 160, 1000, 200); wall(1000, 300, 1000, 420);
    wall(1000, 200, 1140, 200); wall(1000, 300, 1140, 300);
    stair(180, 420, 300, 500, 3); stair(1000, 420, 880, 500, 3);
    wall(300, 500, 880, 500);
    addBrick(bricks, id++, 46, 270, 28, 40, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1126, 220, 28, 60, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    for (let r = 0; r < 9; r++) for (let c = 0; c < 14; c++) {
      const hp = (r * 3 + c) % 8 === 0 ? 2 : 1;
      addBrick(bricks, id++, 220 + c * 58 + (r % 2 ? 10 : 0), 92 + r * 42, 46, 22, 232 + (c * 11 + r * 13) % 150, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(590, 300); ensureDrops();
  } else if (level === 37) {
    // 悬崖瀑布：不是容器。五层错开的架子，两侧完全敞开，球像瀑布一样逐层跌落。
    wall(260, 50, 540, 50); wall(680, 50, 940, 50);
    wall(140, 130, 620, 130);
    wall(580, 220, 1060, 220);
    wall(140, 310, 620, 310);
    wall(580, 400, 1060, 400);
    wall(120, 490, 447, 490); wall(539, 490, 687, 490); wall(779, 490, 1100, 490);
    addBrick(bricks, id++, 460, 471, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "bottom" });
    addBrick(bricks, id++, 700, 471, 66, 28, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "bottom" });
    for (let r = 0; r < 10; r++) for (let c = 0; c < 17; c++) {
      const hp = (r + c * 2) % 9 === 0 ? 2 : 1;
      addBrick(bricks, id++, 150 + c * 56 + (r % 2 ? 8 : 0), 68 + r * 44, 44, 22, 40 + (c * 14 + r * 12) % 190, { hp, maxHp: hp, inner: true });
    }
    carve(); ensureDrops();
  } else if (level === 38) {
    // 对角廊：整个腔室是一条从左下斜到右上的宽带，两端各一道门，方向完全不同。
    stair(140, 500, 1080, 200, 10);
    stair(140, 320, 1000, 40, 8);
    wall(140, 320, 140, 367); wall(140, 463, 140, 500);
    wall(1000, 40, 1080, 40);
    wall(1080, 40, 1080, 77); wall(1080, 173, 1080, 200);
    addBrick(bricks, id++, 126, 380, 28, 70, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "left" });
    addBrick(bricks, id++, 1066, 90, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    for (let r = 0; r < 11; r++) for (let c = 0; c < 18; c++) {
      const hp = (r * 2 + c * 3) % 10 === 0 ? 2 : 1;
      addBrick(bricks, id++, 160 + c * 55 + (r % 2 ? 8 : 0), 70 + r * 40, 43, 22, 266 + (c * 13 + r * 15) % 140, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(300, 420); ensureDrops();
  } else if (level === 39) {
    // 双腔长廊：左右两个腔室由一条又长又窄的走廊连通，门一个朝上、一个朝右。
    wall(100, 100, 207, 100); wall(299, 100, 420, 100);
    wall(100, 100, 100, 420); wall(100, 420, 420, 420);
    wall(420, 100, 420, 250); wall(420, 310, 420, 420);
    wall(420, 250, 780, 250); wall(420, 310, 780, 310);
    wall(780, 60, 1100, 60); wall(780, 460, 1100, 460);
    wall(780, 60, 780, 250); wall(780, 310, 780, 460);
    wall(1100, 60, 1100, 217); wall(1100, 313, 1100, 460);
    addBrick(bricks, id++, 220, 86, 66, 28, 332, { hp: 5, maxHp: 5, gate: true, gateSide: "top" });
    addBrick(bricks, id++, 1086, 230, 28, 70, 304, { hp: 6, maxHp: 6, gate: true, gateSide: "right" });
    for (let r = 0; r < 10; r++) for (let c = 0; c < 18; c++) {
      const hp = (r + c * 4) % 9 === 0 ? 2 : 1;
      addBrick(bricks, id++, 120 + c * 56 + (r % 2 ? 8 : 0), 74 + r * 40, 44, 22, 300 + (c * 12 + r * 14) % 130, { hp, maxHp: hp, inner: true });
    }
    carve(); keepInterior(260, 300); ensureDrops();
  } else {
    throw new RangeError(`Unknown level: ${level}`);
  }
  const override = gateHpOverride[level];
  if (override) for (const brick of bricks) {
    if (!brick.gate) continue;
    const hp = brick.maxHp >= 6 ? override.prize : override.safe;
    brick.hp = hp; brick.maxHp = hp;
  }
  return { bricks, walls };
}
