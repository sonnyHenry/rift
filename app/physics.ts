export type Aabb = { x: number; y: number; w: number; h: number };
export type WallSegment = { x1: number; y1: number; x2: number; y2: number; width: number };
export type MovingBody = { x: number; y: number; vx: number; vy: number };
export type CollisionAxis = "x" | "y";

type SweepHit = {
  time: number;
  axis: CollisionAxis;
  side: -1 | 1;
  boundary: number;
};

export type CollisionResult = SweepHit & { indexes: number[] };

const EPSILON = 1e-7;
const TIME_TIE_EPSILON = 1e-5;
const INCIDENCE_TIE_RATIO = 0.02;

/**
 * 速度方向必须离水平轴和垂直轴都至少这么远（弧度）。
 *
 * 碰撞本身只翻转一个轴、不改变分量大小，所以它永远不会"制造"出轴向速度——
 * 轴向只能诞生在设定方向的地方（发球、挡板反弹、多球分裂）。只要在那三处守住这条下限，
 * 之后的任意多次碰撞都保持安全，不需要每帧检查。
 *
 * 上限由 PADDLE_MAX_ANGLE 决定：挡板边缘命中时垂直分量是 sin(0.2306)≈0.229，
 * 所以这个值必须小于 0.2306，否则边缘命中会被夹回来，挡板就失去最大角度了。
 */
export const MIN_AXIS_ANGLE = 0.2;
/** 挡板导向的最大偏角（弧度）。中心命中近似垂直，边缘命中偏离垂直 1.34（约 77°）。 */
export const PADDLE_MAX_ANGLE = 1.34;

/** 把速度推离水平/垂直轴，速度大小不变。preferX 决定 vx 恰好为零时朝哪边偏。 */
export function avoidAxisLock(body: MovingBody, preferX = 1) {
  const speed = Math.hypot(body.vx, body.vy);
  if (!speed) return;
  const floor = Math.sin(MIN_AXIS_ANGLE) * speed;
  const signX = body.vx > 0 ? 1 : body.vx < 0 ? -1 : (preferX >= 0 ? 1 : -1);
  const signY = body.vy > 0 ? 1 : body.vy < 0 ? -1 : -1;
  let ax = Math.abs(body.vx); let ay = Math.abs(body.vy);
  const rest = Math.sqrt(Math.max(0, speed * speed - floor * floor));
  if (ax < floor) { ax = floor; ay = rest; }
  else if (ay < floor) { ay = floor; ax = rest; }
  body.vx = signX * ax; body.vy = signY * ay;
}

/** 绕原点旋转速度方向，大小不变。 */
export function rotateVelocity(body: MovingBody, radians: number) {
  const speed = Math.hypot(body.vx, body.vy);
  if (!speed) return;
  const angle = Math.atan2(body.vy, body.vx) + radians;
  body.vx = Math.cos(angle) * speed; body.vy = Math.sin(angle) * speed;
}

/**
 * 挡板导向：出射角随命中位置**线性**变化，中心近似垂直、边缘最大偏角。
 * 正中命中时 cos(-π/2) 精确为 0，球会笔直上下往返、每次都落回同一点，形成死循环；
 * 所以最后必须过一次 avoidAxisLock()。
 */
export function paddleBounce(body: MovingBody, paddleX: number, paddleW: number, minSpeed = 390) {
  const incomingX = body.vx >= 0 ? 1 : -1;
  const offset = (body.x - paddleX) / (paddleW / 2);
  const pos = Math.max(-1, Math.min(1, offset));
  const speed = Math.max(minSpeed, Math.hypot(body.vx, body.vy));
  const angle = -Math.PI / 2 + pos * PADDLE_MAX_ANGLE;
  body.vx = Math.cos(angle) * speed; body.vy = Math.sin(angle) * speed;
  avoidAxisLock(body, pos === 0 ? incomingX : (pos > 0 ? 1 : -1));
}

/** A wall is a plain axis-aligned rectangle. Its endpoints never grow round caps. */
export function wallToAabb(wall: WallSegment): Aabb {
  const horizontal = Math.abs(wall.x2 - wall.x1) >= Math.abs(wall.y2 - wall.y1);
  if (horizontal) {
    return {
      x: Math.min(wall.x1, wall.x2),
      y: Math.min(wall.y1, wall.y2) - wall.width / 2,
      w: Math.abs(wall.x2 - wall.x1),
      h: wall.width,
    };
  }
  return {
    x: Math.min(wall.x1, wall.x2) - wall.width / 2,
    y: Math.min(wall.y1, wall.y2),
    w: wall.width,
    h: Math.abs(wall.y2 - wall.y1),
  };
}

export function expandAabb(rect: Aabb, radius: number): Aabb {
  return { x: rect.x - radius, y: rect.y - radius, w: rect.w + radius * 2, h: rect.h + radius * 2 };
}

export function aabbsOverlap(a: Aabb, b: Aabb) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function chooseCornerAxis(dx: number, dy: number): CollisionAxis {
  const xAmount = Math.abs(dx); const yAmount = Math.abs(dy);
  // A vertical bounce is the fixed tie-break for equal or numerically near-equal incidence.
  if (Math.abs(xAmount - yAmount) <= Math.max(xAmount, yAmount) * INCIDENCE_TIE_RATIO + EPSILON) return "y";
  return xAmount > yAmount ? "x" : "y";
}

function sweepPointAabb(prevX: number, prevY: number, nextX: number, nextY: number, rect: Aabb): SweepHit | null {
  const dx = nextX - prevX; const dy = nextY - prevY;
  if (Math.abs(dx) <= EPSILON && Math.abs(dy) <= EPSILON) return null;

  const minX = rect.x; const maxX = rect.x + rect.w;
  const minY = rect.y; const maxY = rect.y + rect.h;
  const startsStrictlyInside = prevX > minX + EPSILON && prevX < maxX - EPSILON && prevY > minY + EPSILON && prevY < maxY - EPSILON;

  if (startsStrictlyInside) {
    const endsInside = nextX > minX && nextX < maxX && nextY > minY && nextY < maxY;
    if (!endsInside) return null;
    const left = nextX - minX; const right = maxX - nextX; const top = nextY - minY; const bottom = maxY - nextY;
    const xPenetration = Math.min(left, right); const yPenetration = Math.min(top, bottom);
    const axis = Math.abs(xPenetration - yPenetration) <= EPSILON ? chooseCornerAxis(dx, dy) : xPenetration < yPenetration ? "x" : "y";
    const side = axis === "x" ? (left <= right ? -1 : 1) : (top <= bottom ? -1 : 1);
    const boundary = axis === "x" ? (side < 0 ? minX : maxX) : (side < 0 ? minY : maxY);
    return { time: 0, axis, side, boundary };
  }

  let nearX = Number.NEGATIVE_INFINITY; let farX = Number.POSITIVE_INFINITY; let sideX: -1 | 1 = -1;
  if (Math.abs(dx) <= EPSILON) {
    if (prevX < minX || prevX > maxX) return null;
  } else if (dx > 0) {
    nearX = (minX - prevX) / dx; farX = (maxX - prevX) / dx; sideX = -1;
  } else {
    nearX = (maxX - prevX) / dx; farX = (minX - prevX) / dx; sideX = 1;
  }

  let nearY = Number.NEGATIVE_INFINITY; let farY = Number.POSITIVE_INFINITY; let sideY: -1 | 1 = -1;
  if (Math.abs(dy) <= EPSILON) {
    if (prevY < minY || prevY > maxY) return null;
  } else if (dy > 0) {
    nearY = (minY - prevY) / dy; farY = (maxY - prevY) / dy; sideY = -1;
  } else {
    nearY = (maxY - prevY) / dy; farY = (minY - prevY) / dy; sideY = 1;
  }

  const entry = Math.max(nearX, nearY); const exit = Math.min(farX, farY);
  if (entry > exit + EPSILON || exit < -EPSILON || entry < -EPSILON || entry > 1 + EPSILON) return null;

  let axis: CollisionAxis;
  if (Math.abs(nearX - nearY) <= TIME_TIE_EPSILON) axis = chooseCornerAxis(dx, dy);
  else axis = nearX > nearY ? "x" : "y";
  const side = axis === "x" ? sideX : sideY;
  const boundary = axis === "x" ? (side < 0 ? minX : maxX) : (side < 0 ? minY : maxY);
  return { time: Math.max(0, Math.min(1, entry)), axis, side, boundary };
}

/**
 * Resolves the earliest collision against a set of rectangular solids.
 * One deterministic axis is reflected, including at exact corners and shared joints.
 */
export function resolveAabbCollisions(body: MovingBody, rects: Aabb[], prevX: number, prevY: number, radius: number): CollisionResult | null {
  const nextX = body.x; const nextY = body.y;
  const hits: Array<SweepHit & { index: number }> = [];
  for (let index = 0; index < rects.length; index++) {
    const hit = sweepPointAabb(prevX, prevY, nextX, nextY, expandAabb(rects[index], radius));
    if (hit) hits.push({ ...hit, index });
  }
  if (!hits.length) return null;

  const firstTime = Math.min(...hits.map(hit => hit.time));
  const firstHits = hits.filter(hit => Math.abs(hit.time - firstTime) <= EPSILON);
  const candidateAxes = new Set(firstHits.map(hit => hit.axis));
  const axis = candidateAxes.size > 1 ? chooseCornerAxis(nextX - prevX, nextY - prevY) : firstHits[0].axis;
  const chosen = firstHits.find(hit => hit.axis === axis) ?? firstHits[0];
  const hitX = prevX + (nextX - prevX) * firstTime; const hitY = prevY + (nextY - prevY) * firstTime;

  body.x = hitX; body.y = hitY;
  if (axis === "x") { body.x = chosen.boundary; body.vx = chosen.side < 0 ? -Math.abs(body.vx) : Math.abs(body.vx); }
  else { body.y = chosen.boundary; body.vy = chosen.side < 0 ? -Math.abs(body.vy) : Math.abs(body.vy); }

  return { time: firstTime, axis, side: chosen.side, boundary: chosen.boundary, indexes: firstHits.map(hit => hit.index) };
}
