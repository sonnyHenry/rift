import assert from "node:assert/strict";
import test from "node:test";

import { MIN_AXIS_ANGLE, PADDLE_MAX_ANGLE, aabbsOverlap, avoidAxisLock, expandAabb, paddleBounce, resolveAabbCollisions, rotateVelocity, wallToAabb } from "../app/physics.ts";

const radius = 6;

test("horizontal and vertical walls have square, non-projecting endpoints", () => {
  assert.deepEqual(wallToAabb({ x1: 83, y1: 468, x2: 550, y2: 468, width: 14 }), { x: 83, y: 461, w: 467, h: 14 });
  assert.deepEqual(wallToAabb({ x1: 83, y1: 62, x2: 83, y2: 468, width: 14 }), { x: 76, y: 62, w: 14, h: 406 });
});

test("level-six bottom entrance has no wall/gate center-collision overlap", () => {
  const wall = expandAabb(wallToAabb({ x1: 83, y1: 468, x2: 550, y2: 468, width: 14 }), radius);
  const gate = expandAabb({ x: 563, y: 449, w: 74, h: 28 }, radius);
  assert.equal(aabbsOverlap(wall, gate), false);
  assert.equal(wall.x + wall.w, 556);
  assert.equal(gate.x, 557);
});

test("level-ten bottom entrances remain separated from adjacent wall endpoints", () => {
  const walls = [
    { x1: 64, y1: 480, x2: 354, y2: 480, width: 14 },
    { x1: 446, y1: 480, x2: 754, y2: 480, width: 14 },
    { x1: 846, y1: 480, x2: 1136, y2: 480, width: 14 },
  ].map(wall => expandAabb(wallToAabb(wall), radius));
  const gates = [
    expandAabb({ x: 367, y: 461, w: 66, h: 28 }, radius),
    expandAabb({ x: 767, y: 461, w: 66, h: 28 }, radius),
  ];

  assert.equal(aabbsOverlap(walls[0], gates[0]), false);
  assert.equal(aabbsOverlap(walls[1], gates[0]), false);
  assert.equal(aabbsOverlap(walls[1], gates[1]), false);
  assert.equal(aabbsOverlap(walls[2], gates[1]), false);
  assert.equal(walls[0].x + walls[0].w + 1, gates[0].x);
  assert.equal(walls[1].x + walls[1].w + 1, gates[1].x);
});

test("level-eleven and twelve entrances remain separated from the outer frame", () => {
  const upperLeft = expandAabb(wallToAabb({ x1: 72, y1: 54, x2: 72, y2: 192, width: 14 }), radius);
  const lowerLeft = expandAabb(wallToAabb({ x1: 72, y1: 288, x2: 72, y2: 480, width: 14 }), radius);
  const upperRight = expandAabb(wallToAabb({ x1: 1128, y1: 54, x2: 1128, y2: 192, width: 14 }), radius);
  const lowerRight = expandAabb(wallToAabb({ x1: 1128, y1: 288, x2: 1128, y2: 480, width: 14 }), radius);
  const bottomLeft = expandAabb(wallToAabb({ x1: 72, y1: 480, x2: 554, y2: 480, width: 14 }), radius);
  const bottomRight = expandAabb(wallToAabb({ x1: 646, y1: 480, x2: 1128, y2: 480, width: 14 }), radius);
  const leftGate = expandAabb({ x: 58, y: 205, w: 28, h: 70 }, radius);
  const rightGate = expandAabb({ x: 1114, y: 205, w: 28, h: 70 }, radius);
  const bottomGate = expandAabb({ x: 567, y: 461, w: 66, h: 28 }, radius);

  for (const pair of [[upperLeft, leftGate], [lowerLeft, leftGate], [upperRight, rightGate], [lowerRight, rightGate], [bottomLeft, bottomGate], [bottomRight, bottomGate]]) {
    assert.equal(aabbsOverlap(pair[0], pair[1]), false);
  }
  assert.equal(upperLeft.y + upperLeft.h + 1, leftGate.y);
  assert.equal(leftGate.y + leftGate.h + 1, lowerLeft.y);
  assert.equal(bottomLeft.x + bottomLeft.w + 1, bottomGate.x);
  assert.equal(bottomGate.x + bottomGate.w + 1, bottomRight.x);
});

test("level-thirteen and fifteen top entrances remain separated from frame segments", () => {
  const level13Left = expandAabb(wallToAabb({ x1: 72, y1: 54, x2: 903, y2: 54, width: 14 }), radius);
  const level13Right = expandAabb(wallToAabb({ x1: 995, y1: 54, x2: 1128, y2: 54, width: 14 }), radius);
  const level13Gate = expandAabb({ x: 916, y: 40, w: 66, h: 28 }, radius);
  const level15Left = expandAabb(wallToAabb({ x1: 72, y1: 54, x2: 554, y2: 54, width: 14 }), radius);
  const level15Right = expandAabb(wallToAabb({ x1: 646, y1: 54, x2: 1128, y2: 54, width: 14 }), radius);
  const level15Gate = expandAabb({ x: 567, y: 40, w: 66, h: 28 }, radius);

  for (const pair of [[level13Left, level13Gate], [level13Right, level13Gate], [level15Left, level15Gate], [level15Right, level15Gate]]) {
    assert.equal(aabbsOverlap(pair[0], pair[1]), false);
  }
  assert.equal(level13Left.x + level13Left.w + 1, level13Gate.x);
  assert.equal(level13Gate.x + level13Gate.w + 1, level13Right.x);
  assert.equal(level15Left.x + level15Left.w + 1, level15Gate.x);
  assert.equal(level15Gate.x + level15Gate.w + 1, level15Right.x);
});

test("level-eighteen four-way entrances remain separated from the outer frame", () => {
  const topLeft = expandAabb(wallToAabb({ x1: 72, y1: 54, x2: 554, y2: 54, width: 14 }), radius);
  const topRight = expandAabb(wallToAabb({ x1: 646, y1: 54, x2: 1128, y2: 54, width: 14 }), radius);
  const upperLeft = expandAabb(wallToAabb({ x1: 72, y1: 54, x2: 72, y2: 192, width: 14 }), radius);
  const lowerLeft = expandAabb(wallToAabb({ x1: 72, y1: 288, x2: 72, y2: 480, width: 14 }), radius);
  const upperRight = expandAabb(wallToAabb({ x1: 1128, y1: 54, x2: 1128, y2: 192, width: 14 }), radius);
  const lowerRight = expandAabb(wallToAabb({ x1: 1128, y1: 288, x2: 1128, y2: 480, width: 14 }), radius);
  const bottomLeft = expandAabb(wallToAabb({ x1: 72, y1: 480, x2: 554, y2: 480, width: 14 }), radius);
  const bottomRight = expandAabb(wallToAabb({ x1: 646, y1: 480, x2: 1128, y2: 480, width: 14 }), radius);
  const topGate = expandAabb({ x: 567, y: 40, w: 66, h: 28 }, radius);
  const bottomGate = expandAabb({ x: 567, y: 461, w: 66, h: 28 }, radius);
  const leftGate = expandAabb({ x: 58, y: 205, w: 28, h: 70 }, radius);
  const rightGate = expandAabb({ x: 1114, y: 205, w: 28, h: 70 }, radius);

  for (const [frame, gate] of [
    [topLeft, topGate], [topRight, topGate], [bottomLeft, bottomGate], [bottomRight, bottomGate],
    [upperLeft, leftGate], [lowerLeft, leftGate], [upperRight, rightGate], [lowerRight, rightGate],
  ]) assert.equal(aabbsOverlap(frame, gate), false);
});

test("a horizontal strike on a horizontal wall endpoint flips x without vertical drift", () => {
  const wall = wallToAabb({ x1: 83, y1: 468, x2: 550, y2: 468, width: 14 });
  const ball = { x: 552, y: 468, vx: -390, vy: 0 };
  const hit = resolveAabbCollisions(ball, [wall], 565, 468, radius);
  assert.equal(hit?.axis, "x");
  assert.equal(ball.x, 556);
  assert.equal(ball.y, 468);
  assert.equal(ball.vx, 390);
  assert.equal(ball.vy, 0);
});

test("swept AABB catches a fast endpoint strike instead of tunneling", () => {
  const wall = wallToAabb({ x1: 83, y1: 468, x2: 550, y2: 468, width: 14 });
  const ball = { x: 540, y: 468, vx: -790, vy: 0 };
  const hit = resolveAabbCollisions(ball, [wall], 570, 468, radius);
  assert.equal(hit?.axis, "x");
  assert.equal(ball.x, 556);
  assert.equal(ball.y, 468);
  assert.equal(ball.vx, 790);
});

test("corner impacts flip only the dominant incidence axis", () => {
  const rect = { x: 100, y: 100, w: 40, h: 30 };
  const horizontal = { x: 114, y: 99, vx: 500, vy: 125 };
  const horizontalHit = resolveAabbCollisions(horizontal, [rect], 74, 89, radius);
  assert.equal(horizontalHit?.axis, "x");
  assert.equal(horizontal.vx, -500);
  assert.equal(horizontal.vy, 125);

  const vertical = { x: 99, y: 114, vx: 125, vy: 500 };
  const verticalHit = resolveAabbCollisions(vertical, [rect], 89, 74, radius);
  assert.equal(verticalHit?.axis, "y");
  assert.equal(vertical.vx, 125);
  assert.equal(vertical.vy, -500);
});

test("equal corner incidence uses the fixed vertical tie-break", () => {
  const rect = { x: 100, y: 100, w: 40, h: 30 };
  for (let i = 0; i < 20; i++) {
    const ball = { x: 104, y: 104, vx: 400, vy: 400 };
    const hit = resolveAabbCollisions(ball, [rect], 84, 84, radius);
    assert.equal(hit?.axis, "y");
    assert.equal(ball.vx, 400);
    assert.equal(ball.vy, -400);
  }
});

test("near-equal corner incidence uses the same fixed vertical tie-break", () => {
  const rect = { x: 100, y: 100, w: 40, h: 30 };
  const ball = { x: 104.4, y: 104, vx: 404, vy: 400 };
  const hit = resolveAabbCollisions(ball, [rect], 84.2, 84, radius);
  assert.equal(hit?.axis, "y");
  assert.equal(ball.vx, 404);
  assert.equal(ball.vy, -400);
});

test("an already-overlapping body is fully pushed to a rectangular boundary", () => {
  const rect = { x: 100, y: 100, w: 40, h: 30 };
  const ball = { x: 96, y: 110, vx: 390, vy: 40 };
  const hit = resolveAabbCollisions(ball, [rect], 95, 109, radius);
  assert.equal(hit?.axis, "x");
  assert.equal(ball.x, 94);
  assert.equal(ball.vx, -390);
  const away = resolveAabbCollisions({ ...ball, x: 90 }, [rect], ball.x, ball.y, radius);
  assert.equal(away, null);
});

test("an entrance-edge shot reaches the hard gate without touching its wall neighbor", () => {
  const wall = wallToAabb({ x1: 83, y1: 468, x2: 550, y2: 468, width: 14 });
  const gate = { x: 563, y: 449, w: 74, h: 28 };
  const ball = { x: 558, y: 450, vx: 0, vy: -390 };
  const hit = resolveAabbCollisions(ball, [wall, gate], 558, 490, radius);
  assert.deepEqual(hit?.indexes, [1]);
  assert.equal(hit?.axis, "y");
  assert.equal(ball.vy, 390);
});

test("collisions only ever flip one axis, so they cannot create an axis lock", () => {
  const rect = { x: 200, y: 200, w: 120, h: 40 };
  for (const [vx, vy, px, py, x, y] of [
    [400, 300, 150, 150, 190, 188],
    [-400, 300, 380, 150, 330, 188],
    [400, -300, 150, 300, 190, 262],
    [260, 520, 240, 150, 250, 190],
  ]) {
    const ball = { x, y, vx, vy };
    const before = { vx, vy };
    resolveAabbCollisions(ball, [rect], px, py, radius);
    // 分量大小必须原样保留，只允许符号翻转——这正是"平面碰撞"的定义。
    assert.equal(Math.abs(ball.vx), Math.abs(before.vx));
    assert.equal(Math.abs(ball.vy), Math.abs(before.vy));
  }
});

test("avoidAxisLock keeps the speed but pushes the direction off both axes", () => {
  const floor = Math.sin(MIN_AXIS_ANGLE);
  for (const [vx, vy] of [[0, -390], [0, 390], [790, 0], [-790, 0], [790, 5], [3, -600], [-2, 700], [500, -500]]) {
    const body = { x: 0, y: 0, vx, vy };
    const speed = Math.hypot(vx, vy);
    avoidAxisLock(body);
    assert.ok(Math.abs(Math.hypot(body.vx, body.vy) - speed) < 1e-9, `speed changed for (${vx},${vy})`);
    assert.ok(Math.abs(body.vx) >= floor * speed - 1e-9, `vx too flat for (${vx},${vy}): ${body.vx}`);
    assert.ok(Math.abs(body.vy) >= floor * speed - 1e-9, `vy too flat for (${vx},${vy}): ${body.vy}`);
  }
});

test("avoidAxisLock leaves a healthy direction untouched", () => {
  const body = { x: 0, y: 0, vx: 300, vy: -400 };
  avoidAxisLock(body);
  assert.equal(body.vx, 300);
  assert.equal(body.vy, -400);
});

test("paddle steering is linear in hit position and symmetric", () => {
  const paddleX = 600; const paddleW = 145;
  const angleAt = pos => {
    const body = { x: paddleX + pos * (paddleW / 2), y: 0, vx: 0, vy: 300 };
    paddleBounce(body, paddleX, paddleW);
    return Math.atan2(body.vx, -body.vy); // 偏离垂直的角度，右为正
  };
  // 中心到边缘等距取样，相邻样本的角度差必须一致（线性）。
  const samples = [0.2, 0.4, 0.6, 0.8, 1].map(angleAt);
  const steps = samples.slice(1).map((a, i) => a - samples[i]);
  for (const step of steps) assert.ok(Math.abs(step - steps[0]) < 1e-9, `steering is not linear: ${steps}`);
  assert.ok(Math.abs(angleAt(1) - PADDLE_MAX_ANGLE) < 1e-9, "edge hit should reach the maximum angle");
  assert.ok(Math.abs(angleAt(-0.6) + angleAt(0.6)) < 1e-9, "steering is not symmetric");
  // 越靠中心越垂直。
  assert.ok(angleAt(0.2) < angleAt(0.6) && angleAt(0.6) < angleAt(1));
});

test("a dead-centre paddle hit never returns a perfectly vertical ball", () => {
  const paddleX = 600; const paddleW = 145;
  const body = { x: paddleX, y: 0, vx: 0, vy: 300 };
  paddleBounce(body, paddleX, paddleW);
  assert.ok(body.vy < 0, "ball must leave upward");
  assert.ok(Math.abs(body.vx) > 1, `dead-centre hit produced vx=${body.vx} — the ball would loop forever`);
  assert.ok(Math.abs(body.vx) >= Math.sin(MIN_AXIS_ANGLE) * 390 - 1e-9);
});

test("the paddle's widest angle still clears the anti-lock floor", () => {
  // MIN_AXIS_ANGLE 必须小于挡板最大偏角留下的垂直分量，否则边缘命中会被夹回，
  // 挡板就失去了最大导向角。
  const verticalAtEdge = Math.abs(Math.sin(-Math.PI / 2 + PADDLE_MAX_ANGLE));
  assert.ok(verticalAtEdge > Math.sin(MIN_AXIS_ANGLE), `edge hit ${verticalAtEdge} is clamped by the floor ${Math.sin(MIN_AXIS_ANGLE)}`);
});

test("multi-ball splitting cannot produce an axis-aligned child", () => {
  for (let deg = 0; deg < 360; deg += 3) {
    const a = deg * Math.PI / 180;
    const parent = { vx: Math.cos(a) * 500, vy: Math.sin(a) * 500 };
    for (const delta of [-0.28, 0.28]) {
      const base = Math.atan2(parent.vy, parent.vx);
      const child = { x: 0, y: 0, vx: Math.cos(base + delta) * 500, vy: Math.sin(base + delta) * 500 };
      avoidAxisLock(child, child.vx >= 0 ? 1 : -1);
      assert.ok(Math.abs(child.vx) >= Math.sin(MIN_AXIS_ANGLE) * 500 - 1e-9, `child at ${deg}deg is horizontal-locked`);
      assert.ok(Math.abs(child.vy) >= Math.sin(MIN_AXIS_ANGLE) * 500 - 1e-9, `child at ${deg}deg is vertical-locked`);
    }
  }
});

test("a nudge rotates the ball without changing its speed", () => {
  const body = { x: 0, y: 0, vx: 500, vy: -120 };
  const speed = Math.hypot(body.vx, body.vy);
  rotateVelocity(body, 0.17);
  assert.ok(Math.abs(Math.hypot(body.vx, body.vy) - speed) < 1e-9);
  assert.notEqual(body.vx, 500);
});
