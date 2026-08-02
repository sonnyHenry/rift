import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { aabbsOverlap, expandAabb, wallToAabb } from "../app/physics.ts";
import { BALL_R, EDGE_INSET, H, PADDLE_Y, W, makeLevel } from "../app/levels.ts";

const LEVELS = Array.from({ length: 39 }, (_, index) => index + 1);
const CHAPTER_ONE_AND_TWO = LEVELS.filter(level => level <= 18);
const built = new Map(LEVELS.map(level => [level, makeLevel(level)]));

/** 球心可以到达的范围。砖块整体必须落在里面，否则会出现打不到的贴边砖。 */
const REACH = { minX: EDGE_INSET, maxX: W - EDGE_INSET, minY: EDGE_INSET };

test("canvas is the 1200x750 play area with an unchanged drop lane", () => {
  assert.equal(W, 1200);
  assert.equal(H, 750);
  assert.equal(PADDLE_Y, 696);
  // 挡板下方仍要留出落球与接球空间。
  assert.ok(H - PADDLE_Y >= 50, `paddle sits too low: ${H - PADDLE_Y}px below it`);
});

test("every brick stays inside the reachable area", () => {
  for (const level of LEVELS) {
    for (const brick of built.get(level).bricks) {
      const label = `level ${level} brick ${brick.id} at (${brick.x}, ${brick.y})`;
      assert.ok(brick.x >= REACH.minX, `${label} starts left of the collision edge`);
      assert.ok(brick.x + brick.w <= REACH.maxX, `${label} ends right of the collision edge`);
      assert.ok(brick.y >= REACH.minY, `${label} starts above the collision edge`);
      assert.ok(brick.y + brick.h < PADDLE_Y - 100, `${label} crowds the paddle`);
    }
  }
});

test("every wall stays inside the canvas", () => {
  for (const level of LEVELS) {
    for (const wall of built.get(level).walls) {
      const rect = wallToAabb(wall);
      const label = `level ${level} wall (${wall.x1},${wall.y1})-(${wall.x2},${wall.y2})`;
      assert.ok(rect.x >= 0 && rect.x + rect.w <= W, `${label} leaves the canvas horizontally`);
      assert.ok(rect.y >= 0 && rect.y + rect.h <= H, `${label} leaves the canvas vertically`);
      assert.ok(wall.x1 === wall.x2 || wall.y1 === wall.y2, `${label} is not axis-aligned`);
    }
  }
});

test("no two bricks overlap", () => {
  for (const level of LEVELS) {
    const bricks = built.get(level).bricks;
    for (let i = 0; i < bricks.length; i++) for (let j = i + 1; j < bricks.length; j++) {
      const a = bricks[i]; const b = bricks[j];
      assert.equal(
        aabbsOverlap(a, b), false,
        `level ${level}: brick ${a.id} (${a.x},${a.y},${a.w}x${a.h}) overlaps brick ${b.id} (${b.x},${b.y},${b.w}x${b.h})`,
      );
    }
  }
});

test("entrances keep exactly one pixel of centre-space clearance from every wall", () => {
  for (const level of LEVELS) {
    const { bricks, walls } = built.get(level);
    const wallRects = walls.map(wall => expandAabb(wallToAabb(wall), BALL_R));
    for (const gate of bricks.filter(brick => brick.gate)) {
      const expanded = expandAabb(gate, BALL_R);
      for (let i = 0; i < wallRects.length; i++) {
        assert.equal(
          aabbsOverlap(expanded, wallRects[i]), false,
          `level ${level}: ${gate.gateSide} entrance at (${gate.x},${gate.y}) collides with wall ${i} — a ball can hit the seam instead of the gate`,
        );
      }
    }
  }
});

test("no brick is buried inside a metal wall", () => {
  for (const level of LEVELS) {
    const { bricks, walls } = built.get(level);
    const wallRects = walls.map(wallToAabb);
    for (const brick of bricks.filter(item => item.gate)) {
      for (const rect of wallRects) {
        // 入口砖嵌在围栏线上，只检查它没有被整块吞掉。
        const covered = rect.x <= brick.x && rect.y <= brick.y && rect.x + rect.w >= brick.x + brick.w && rect.y + rect.h >= brick.y + brick.h;
        assert.equal(covered, false, `level ${level}: entrance at (${brick.x},${brick.y}) is swallowed by a wall`);
      }
    }
  }
});

test("every level keeps at least one entrance the ball can actually reach, plus power drops", () => {
  // 开口不必朝下。容器的嘴可以朝左、朝右、朝上，球绕到外面去打就是了。
  // 真正的要求只有一条：从挡板出发，至少有一道门够得到。这里用洪水填充验证——
  // 围栏和入口砖都是阻挡，从挡板下方灌水，看水能不能贴到某道门的表面。
  const cell = 6; const cols = Math.ceil(W / cell); const rows = Math.ceil(H / cell);
  for (const level of LEVELS) {
    const { bricks, walls } = built.get(level);
    const gates = bricks.filter(brick => brick.gate);
    assert.ok(gates.length > 0, `level ${level} has no entrance`);

    const blocked = new Uint8Array(cols * rows);
    const owner = new Int16Array(cols * rows).fill(-1);
    const stamp = (rect, gateIndex) => {
      const gx0 = Math.max(0, Math.floor((rect.x - 7) / cell)); const gx1 = Math.min(cols - 1, Math.floor((rect.x + rect.w + 7) / cell));
      const gy0 = Math.max(0, Math.floor((rect.y - 7) / cell)); const gy1 = Math.min(rows - 1, Math.floor((rect.y + rect.h + 7) / cell));
      for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) {
        blocked[gy * cols + gx] = 1;
        if (gateIndex >= 0) owner[gy * cols + gx] = gateIndex;
      }
    };
    for (const wall of walls) stamp(wallToAabb(wall), -1);
    gates.forEach((gate, index) => stamp(gate, index));

    const seen = new Uint8Array(cols * rows);
    const start = Math.floor(660 / cell) * cols + Math.floor(600 / cell);
    assert.equal(blocked[start], 0, `level ${level}: the paddle lane itself is walled off`);
    const stack = [start]; seen[start] = 1;
    const touched = new Set();
    while (stack.length) {
      const i = stack.pop(); const gx = i % cols; const gy = (i / cols) | 0;
      for (const j of [gx > 0 ? i - 1 : -1, gx < cols - 1 ? i + 1 : -1, gy > 0 ? i - cols : -1, gy < rows - 1 ? i + cols : -1]) {
        if (j < 0 || seen[j]) continue;
        if (blocked[j]) { if (owner[j] >= 0) touched.add(owner[j]); continue; }
        seen[j] = 1; stack.push(j);
      }
    }
    assert.ok(touched.size > 0, `level ${level}: no entrance is reachable from the paddle — the level cannot be started`);

    const drops = bricks.filter(brick => brick.drop);
    assert.ok(drops.length >= 3, `level ${level} only has ${drops.length} fixed power drops`);
    assert.ok(drops.some(brick => brick.drop === "multi"), `level ${level} has no fixed multi-ball drop`);
  }
});

test("reinforced bricks stay within the documented budget", () => {
  for (const level of LEVELS) {
    const inner = built.get(level).bricks.filter(brick => !brick.gate);
    const two = inner.filter(brick => brick.maxHp === 2).length;
    const three = inner.filter(brick => brick.maxHp === 3).length;
    assert.ok(inner.every(brick => brick.maxHp <= 3), `level ${level} uses an inner brick above 3 hp`);
    if (level < 10) {
      assert.equal(two + three, 0, `level ${level} is in chapter one and must not use reinforced bricks`);
    } else {
      assert.ok(two / inner.length <= 0.22, `level ${level}: ${(two / inner.length * 100).toFixed(1)}% two-hp bricks exceeds the 22% cap`);
      assert.ok(three <= 6, `level ${level} uses ${three} three-hp anchors, above the cap of 6`);
    }
  }
});

test("interior walls stay clear of the brick grid", () => {
  // 第一章的导流墙历史上会压在砖行上（v0.6 全部关卡合计 82 块）。v0.7 把它们移到
  // 砖行之间的空隙后降到 35 块；这里记录每关上限，防止后续调整再把砖埋进围栏。
  const cap = {
    1: 2, 2: 2, 3: 4, 4: 2, 5: 3, 6: 6, 7: 4, 8: 4, 9: 8,
    10: 0, 11: 0, 12: 0, 13: 0, 14: 0, 15: 0, 16: 0, 17: 0, 18: 0,
    // 第三章的围栏只画边界，砖块一块都不该压在上面。
    19: 0, 20: 0, 21: 0, 22: 0, 23: 0, 24: 0, 25: 0, 26: 0, 27: 0,
    // 第四章：容器。carve() 保证一块砖都不压在围栏上。
    28: 0, 29: 0, 30: 0, 31: 0, 32: 0, 33: 0,
    34: 0, 35: 0, 36: 0, 37: 0, 38: 0, 39: 0,
  };
  for (const level of LEVELS) {
    const { bricks, walls } = built.get(level);
    const rects = walls.map(wallToAabb);
    const buried = bricks.filter(brick => !brick.gate && rects.some(rect => aabbsOverlap(brick, rect)));
    assert.ok(
      buried.length <= cap[level],
      `level ${level}: ${buried.length} bricks sit inside a wall, above the recorded cap of ${cap[level]}`,
    );
  }
});

test("chapter three abandons the rectangular metal frame", () => {
  // 直接编码第三章的立意：边界不能再是一圈完整的长方形围栏。
  // 量化方式是看围栏包围盒的四条边各被覆盖了多少。
  const coverage = level => {
    const walls = built.get(level).walls;
    const xs = walls.flatMap(wall => [wall.x1, wall.x2]);
    const ys = walls.flatMap(wall => [wall.y1, wall.y2]);
    const minX = Math.min(...xs); const maxX = Math.max(...xs);
    const minY = Math.min(...ys); const maxY = Math.max(...ys);
    const near = (a, b) => Math.abs(a - b) <= 24;
    const side = { top: 0, bottom: 0, left: 0, right: 0 };
    for (const wall of walls) {
      const horizontal = Math.abs(wall.x2 - wall.x1) >= Math.abs(wall.y2 - wall.y1);
      const length = horizontal ? Math.abs(wall.x2 - wall.x1) : Math.abs(wall.y2 - wall.y1);
      if (horizontal) {
        if (near(wall.y1, minY)) side.top += length;
        if (near(wall.y1, maxY)) side.bottom += length;
      } else {
        if (near(wall.x1, minX)) side.left += length;
        if (near(wall.x1, maxX)) side.right += length;
      }
    }
    return { top: side.top / (maxX - minX), bottom: side.bottom / (maxX - minX), left: side.left / (maxY - minY), right: side.right / (maxY - minY) };
  };

  const report = [];
  for (const level of LEVELS) {
    const c = coverage(level);
    const closed = [c.top, c.bottom, c.left, c.right].filter(value => value >= 0.8).length;
    // 台阶段（width 12）只有切角和阶梯边界会产生，用它确认外框的角确实被削掉了。
    const stairs = built.get(level).walls.filter(wall => wall.width === 12).length;
    report.push(`L${String(level).padStart(2, "0")} top ${c.top.toFixed(2)} bottom ${c.bottom.toFixed(2)} left ${c.left.toFixed(2)} right ${c.right.toFixed(2)}  阶梯段 ${stairs}`);
    assert.ok(closed < 3, `level ${level} closes ${closed} of 4 frame sides — that is still a box`);
    // 1–18 关是"矩形外框削角"路线，必须有台阶段；第三章各关形状本来就不是矩形，不强制。
    if (level <= 18) assert.ok(stairs >= 12, `level ${level} has only ${stairs} stair segments — its frame corners are still square`);
    // 第三章更进一步：天花板也不该是一整条直线。
    if (level >= 19) assert.ok(c.top < 0.7, `level ${level} still has a full metal ceiling (${c.top.toFixed(2)})`);
  }
  console.log(report.join("\n"));
});

test("no brick column can be reached from below without going through an entrance", () => {
  // 删掉长方形外框以后，"先凿门再侵入"这条支柱就全靠底面结构撑着。这里逐列向下投射：
  // 每一列砖的下方都必须有围栏（阶梯肩也算）或入口挡着，否则球能绕过入口直接进砖阵。
  for (const level of LEVELS) {
    const { bricks, walls } = built.get(level);
    const inner = bricks.filter(brick => !brick.gate);
    const seals = [
      ...walls.map(wallToAabb),
      ...bricks.filter(brick => brick.gate),
    ].map(rect => ({ lo: rect.x - BALL_R, hi: rect.x + rect.w + BALL_R, bottom: rect.y + rect.h, top: rect.y }));

    const minX = Math.min(...inner.map(brick => brick.x));
    const maxX = Math.max(...inner.map(brick => brick.x + brick.w));
    for (let x = minX; x <= maxX; x += 2) {
      const above = inner.filter(brick => x >= brick.x - BALL_R && x <= brick.x + brick.w + BALL_R);
      if (!above.length) continue;
      const lowest = Math.max(...above.map(brick => brick.y + brick.h));
      const sealed = seals.some(seal => x >= seal.lo && x <= seal.hi && seal.bottom > lowest && seal.top < PADDLE_Y);
      assert.ok(sealed, `level ${level}: nothing seals x=${x} below the brick mass (lowest brick bottom ${lowest})`);
    }
  }
});

test("no two levels share the same metal skeleton", () => {
  // "所有地形都是最外围一层围栏，没有任何差别" —— 把这条要求变成断言。
  const signature = level => JSON.stringify(
    built.get(level).walls.map(wall => [wall.x1, wall.y1, wall.x2, wall.y2, wall.width]).sort(),
  );
  const seen = new Map();
  for (const level of LEVELS) {
    const key = signature(level);
    assert.ok(!seen.has(key), `level ${level} has exactly the same metal skeleton as level ${seen.get(key)}`);
    seen.set(key, level);
  }
});

test("the wider canvas actually carries more bricks than the 960px layout did", () => {
  // v0.6 的每关砖数（不含入口硬砖），用于确认放大后确实是"砖更多"而不是"砖更大"。
  const before = {
    1: 48, 2: 63, 3: 80, 4: 59, 5: 66, 6: 65, 7: 86, 8: 90, 9: 80,
    10: 60, 11: 73, 12: 63, 13: 67, 14: 55, 15: 60, 16: 88, 17: 65, 18: 81,
  };
  // 已改成容器形状的关卡（碗、瓶……）不再和"旧矩形腔"比砖数：瓶子的容积本来就比
  // 同尺寸的盒子小，硬要比只会逼着把瓶子画回盒子。它们改为保证一个可玩的绝对下限。
  const VESSELS = new Set([1, 2, 3]);
  const VESSEL_FLOOR = 50;
  const report = [];
  for (const level of CHAPTER_ONE_AND_TWO) {
    const inner = built.get(level).bricks.filter(brick => !brick.gate);
    const budget = built.get(level).bricks.reduce((sum, brick) => sum + brick.maxHp, 0);
    const delta = (inner.length / before[level] * 100 - 100).toFixed(0).padStart(4);
    report.push(`L${String(level).padStart(2, "0")} ${String(inner.length).padStart(3)} bricks (was ${String(before[level]).padStart(3)}, ${delta}%)  hit budget ${budget}${VESSELS.has(level) ? "  [容器]" : ""}`);
    if (VESSELS.has(level)) {
      assert.ok(inner.length >= VESSEL_FLOOR, `level ${level} is a vessel but only holds ${inner.length} bricks, below the playable floor of ${VESSEL_FLOOR}`);
    } else {
      assert.ok(inner.length > before[level], `level ${level} has ${inner.length} bricks, not more than the previous ${before[level]}`);
    }
  }
  console.log(report.join("\n"));
});

test("brick masks are rectangular", async () => {
  const source = await readFile(new URL("../app/levels.ts", import.meta.url), "utf8");
  const masks = [...source.matchAll(/addBrickMask\(\s*bricks,\s*id,\s*\[([\s\S]*?)\]/g)];
  assert.ok(masks.length >= 12, `expected the chapter-two masks, found ${masks.length}`);
  for (const [, body] of masks) {
    const rows = [...body.matchAll(/"([^"]*)"/g)].map(match => match[1]);
    assert.ok(rows.length > 0, "mask literal has no rows");
    const width = rows[0].length;
    for (const row of rows) assert.equal(row.length, width, `ragged mask row ${JSON.stringify(row)} — expected ${width} columns`);
  }
});
