import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the playable Rift shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /<title>裂隙 — 霓虹打砖块<\/title>/i);
  assert.match(html, /裂隙打砖块游戏画布/);
  assert.match(html, /选择起始层级/);
  assert.match(html, /选择起始关卡/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|SkeletonPreview/);
});

test("keeps core game rules in the shipped client", async () => {
  const source = await readFile(new URL("../app/RiftGame.tsx", import.meta.url), "utf8");
  assert.match(source, /const MAX_BALLS = 27/);
  assert.match(source, /const TOTAL_LEVELS = 39/);
  assert.match(source, /const STUCK_MS = \d+/);
  assert.doesNotMatch(source, /slow|缓速/);
  assert.match(source, /level: 1, lives: 3/);
  assert.match(source, /g\.lives--/);
  assert.match(source, /g\.balls\.push\(\.\.\.additions\)/);
  assert.match(source, /g\.level\+\+/);
  assert.match(source, /const showPhaseCard = hud\.phase !== "playing" && \(hud\.phase !== "ready" \|\| hud\.canSelectLevel\)/);
  assert.match(source, /if \(ev\.button === 0\) launchOrFire\(\)/);
  assert.match(source, /const reinforced = b\.maxHp > 1/);
  assert.match(source, /canvas\.dataset\.reinforced/);
  // 发光必须走离屏缓存：shadowBlur 是逐次绘制的高斯模糊，逐帧对上百块砖做模糊会把 CPU 烧穿。
  assert.match(source, /const spriteCache = new Map<string, HTMLCanvasElement>\(\)/);
  assert.match(source, /ctx\.drawImage\(brickSprite\(b\), b\.x - BRICK_PAD, b\.y - BRICK_PAD\)/);
  assert.match(source, /ctx\.drawImage\(backgroundLayer\(g\.level\), -20, -20\)/);
  assert.match(source, /ctx\.drawImage\(wallsLayer\(g\.walls\), 0, 0\)/);
  assert.match(source, /ctx\.drawImage\(glowingBall\(\), ball\.x - 24, ball\.y - 24\)/);
  assert.match(source, /spriteCache\.clear\(\); bgLayer = null; wallLayer = null;/);
  // 每帧仍然带阴影的只剩三处：入口硬砖（每关 2–6 块）、挡板（1 块）、激光子弹（0–2 发）。
  // 普通砖、球、道具、背景、围栏都必须走缓存，否则又会回到每帧几百次模糊。
  const perFrame = source.slice(source.indexOf("function drawGame"));
  assert.equal((perFrame.match(/shadowBlur = (?!0)/g) ?? []).length, 3, "drawGame blurs more than the gate bricks, paddle and bullets each frame");
  assert.match(source, /rotateVelocity\(ball, \(ball\.nudges % 2 \? -1 : 1\) \* \.17\)/);
  assert.match(source, /resolveAabbCollisions\(ball, colliders, prevX, prevY, BALL_R\)/);
  assert.match(source, /ctx\.lineCap = "butt"/);
  assert.doesNotMatch(source, /circleWall|circleRect|lineCap = "round"/);
  assert.doesNotMatch(source, /ball\.vx -= 2 \* dot|ball\.vy -= 2 \* dot/);
  assert.match(source, /Array\.from\(\{ length: TOTAL_LEVELS \}/);
  assert.match(source, /let colliders: Aabb\[\] = \[\.\.\.wallRects, \.\.\.activeBricks\]/);
  // 碰撞体不再逐球重建，只在砖块被摧毁后刷新。
  assert.match(source, /if \(brick\.hp <= 0\) \{ activeBricks = g\.bricks\.filter/);
  assert.match(source, /g\.level >= TOTAL_LEVELS/);
  assert.match(source, /canvas\.dataset\.gates/);

  // 发球必须是斜的，不能垂直上抛。
  assert.doesNotMatch(source, /g\.balls\[0\]\.vx = 0; g\.balls\[0\]\.vy = -390/);
  assert.match(source, /g\.balls\[0\]\.vx = Math\.cos\(angle\) \* 390/);
  const launchAngle = Number(source.match(/const LAUNCH_ANGLE = (\.?\d+(?:\.\d+)?)/)?.[1]);
  assert.ok(launchAngle > 0.2 && launchAngle < 0.9, `launch angle ${launchAngle} is not a usable diagonal`);
  const vx = Math.abs(Math.cos(-Math.PI / 2 + launchAngle) * 390);
  const vy = Math.abs(Math.sin(-Math.PI / 2 + launchAngle) * 390);
  assert.ok(vx > 90, `launch is nearly vertical: vx ${vx.toFixed(0)}`);
  assert.ok(vy > vx, `launch is too flat: vy ${vy.toFixed(0)} should still dominate vx ${vx.toFixed(0)}`);

  // 不同砖块要有不同音效：普通 / 2 点 / 3 点 / 入口，碎裂与受击各一套。
  for (const tone of ["break", "shatter", "collapse", "crack", "anchor", "hard", "cue"]) {
    assert.match(source, new RegExp(`\\b${tone}: \\[`), `tone ${tone} is missing from TONE_TABLE`);
  }
  assert.match(source, /playTone\(brick\.maxHp >= 3 \? "collapse" : brick\.maxHp === 2 \? "shatter" : "break", brickPitch\(brick\)\)/);
  assert.match(source, /playTone\(brick\.maxHp >= 3 \? "anchor" : "crack", brickPitch\(brick\)\)/);
  assert.match(source, /if \(brick\.gate\) playTone\("hard"\)/);
  const frequencies = [...source.matchAll(/^\s+(\w+): \[(\d+), /gm)].map(match => [match[1], Number(match[2])]);
  const brickTones = frequencies.filter(([name]) => ["break", "shatter", "collapse", "crack", "anchor", "hard"].includes(name));
  assert.equal(brickTones.length, 6);
  assert.equal(new Set(brickTones.map(([, hz]) => hz)).size, 6, "two brick tones share a base frequency — they will sound the same");
  // 雪崩阶段的发声要有预算，否则几十个振荡器会同时堆起来。
  assert.match(source, /const TONE_BUDGET_PER_FRAME = \d+/);
  assert.match(source, /resetToneBudget\(\);/);
  await assert.rejects(access(new URL("../app/_sites-preview", import.meta.url)));
  assert.ok(root);
});

test("keeps the level data module authoritative for terrain", async () => {
  const source = await readFile(new URL("../app/levels.ts", import.meta.url), "utf8");
  assert.match(source, /export function addBrickMask/);
  assert.match(source, /export function makeLevel/);
  assert.match(source, /export type PowerType = "wide" \| "multi" \| "laser"/);
  assert.match(source, /export const W = 1200/);
  assert.match(source, /export const H = 750/);
  assert.match(source, /export const PADDLE_Y = 696/);
  for (const side of ["bottom", "left", "right", "top"]) assert.match(source, new RegExp(`gateSide: "${side}"`));
  for (let level = 1; level <= 39; level++) assert.match(source, new RegExp(`level === ${level}`));
  assert.match(source, /throw new RangeError/);
});

test("each level keeps the entrance layout its design calls for", async () => {
  const { makeLevel } = await import(new URL("../app/levels.ts", import.meta.url).href);
  const gatesOf = level => makeLevel(level).bricks.filter(brick => brick.gate);
  const sidesOf = level => gatesOf(level).map(gate => gate.gateSide).sort();

  // 第 6 关是单门螺旋腔，只能有一个底门。
  assert.deepEqual(sidesOf(6), ["bottom"]);
  // 第 8 关六向十字与第 9 关双层核心环各有六个入口。
  assert.equal(gatesOf(8).length, 6);
  assert.equal(gatesOf(9).length, 6);
  // 第 10 关起默认是 5 点安全入口 + 6 点高收益入口；下调表里的关卡例外（见 levels.ts）。
  const lowered = { 14: [4, 5], 17: [2, 3], 28: [3, 4], 36: [2, 3], 39: [2, 3] };
  for (const level of [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39]) {
    const hp = gatesOf(level).map(gate => gate.maxHp);
    const [safe, prize] = lowered[level] ?? [5, 6];
    assert.ok(hp.includes(safe), `level ${level} has no ${safe}-hp safe entrance`);
    assert.ok(hp.includes(prize), `level ${level} has no ${prize}-hp high-value entrance`);
    assert.ok(hp.every(value => value >= safe && value <= prize), `level ${level} entrance hp outside ${safe}-${prize}: ${hp}`);
  }
  assert.deepEqual(sidesOf(18), ["bottom", "left", "right", "top"]);
});
