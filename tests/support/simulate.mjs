import { BALL_R, PADDLE_BASE_W, PADDLE_Y, W, makeLevel } from "../../app/levels.ts";
import { avoidAxisLock, paddleBounce, resolveAabbCollisions, rotateVelocity, wallToAabb } from "../../app/physics.ts";

const STUCK_MS = 5000;
const STUCK_RETRY_MS = 2500;

/**
 * 按 RiftGame 的循环逐帧重放一关：同样的 3 个子步、同样的边缘反弹、同样的挡板导向、
 * 同样的碰撞求解，外加一个会瞄准的模拟玩家。
 *
 * 为什么不在浏览器里测：预览标签页不持续重绘，requestAnimationFrame 被节流到几乎不推进，
 * 只有截图强制重绘时才走一帧。浏览器适合看外观，行为得在这里跑。
 */
export function simulate(level, { seconds = 90, nudge = true, gateHp = null, launchAngle = 0.42 } = {}) {
  const { bricks, walls } = makeLevel(level);
  // 搜索最低可行入口耐久时用：把 5 点安全门降到 gateHp，6 点高收益门降到 gateHp + 1。
  if (gateHp !== null) for (const b of bricks) if (b.gate) { const hp = b.maxHp >= 6 ? gateHp + 1 : gateHp; b.hp = hp; b.maxHp = hp; }
  const wallRects = walls.map(wallToAabb);
  const gate = bricks.find(b => b.gate && b.gateSide === "bottom") ?? bricks.find(b => b.gate);
  const startX = gate ? gate.x + gate.w / 2 : W / 2;

  const ball = { x: startX, y: PADDLE_Y - 12, vx: 0, vy: 0, lastBrickAt: 0, nudges: 0 };
  const angle = -Math.PI / 2 + (startX > W / 2 ? -launchAngle : launchAngle);
  ball.vx = Math.cos(angle) * 390; ball.vy = Math.sin(angle) * 390;
  avoidAxisLock(ball, ball.vx >= 0 ? 1 : -1);

  let paddleX = startX;
  let now = 0;
  let lastHit = 0;
  let longestGap = 0;
  let gateHits = 0;
  let firstBrickHit = null;
  let deaths = 0;
  const total = bricks.filter(b => !b.gate).length;

  let activeBricks = bricks.filter(b => b.hp > 0);
  let colliders = [...wallRects, ...activeBricks];
  const rebuild = () => { activeBricks = bricks.filter(b => b.hp > 0); colliders = [...wallRects, ...activeBricks]; };

  // 会瞄准的玩家：挡板不是跟住球心，而是算出"要把球打向目标该用挡板哪个位置接"，
  // 再把挡板挪到那里。只跟球心的话球会一直从挡板正中弹回、近乎垂直上下——那是最差玩家，
  // 用它测出来的空转时间反映的是操作而不是地形。
  const openings = [];   // 已被打开的门，留下的洞
  const nearest = pool => {
    let best = pool[0]; let bestD = Infinity;
    for (const b of pool) {
      const d = Math.hypot(b.x + b.w / 2 - ball.x, b.y + b.h / 2 - PADDLE_Y);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  };
  const aimTarget = () => {
    const live = bricks.filter(b => b.hp > 0);
    if (!live.length) return null;
    const gates = live.filter(b => b.gate);
    if (gates.length) return nearest(gates);
    // 门开了不等于进得去。球还在洞外面时要先瞄洞，不能直接照直线瞄砖——
    // 那条线会穿过底面围栏，球永远打不进去。这是真人一定会做、而朴素模型不会做的事。
    if (openings.length) {
      const hole = nearest(openings);
      const inside = Math.abs(ball.y - (hole.y + hole.h / 2)) < 40
        || (hole.gateSide === "bottom" && ball.y < hole.y)
        || (hole.gateSide === "top" && ball.y > hole.y);
      if (!inside) return hole;
    }
    return nearest(live);
  };

  const frames = Math.round(seconds * 60);
  for (let f = 0; f < frames; f++) {
    const dt = 1 / 60; now += dt * 1000;
    let desiredX = ball.x;
    const target = aimTarget();
    if (target && ball.vy > 0) {
      const angle = Math.atan2(target.y + target.h / 2 - PADDLE_Y, target.x + target.w / 2 - ball.x);
      const pos = Math.max(-1, Math.min(1, (angle + Math.PI / 2) / 1.34));
      desiredX = ball.x - pos * (PADDLE_BASE_W / 2);
    }
    paddleX += (Math.max(PADDLE_BASE_W / 2 + 12, Math.min(W - PADDLE_BASE_W / 2 - 12, desiredX)) - paddleX) * Math.min(1, dt * 18);

    const sdt = dt / 3;
    for (let step = 0; step < 3; step++) {
      const prevX = ball.x; const prevY = ball.y;
      ball.x += ball.vx * sdt; ball.y += ball.vy * sdt;
      if (ball.x < BALL_R + 8) { ball.x = BALL_R + 8; ball.vx = Math.abs(ball.vx); }
      if (ball.x > W - BALL_R - 8) { ball.x = W - BALL_R - 8; ball.vx = -Math.abs(ball.vx); }
      if (ball.y < BALL_R + 8) { ball.y = BALL_R + 8; ball.vy = Math.abs(ball.vy); }
      if (ball.vy > 0 && ball.y + BALL_R >= PADDLE_Y && ball.y - BALL_R <= PADDLE_Y + 15
        && ball.x > paddleX - PADDLE_BASE_W / 2 - BALL_R && ball.x < paddleX + PADDLE_BASE_W / 2 + BALL_R) {
        ball.y = PADDLE_Y - BALL_R; paddleBounce(ball, paddleX, PADDLE_BASE_W);
      }
      const hit = resolveAabbCollisions(ball, colliders, prevX, prevY, BALL_R);
      if (hit) {
        const brickHit = hit.indexes.find(i => i >= wallRects.length);
        if (brickHit !== undefined) {
          const brick = activeBricks[brickHit - wallRects.length];
          brick.hp--;
          const speed = Math.hypot(ball.vx, ball.vy);
          const next = Math.min(790, speed * (brick.inner ? 1.014 : 1.007));
          ball.vx = ball.vx / speed * next; ball.vy = ball.vy / speed * next;
          longestGap = Math.max(longestGap, now - lastHit);
          lastHit = now; ball.lastBrickAt = now; ball.nudges = 0;
          if (brick.gate) { gateHits++; if (brick.hp <= 0) openings.push({ x: brick.x, y: brick.y, w: brick.w, h: brick.h, gateSide: brick.gateSide }); }
          else if (firstBrickHit === null) firstBrickHit = now;
          if (brick.hp <= 0) rebuild();
        }
      }
    }

    if (nudge) {
      if (!ball.lastBrickAt) ball.lastBrickAt = now;
      else if (now - ball.lastBrickAt >= STUCK_MS) {
        rotateVelocity(ball, (ball.nudges % 2 ? -1 : 1) * 0.17);
        avoidAxisLock(ball, ball.vx >= 0 ? 1 : -1);
        ball.nudges++;
        ball.lastBrickAt = now - STUCK_MS + STUCK_RETRY_MS;
      }
    }

    if (ball.y > 750 + 30) {
      deaths++;
      ball.x = paddleX; ball.y = PADDLE_Y - 12;
      const a = -Math.PI / 2 + (ball.x > W / 2 ? -launchAngle : launchAngle);
      ball.vx = Math.cos(a) * 390; ball.vy = Math.sin(a) * 390;
      avoidAxisLock(ball, ball.vx >= 0 ? 1 : -1);
      ball.lastBrickAt = now;
    }
    if (!bricks.some(b => b.hp > 0)) break;
  }

  const left = bricks.filter(b => !b.gate && b.hp > 0).length;
  longestGap = Math.max(longestGap, now - lastHit);
  return { level, total, cleared: total - left, left, longestGapS: longestGap / 1000, deaths, gateHits, firstBrickHitS: firstBrickHit === null ? null : firstBrickHit / 1000, secondsRun: now / 1000 };
}

