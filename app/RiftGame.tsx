"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { avoidAxisLock, paddleBounce, resolveAabbCollisions, rotateVelocity, wallToAabb, type Aabb } from "./physics";
import { W, H, PADDLE_Y, BALL_R, PADDLE_BASE_W, PADDLE_WIDE_W, makeLevel, type Brick, type GateSide, type PowerType, type Wall } from "./levels";

const MAX_BALLS = 27;
/** 超过这么久没打碎任何砖，就认为这颗球卡住了，轻轻偏一下方向。 */
const STUCK_MS = 5000;
const STUCK_RETRY_MS = 2500;
/** 发球角度（偏离垂直的弧度）。0.42 相当于打在挡板中心外侧 31% 的位置，和挡板导向手感一致。 */
const LAUNCH_ANGLE = .42;
const TOTAL_LEVELS = 39;

type Phase = "ready" | "playing" | "between" | "won" | "gameover";
type Ball = { x: number; y: number; vx: number; vy: number; trail: { x: number; y: number }[]; lastBrickAt: number; nudges: number };
type Drop = { x: number; y: number; vy: number; type: PowerType; spin: number };
type Bullet = { x: number; y: number };
type Particle = { x: number; y: number; vx: number; vy: number; life: number; hue: number; size: number };
type Floating = { x: number; y: number; text: string; life: number; color: string };
type Game = {
  level: number; lives: number; score: number; combo: number; phase: Phase;
  paddleX: number; paddleW: number; balls: Ball[]; bricks: Brick[]; walls: Wall[];
  drops: Drop[]; bullets: Bullet[]; particles: Particle[]; floating: Floating[];
  wideUntil: number; laserUntil: number; lastShot: number;
  elapsed: number; lastTime: number; transitionAt: number; shake: number; flash: number;
  pointerX: number; keyLeft: boolean; keyRight: boolean; gateBroken: boolean; canSelectLevel: boolean;
};

const powerMeta: Record<PowerType, { glyph: string; label: string; color: string }> = {
  wide: { glyph: "↔", label: "扩展", color: "#2fffe7" },
  multi: { glyph: "×3", label: "多球", color: "#ff5bdd" },
  laser: { glyph: "Ⅱ", label: "激光", color: "#ffcf4b" },
};

function clamp(v: number, min: number, max: number) { return Math.max(min, Math.min(max, v)); }
function speed(ball: Ball) { return Math.hypot(ball.vx, ball.vy); }
function setSpeed(ball: Ball, next: number) {
  const current = speed(ball) || 1;
  ball.vx = (ball.vx / current) * next;
  ball.vy = (ball.vy / current) * next;
}


function initialGame(level = 1): Game {
  const built = makeLevel(level); const firstBottomGate = built.bricks.find(brick => brick.gateSide === "bottom"); const startX = firstBottomGate ? firstBottomGate.x + firstBottomGate.w / 2 : W / 2;
  return {
    level, lives: 3, score: 0, combo: 0, phase: "ready", paddleX: startX,
    paddleW: PADDLE_BASE_W, balls: [{ x: startX, y: PADDLE_Y - 12, vx: 0, vy: 0, trail: [], lastBrickAt: 0, nudges: 0 }],
    bricks: built.bricks, walls: built.walls, drops: [], bullets: [], particles: [], floating: [],
    wideUntil: 0, laserUntil: 0, lastShot: 0, elapsed: 0, lastTime: 0,
    transitionAt: 0, shake: 0, flash: 0, pointerX: startX, keyLeft: false, keyRight: false, gateBroken: false, canSelectLevel: true,
  };
}

function spawnParticles(g: Game, x: number, y: number, hue: number, count = 12) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2; const s = 60 + Math.random() * 190;
    g.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: .35 + Math.random() * .4, hue, size: 1 + Math.random() * 3 });
  }
}

// 音色表：频率 / 时长 / 波形 / 音量。砖块相关的音色按"耐久层级"排列——
// 普通砖清脆，2 点强化砖厚一档，3 点核心锚点更闷更长，入口硬砖最重。
// 这样玩家不看数字也能听出这块砖是什么、碎没碎。
const TONE_TABLE = {
  hit: [260, .035, "square", .045],           // 围栏 / 挡板反弹
  break: [430, .07, "triangle", .05],         // 普通砖碎裂
  crack: [200, .065, "sawtooth", .05],        // 2 点强化砖受击（未碎）
  shatter: [300, .11, "square", .055],        // 2 点强化砖碎裂
  anchor: [148, .08, "sawtooth", .055],       // 3 点核心锚点受击（未碎）
  collapse: [205, .17, "sawtooth", .06],      // 3 点核心锚点碎裂
  hard: [105, .09, "sawtooth", .05],          // 入口硬砖受击
  clear: [520, .5, "triangle", .045],         // 入口开启 / 通关
  cue: [700, .22, "sine", .04],               // 打到必掉多球的核心时的预告音
  power: [620, .18, "sine", .045],
  laser: [840, .055, "square", .045],
  lose: [150, .35, "sawtooth", .045],
} as const;
type Tone = keyof typeof TONE_TABLE;
/** 优先音效永远发声；其余在雪崩阶段受每帧预算限制，避免糊成一片噪音也避免堆积振荡器。 */
const PRIORITY_TONES = new Set<Tone>(["clear", "power", "lose", "cue", "laser"]);
const TONE_BUDGET_PER_FRAME = 7;
let toneBudget = TONE_BUDGET_PER_FRAME;

function resetToneBudget() { toneBudget = TONE_BUDGET_PER_FRAME; }

function playTone(kind: Tone, pitch = 1) {
  if (typeof window === "undefined") return;
  if (!PRIORITY_TONES.has(kind)) { if (toneBudget <= 0) return; toneBudget--; }
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = audioContext.current || (audioContext.current = new AudioCtx());
  const osc = ctx.createOscillator(); const gain = ctx.createGain();
  const now = ctx.currentTime;
  const [base, duration, wave, volume] = TONE_TABLE[kind];
  const freq = base * pitch;
  osc.type = wave; osc.frequency.setValueAtTime(freq, now);
  osc.frequency.exponentialRampToValueAtTime(kind === "clear" || kind === "cue" ? freq * 2 : Math.max(50, freq * .72), now + duration);
  gain.gain.setValueAtTime(volume, now); gain.gain.exponentialRampToValueAtTime(.001, now + duration);
  osc.connect(gain).connect(ctx.destination); osc.start(now); osc.stop(now + duration);
}

// 同一层级的砖再按高度取五声音阶：越高的砖音越高，雪崩时听起来像琶音而不是机枪。
const PENTATONIC = [1, 1.125, 1.25, 1.5, 1.6875, 2];
function brickPitch(brick: Brick) {
  const height = clamp(1 - (brick.y - 40) / 440, 0, 1);
  return PENTATONIC[Math.min(PENTATONIC.length - 1, Math.floor(height * PENTATONIC.length))];
}

const audioContext: { current: AudioContext | null } = { current: null };
const subscribeToQaMode = () => () => {};
const readQaMode = () => new URLSearchParams(window.location.search).get("qa") === "entries";

function damageBrick(g: Game, brick: Brick, source: "ball" | "laser") {
  brick.hp--;
  g.combo++;
  const destroyed = brick.hp <= 0;
  g.score += destroyed ? 100 * Math.min(10, 1 + Math.floor(g.combo / 5)) : 25;
  spawnParticles(g, brick.x + brick.w / 2, brick.y + brick.h / 2, brick.hue, destroyed ? 18 : 7);
  if (destroyed) {
    if (brick.gate) {
      const labels: Record<GateSide, string> = { bottom: "下方", left: "左侧", right: "右侧", top: "顶部" };
      g.gateBroken = true; g.flash = 1; g.shake = 9; playTone("clear");
      g.floating.push({ x: brick.x + brick.w / 2, y: brick.y + brick.h / 2, text: `${labels[brick.gateSide || "bottom"]}裂隙已开启`, life: 1.4, color: "#ff5bdd" });
    }
    else playTone(brick.maxHp >= 3 ? "collapse" : brick.maxHp === 2 ? "shatter" : "break", brickPitch(brick));
    if (brick.drop === "multi") playTone("cue");
    const randomPowers: PowerType[] = ["wide", "multi", "laser"];
    const drop = brick.drop || (Math.random() < (brick.inner ? .25 : .16) ? randomPowers[Math.floor(Math.random() * randomPowers.length)] : undefined);
    if (drop) g.drops.push({ x: brick.x + brick.w / 2, y: brick.y + brick.h / 2, vy: 126, type: drop, spin: 0 });
  } else {
    const reinforced = brick.maxHp > 1;
    if (brick.gate) playTone("hard");
    else playTone(brick.maxHp >= 3 ? "anchor" : "crack", brickPitch(brick));
    g.shake = brick.gate ? 4 : reinforced ? 2.5 : 1;
  }
  g.floating.push({ x: brick.x + brick.w / 2, y: brick.y, text: destroyed ? `+${100 * Math.min(10, 1 + Math.floor(g.combo / 5))}` : `${brick.hp}/${brick.maxHp}`, life: .7, color: brick.gate ? "#ff5bdd" : "#a6fff5" });
  if (source === "laser" && !destroyed) g.flash = Math.max(g.flash, .18);
}

function resetServe(g: Game) {
  g.phase = "ready"; g.paddleW = PADDLE_BASE_W; g.wideUntil = g.laserUntil = 0;
  g.drops = []; g.bullets = []; g.combo = 0;
  g.balls = [{ x: g.paddleX, y: PADDLE_Y - 12, vx: 0, vy: 0, trail: [], lastBrickAt: 0, nudges: 0 }];
}

function applyPower(g: Game, type: PowerType, now: number) {
  playTone("power");
  const meta = powerMeta[type]; g.floating.push({ x: g.paddleX, y: PADDLE_Y - 22, text: meta.label, life: 1.1, color: meta.color });
  if (type === "wide") { g.wideUntil = Math.max(g.wideUntil, now) + 12000; g.paddleW = PADDLE_WIDE_W; }
  if (type === "laser") g.laserUntil = Math.max(g.laserUntil, now) + 11000;
  if (type === "multi" && g.balls.length < MAX_BALLS) {
    const original = [...g.balls]; const additions: Ball[] = [];
    for (const ball of original) {
      if (g.balls.length + additions.length >= MAX_BALLS) break;
      const s = speed(ball); const base = Math.atan2(ball.vy, ball.vx);
      for (const delta of [-.28, .28]) {
        if (g.balls.length + additions.length >= MAX_BALLS) break;
        // 母球接近水平时，旋转 0.28 可能正好把子球送成水平，必须再推离轴向。
        const child: Ball = { x: ball.x, y: ball.y, vx: Math.cos(base + delta) * s, vy: Math.sin(base + delta) * s, trail: [], lastBrickAt: now, nudges: 0 };
        avoidAxisLock(child, child.vx >= 0 ? 1 : -1);
        additions.push(child);
      }
    }
    g.balls.push(...additions);
  }
}

function drawWall(ctx: CanvasRenderingContext2D, w: Wall) {
  ctx.save(); ctx.lineCap = "butt";
  ctx.strokeStyle = "rgba(8,14,27,.92)"; ctx.lineWidth = w.width + 7; ctx.beginPath(); ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); ctx.stroke();
  ctx.strokeStyle = "#60728f"; ctx.lineWidth = w.width; ctx.beginPath(); ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); ctx.stroke();
  ctx.strokeStyle = "rgba(203,226,255,.65)"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); ctx.stroke();
  ctx.restore();
}

// —— 绘制缓存 ——
// Canvas 2D 的 shadowBlur 是逐次绘制的高斯模糊，通常走 CPU。此前每帧要对约 120 块砖
// 各做 3 次带阴影的绘制（约 400 次/帧、24000 次/秒），这才是风扇狂转的原因，
// 而不是碰撞计算（27 球满场也只占每帧预算的 1%）。
// 解决办法是把发光烘焙进离屏画布：静态的背景与围栏各缓存一层，砖块和球按外观缓存精灵，
// 每帧只做 drawImage。像素结果与逐帧模糊一致。
const BRICK_PAD = 26;
const spriteCache = new Map<string, HTMLCanvasElement>();
const dropSprites = new Map<PowerType, HTMLCanvasElement>();
let layerLevel = -1;
let bgLayer: HTMLCanvasElement | null = null;
let wallLayer: HTMLCanvasElement | null = null;
let ballSprite: HTMLCanvasElement | null = null;

function offscreen(w: number, h: number) {
  const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h; return canvas;
}

/** 普通砖与强化砖的本体。gate 入口砖不走缓存：每关只有 2–6 块，且标签画在砖体之外。 */
function paintBrickBody(ctx: CanvasRenderingContext2D, b: Brick, x: number, y: number) {
  const ratio = b.hp / b.maxHp; const reinforced = b.maxHp > 1;
  ctx.shadowBlur = reinforced ? 18 : 13; ctx.shadowColor = reinforced ? `hsl(${b.hue} 100% 72%)` : `hsl(${b.hue} 95% 62%)`;
  ctx.fillStyle = reinforced ? `hsl(${b.hue} 74% ${34 + ratio * 18}%)` : `hsl(${b.hue} 84% 54%)`;
  ctx.fillRect(x, y, b.w, b.h);
  ctx.fillStyle = "rgba(255,255,255,.34)"; ctx.fillRect(x + 2, y + 2, b.w - 4, 3);
  ctx.strokeStyle = reinforced ? "rgba(224,255,252,.95)" : "rgba(255,255,255,.65)"; ctx.lineWidth = reinforced ? 2 : 1; ctx.strokeRect(x + 1, y + 1, b.w - 2, b.h - 2);
  if (reinforced) {
    ctx.shadowBlur = 0;
    ctx.strokeStyle = `hsla(${b.hue} 100% 82% / .72)`; ctx.lineWidth = 1; ctx.strokeRect(x + 4.5, y + 5.5, b.w - 9, b.h - 10);
    const cracks = b.maxHp - b.hp; ctx.strokeStyle = "rgba(255,255,255,.82)";
    for (let i = 0; i < cracks; i++) {
      const sx = x + b.w * (.38 + i * .2); ctx.beginPath(); ctx.moveTo(sx, y + 3); ctx.lineTo(sx - 5, y + b.h * .52); ctx.lineTo(sx + 4, y + b.h - 3); ctx.stroke();
    }
    ctx.fillStyle = "rgba(1,8,20,.82)"; ctx.font = "850 10px ui-monospace"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(b.drop ? `${b.hp} ${powerMeta[b.drop].glyph}` : String(b.hp), x + b.w / 2, y + b.h / 2 + 1); ctx.textBaseline = "alphabetic";
  } else if (b.drop) {
    ctx.shadowBlur = 0; ctx.fillStyle = "rgba(0,0,20,.68)"; ctx.font = "800 12px system-ui"; ctx.textAlign = "center"; ctx.fillText(powerMeta[b.drop].glyph, x + b.w / 2, y + 16);
  }
}

function brickSprite(b: Brick) {
  const key = `${b.w}x${b.h}|${b.hue}|${b.hp}/${b.maxHp}|${b.drop ?? ""}`;
  const cached = spriteCache.get(key); if (cached) return cached;
  const sprite = offscreen(b.w + BRICK_PAD * 2, b.h + BRICK_PAD * 2);
  const sctx = sprite.getContext("2d");
  if (sctx) paintBrickBody(sctx, b, BRICK_PAD, BRICK_PAD);
  spriteCache.set(key, sprite);
  return sprite;
}

function backgroundLayer(level: number) {
  if (bgLayer) return bgLayer;
  const layer = offscreen(W + 40, H + 40); const c = layer.getContext("2d");
  if (c) {
    c.translate(20, 20);
    const bg = c.createRadialGradient(W / 2, 312, 20, W / 2, 354, 660); bg.addColorStop(0, "#15133a"); bg.addColorStop(.5, "#090d21"); bg.addColorStop(1, "#040610"); c.fillStyle = bg; c.fillRect(-20, -20, W + 40, H + 40);
    c.strokeStyle = "rgba(73,122,193,.08)"; c.lineWidth = 1;
    for (let x = 0; x <= W; x += 40) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke(); }
    for (let y = 0; y <= H; y += 40) { c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); }
    c.fillStyle = "rgba(114,141,192,.12)"; c.font = "800 72px system-ui"; c.textAlign = "center"; c.fillText(String(level).padStart(2, "0"), W / 2, 636);
  }
  bgLayer = layer; return layer;
}

function wallsLayer(walls: Wall[]) {
  if (wallLayer) return wallLayer;
  const layer = offscreen(W, H); const c = layer.getContext("2d");
  if (c) walls.forEach(w => drawWall(c, w));
  wallLayer = layer; return layer;
}

function glowingBall() {
  if (ballSprite) return ballSprite;
  const pad = 24; const sprite = offscreen(pad * 2, pad * 2); const c = sprite.getContext("2d");
  if (c) { c.shadowColor = "#53fff0"; c.shadowBlur = 18; c.fillStyle = "#f3ffff"; c.beginPath(); c.arc(pad, pad, BALL_R, 0, Math.PI * 2); c.fill(); }
  ballSprite = sprite; return sprite;
}

function dropSprite(type: PowerType) {
  const cached = dropSprites.get(type); if (cached) return cached;
  const pad = 34; const sprite = offscreen(pad * 2, pad * 2); const c = sprite.getContext("2d");
  if (c) {
    const m = powerMeta[type];
    c.shadowColor = m.color; c.shadowBlur = 18; c.fillStyle = "#090d20"; c.strokeStyle = m.color; c.lineWidth = 3;
    c.beginPath(); c.arc(pad, pad, 14, 0, Math.PI * 2); c.fill(); c.stroke();
    c.shadowBlur = 0; c.fillStyle = m.color; c.font = "800 11px system-ui"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(m.glyph, pad, pad + 1);
  }
  dropSprites.set(type, sprite); return sprite;
}

function drawGame(ctx: CanvasRenderingContext2D, g: Game, now: number) {
  if (layerLevel !== g.level) { layerLevel = g.level; spriteCache.clear(); bgLayer = null; wallLayer = null; }
  ctx.clearRect(0, 0, W, H); ctx.save();
  if (g.shake > .1) ctx.translate((Math.random() - .5) * g.shake, (Math.random() - .5) * g.shake);
  ctx.drawImage(backgroundLayer(g.level), -20, -20);
  ctx.drawImage(wallsLayer(g.walls), 0, 0);
  for (const b of g.bricks) {
    if (b.hp <= 0) continue;
    if (!b.gate) { ctx.drawImage(brickSprite(b), b.x - BRICK_PAD, b.y - BRICK_PAD); continue; }
    const ratio = b.hp / b.maxHp; ctx.save();
    ctx.shadowBlur = 20; ctx.shadowColor = "#ff3b9d";
    ctx.fillStyle = `hsl(${332 - (1 - ratio) * 20} 90% ${38 + ratio * 17}%)`;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = "rgba(255,255,255,.34)"; ctx.fillRect(b.x + 2, b.y + 2, b.w - 4, 3);
    ctx.strokeStyle = "#ffd3ed"; ctx.lineWidth = 1; ctx.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2);
    const cracks = b.maxHp - b.hp; ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.lineWidth = 1.5;
    for (let i = 0; i < cracks; i++) {
      ctx.beginPath();
      if (b.w >= b.h) {
        const sx = b.x + b.w * (.22 + i * .16); ctx.moveTo(sx, b.y + 2); ctx.lineTo(sx + (i % 2 ? 8 : -7), b.y + 11); ctx.lineTo(sx + 4, b.y + b.h - 2);
      } else {
        const sy = b.y + b.h * (.22 + i * .16); ctx.moveTo(b.x + 2, sy); ctx.lineTo(b.x + 12, sy + (i % 2 ? 7 : -6)); ctx.lineTo(b.x + b.w - 2, sy + 3);
      }
      ctx.stroke();
    }
    ctx.shadowBlur = 0; ctx.fillStyle = "#fff"; ctx.font = "700 11px ui-monospace"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(`${b.hp}/${b.maxHp}`, b.x + b.w / 2, b.y + b.h / 2); ctx.textBaseline = "alphabetic";
    const marker = b.gateSide === "top" ? "↑ 顶入口" : b.gateSide === "left" ? "← 左入口" : b.gateSide === "right" ? "右入口 →" : "↓ 下入口";
    ctx.fillStyle = "rgba(255,158,215,.86)"; ctx.font = "700 8px ui-monospace";
    if (b.gateSide === "left") { ctx.textAlign = "right"; ctx.fillText(marker, b.x - 6, b.y + b.h / 2 + 3); }
    else if (b.gateSide === "right") { ctx.textAlign = "left"; ctx.fillText(marker, b.x + b.w + 6, b.y + b.h / 2 + 3); }
    else { ctx.textAlign = "center"; ctx.fillText(marker, b.x + b.w / 2, b.gateSide === "top" ? b.y - 7 : b.y + b.h + 12); }
    ctx.restore();
  }

  for (const d of g.drops) ctx.drawImage(dropSprite(d.type), d.x - 34, d.y - 34);
  ctx.save(); ctx.shadowBlur = now < g.laserUntil ? 24 : 16; ctx.shadowColor = now < g.laserUntil ? "#ffcf4b" : "#2fffe7";
  const padGrad = ctx.createLinearGradient(g.paddleX - g.paddleW / 2, 0, g.paddleX + g.paddleW / 2, 0); padGrad.addColorStop(0, "#49708f"); padGrad.addColorStop(.35, "#d8fffb"); padGrad.addColorStop(.65, "#d8fffb"); padGrad.addColorStop(1, "#49708f"); ctx.fillStyle = padGrad;
  ctx.beginPath(); ctx.roundRect(g.paddleX - g.paddleW / 2, PADDLE_Y, g.paddleW, 15, 7); ctx.fill();
  if (now < g.laserUntil) { ctx.fillStyle = "#ffcf4b"; ctx.fillRect(g.paddleX - g.paddleW / 2 + 8, PADDLE_Y - 8, 7, 10); ctx.fillRect(g.paddleX + g.paddleW / 2 - 15, PADDLE_Y - 8, 7, 10); }
  ctx.restore();
  for (const bullet of g.bullets) { ctx.save(); ctx.shadowColor = "#ffcf4b"; ctx.shadowBlur = 16; ctx.fillStyle = "#fff4ae"; ctx.fillRect(bullet.x - 2, bullet.y - 13, 4, 16); ctx.restore(); }
  for (const ball of g.balls) {
    for (let i = 0; i < ball.trail.length; i++) { const t = ball.trail[i]; ctx.fillStyle = `rgba(73,255,230,${(i / ball.trail.length) * .24})`; ctx.beginPath(); ctx.arc(t.x, t.y, BALL_R * (i / ball.trail.length), 0, Math.PI * 2); ctx.fill(); }
    ctx.drawImage(glowingBall(), ball.x - 24, ball.y - 24);
  }
  for (const p of g.particles) { ctx.fillStyle = `hsla(${p.hue} 100% 68% / ${Math.min(1, p.life * 2)})`; ctx.fillRect(p.x, p.y, p.size, p.size); }
  for (const f of g.floating) { ctx.globalAlpha = clamp(f.life * 1.8, 0, 1); ctx.fillStyle = f.color; ctx.font = "800 16px system-ui"; ctx.textAlign = "center"; ctx.fillText(f.text, f.x, f.y); ctx.globalAlpha = 1; }
  if (g.flash > .01) { ctx.fillStyle = `rgba(255,73,183,${g.flash * .18})`; ctx.fillRect(0, 0, W, H); }
  ctx.restore();
}

export default function RiftGame() {
  const canvasRef = useRef<HTMLCanvasElement>(null); const gameRef = useRef<Game>(initialGame()); const rafRef = useRef(0);
  const [hud, setHud] = useState({ level: 1, lives: 3, score: 0, balls: 1, phase: "ready" as Phase, remaining: makeLevel(1).bricks.length, wide: 0, laser: 0, gate: false, canSelectLevel: true });
  const qaMode = useSyncExternalStore(subscribeToQaMode, readQaMode, () => false);

  const selectLevel = useCallback((level: number) => {
    gameRef.current = initialGame(level);
    const g = gameRef.current;
    setHud({ level, lives: 3, score: 0, balls: 1, phase: "ready", remaining: g.bricks.length, wide: 0, laser: 0, gate: false, canSelectLevel: true });
  }, []);

  const qaHitGate = useCallback((side: GateSide, edge = false) => {
    const g = gameRef.current; const gate = g.bricks.find(brick => brick.gate && brick.gateSide === side);
    if (!gate) return;
    let x = gate.x + gate.w / 2; let y = gate.y + gate.h / 2; let vx = 0; let vy = 0;
    if (side === "bottom") { if (edge) x = gate.x - BALL_R + 1; y = gate.y + gate.h + BALL_R + 2; vy = -390; }
    if (side === "top") { if (edge) x = gate.x - BALL_R + 1; y = gate.y - BALL_R - 2; vy = 390; }
    if (side === "left") { if (edge) y = gate.y - BALL_R + 1; x = gate.x - BALL_R - 2; vx = 390; }
    if (side === "right") { if (edge) y = gate.y - BALL_R + 1; x = gate.x + gate.w + BALL_R + 2; vx = -390; }
    g.phase = "playing"; g.canSelectLevel = false; g.balls = [{ x, y, vx, vy, trail: [], lastBrickAt: 0, nudges: 0 }];
  }, []);

  const qaClearLevel = useCallback(() => {
    const g = gameRef.current; g.bricks = g.bricks.map(brick => ({ ...brick, hp: 0 }));
    g.phase = "playing"; g.canSelectLevel = false;
  }, []);

  const launchOrFire = useCallback(() => {
    const g = gameRef.current; const now = performance.now();
    if (g.phase === "won" || g.phase === "gameover") { gameRef.current = initialGame(); return; }
    if (g.phase === "ready") {
      g.phase = "playing"; g.canSelectLevel = false;
      // 斜着发球，方向固定朝场地中心一侧，保证可预判。
      const angle = -Math.PI / 2 + (g.paddleX > W / 2 ? -LAUNCH_ANGLE : LAUNCH_ANGLE);
      g.balls[0].vx = Math.cos(angle) * 390; g.balls[0].vy = Math.sin(angle) * 390;
      avoidAxisLock(g.balls[0], g.balls[0].vx >= 0 ? 1 : -1);
      g.balls[0].lastBrickAt = now; playTone("power"); return;
    }
    if (g.phase === "playing" && now < g.laserUntil && now - g.lastShot > 230) {
      g.lastShot = now; g.bullets.push({ x: g.paddleX - g.paddleW / 2 + 12, y: PADDLE_Y - 6 }, { x: g.paddleX + g.paddleW / 2 - 12, y: PADDLE_Y - 6 }); playTone("laser");
    }
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const ctx = canvas.getContext("2d"); if (!ctx) return;
    const pointer = (ev: PointerEvent) => { const r = canvas.getBoundingClientRect(); gameRef.current.pointerX = clamp((ev.clientX - r.left) * W / r.width, 68, W - 68); };
    const click = (ev: PointerEvent) => { if (ev.button === 0) launchOrFire(); };
    const key = (ev: KeyboardEvent, down: boolean) => {
      if (ev.key === "ArrowLeft" || ev.key.toLowerCase() === "a") { gameRef.current.keyLeft = down; ev.preventDefault(); }
      if (ev.key === "ArrowRight" || ev.key.toLowerCase() === "d") { gameRef.current.keyRight = down; ev.preventDefault(); }
      if ((ev.key === " " || ev.key === "Enter") && down) { launchOrFire(); ev.preventDefault(); }
    };
    const kd = (e: KeyboardEvent) => key(e, true); const ku = (e: KeyboardEvent) => key(e, false);
    canvas.addEventListener("pointermove", pointer); canvas.addEventListener("pointerdown", click); window.addEventListener("keydown", kd); window.addEventListener("keyup", ku);

    let hudAt = 0;
    const loop = (now: number) => {
      const g = gameRef.current; if (!g.lastTime) g.lastTime = now;
      const dt = Math.min(.026, (now - g.lastTime) / 1000); g.lastTime = now; g.elapsed += dt;
      resetToneBudget();
      if (g.keyLeft) g.pointerX -= 570 * dt; if (g.keyRight) g.pointerX += 570 * dt;
      g.pointerX = clamp(g.pointerX, g.paddleW / 2 + 12, W - g.paddleW / 2 - 12);
      g.paddleX += (g.pointerX - g.paddleX) * Math.min(1, dt * 18);
      if (now > g.wideUntil) g.paddleW += (PADDLE_BASE_W - g.paddleW) * Math.min(1, dt * 8);
      if (g.phase === "ready") { g.balls[0].x = g.paddleX; g.balls[0].y = PADDLE_Y - 12; }
      if (g.phase === "between" && now > g.transitionAt) {
        g.level++; const built = makeLevel(g.level); g.bricks = built.bricks; g.walls = built.walls; g.gateBroken = false; resetServe(g);
    }
      if (g.phase === "playing") {
        const steps = 3; const sdt = dt / steps;
        const wallRects = g.walls.map(wallToAabb);
        // 碰撞体只在子步开始时构建一次，砖块被摧毁后才重建。逐球重建会在 27 球时
        // 变成每帧 81 次全量数组分配，而砖数在 v0.7 放大后又涨了约四分之一。
        let activeBricks = g.bricks.filter(brick => brick.hp > 0);
        let colliders: Aabb[] = [...wallRects, ...activeBricks];
        for (let step = 0; step < steps; step++) {
          for (const ball of g.balls) {
            const prevX = ball.x; const prevY = ball.y;
            ball.x += ball.vx * sdt; ball.y += ball.vy * sdt;
            if (ball.x < BALL_R + 8) { ball.x = BALL_R + 8; ball.vx = Math.abs(ball.vx); playTone("hit"); }
            if (ball.x > W - BALL_R - 8) { ball.x = W - BALL_R - 8; ball.vx = -Math.abs(ball.vx); playTone("hit"); }
            if (ball.y < BALL_R + 8) { ball.y = BALL_R + 8; ball.vy = Math.abs(ball.vy); playTone("hit"); }
            if (ball.vy > 0 && ball.y + BALL_R >= PADDLE_Y && ball.y - BALL_R <= PADDLE_Y + 15 && ball.x > g.paddleX - g.paddleW / 2 - BALL_R && ball.x < g.paddleX + g.paddleW / 2 + BALL_R) {
              ball.y = PADDLE_Y - BALL_R; paddleBounce(ball, g.paddleX, g.paddleW); g.combo = 0; playTone("hit");
            }
            const collision = resolveAabbCollisions(ball, colliders, prevX, prevY, BALL_R);
            if (collision) {
              const brickHit = collision.indexes.find(index => index >= wallRects.length);
              if (brickHit === undefined) playTone("hit");
              else {
                const brick = activeBricks[brickHit - wallRects.length];
                damageBrick(g, brick, "ball"); setSpeed(ball, Math.min(790, speed(ball) * (brick.inner ? 1.014 : 1.007)));
                ball.lastBrickAt = now; ball.nudges = 0;
                if (brick.hp <= 0) { activeBricks = g.bricks.filter(item => item.hp > 0); colliders = [...wallRects, ...activeBricks]; }
              }
            }
          }
      }
        // 卡死检测：碰撞只翻转轴向，所以一颗球可能在纯金属的通道里来回弹很久、
        // 一块砖也打不到、也回不到挡板。超时就轻轻偏一下方向把它踢出循环。
        for (const ball of g.balls) {
          if (!ball.lastBrickAt) { ball.lastBrickAt = now; continue; }
          if (now - ball.lastBrickAt < STUCK_MS) continue;
          rotateVelocity(ball, (ball.nudges % 2 ? -1 : 1) * .17);
          avoidAxisLock(ball, ball.vx >= 0 ? 1 : -1);
          ball.nudges++;
          ball.lastBrickAt = now - STUCK_MS + STUCK_RETRY_MS;
        }
        for (const ball of g.balls) { ball.trail.push({ x: ball.x, y: ball.y }); if (ball.trail.length > 7) ball.trail.shift(); }
        g.balls = g.balls.filter(b => b.y < H + 30);
        if (!g.balls.length) {
          g.lives--; playTone("lose"); g.shake = 12;
          if (g.lives <= 0) g.phase = "gameover"; else resetServe(g);
      }
        for (const d of g.drops) { d.y += d.vy * dt; d.spin += dt * 3; }
        for (const d of g.drops) if (d.y > PADDLE_Y - 8 && d.y < PADDLE_Y + 25 && Math.abs(d.x - g.paddleX) < g.paddleW / 2 + 13) { applyPower(g, d.type, now); d.y = H + 100; }
        g.drops = g.drops.filter(d => d.y < H + 25);
        for (const bullet of g.bullets) bullet.y -= 660 * dt;
        for (const bullet of g.bullets) {
          let hit = false;
          for (const w of g.walls) {
            const rect = wallToAabb(w);
            if (bullet.x >= rect.x && bullet.x <= rect.x + rect.w && bullet.y >= rect.y && bullet.y <= rect.y + rect.h) { hit = true; break; }
          }
          if (!hit) for (const b of g.bricks) if (b.hp > 0 && bullet.x >= b.x && bullet.x <= b.x + b.w && bullet.y >= b.y && bullet.y <= b.y + b.h) { damageBrick(g, b, "laser"); hit = true; break; }
          if (hit) bullet.y = -100;
      }
        g.bullets = g.bullets.filter(b => b.y > -20);
        if (!g.bricks.some(b => b.hp > 0)) {
          playTone("clear"); g.score += 2500 * g.level; g.drops = []; g.bullets = [];
          if (g.level >= TOTAL_LEVELS) g.phase = "won"; else { g.phase = "between"; g.transitionAt = now + 2200; }
      }
    }
      for (const p of g.particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 180 * dt; p.life -= dt; }
      g.particles = g.particles.filter(p => p.life > 0); for (const f of g.floating) { f.y -= 28 * dt; f.life -= dt; } g.floating = g.floating.filter(f => f.life > 0);
      g.shake *= Math.pow(.02, dt); g.flash *= Math.pow(.008, dt);
      drawGame(ctx, g, now);
      if (now - hudAt > 90) {
        hudAt = now;
        canvas.dataset.physics = JSON.stringify(g.balls.map(ball => ({ vx: Math.round(ball.vx), vy: Math.round(ball.vy) })));
        canvas.dataset.balls = JSON.stringify(g.balls.map(ball => ({ x: Number(ball.x.toFixed(2)), y: Number(ball.y.toFixed(2)), vx: Math.round(ball.vx), vy: Math.round(ball.vy) })));
        canvas.dataset.gates = JSON.stringify(g.bricks.filter(brick => brick.gate).map(brick => ({ side: brick.gateSide, hp: brick.hp, maxHp: brick.maxHp })));
        canvas.dataset.reinforced = JSON.stringify(g.bricks.filter(brick => !brick.gate && brick.maxHp > 1).map(brick => ({ hp: brick.hp, maxHp: brick.maxHp, x: brick.x, y: brick.y })));
        setHud({ level: g.level, lives: g.lives, score: g.score, balls: g.balls.length, phase: g.phase, remaining: g.bricks.filter(b => b.hp > 0).length, wide: Math.max(0, g.wideUntil - now), laser: Math.max(0, g.laserUntil - now), gate: g.gateBroken, canSelectLevel: g.canSelectLevel });
    }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(rafRef.current); canvas.removeEventListener("pointermove", pointer); canvas.removeEventListener("pointerdown", click); window.removeEventListener("keydown", kd); window.removeEventListener("keyup", ku); };
  }, [launchOrFire]);

  const phaseText = hud.phase === "ready" ? "选择起始层级" : hud.phase === "between" ? `裂隙稳定 · 进入第 ${hud.level + 1} 层` : hud.phase === "won" ? "裂隙核心已清空" : hud.phase === "gameover" ? "信号中断" : "";
  const showPhaseCard = hud.phase !== "playing" && (hud.phase !== "ready" || hud.canSelectLevel);
  return (
    <main className="shell">
      <header className="masthead">
        <div className="brand"><span className="brand-mark">RIFT//</span><h1>裂隙</h1><span className="version">原型 03</span></div>
        <div className="tagline">凿开一道口子。让混乱替你完成剩下的事。</div>
      </header>
      <section className="hud" aria-label="游戏状态">
        <div><span>层级</span><strong>{String(hud.level).padStart(2, "0")}</strong></div>
        <div><span>剩余目标</span><strong>{String(hud.remaining).padStart(2, "0")}</strong></div>
        <div><span>球群</span><strong>{hud.balls}<small> / 27</small></strong></div>
        <div><span>得分</span><strong>{hud.score.toLocaleString()}</strong></div>
        <div className="lives"><span>生命</span><strong>{Array.from({ length: 3 }, (_, i) => <i key={i} className={i < hud.lives ? "on" : ""}>◆</i>)}</strong></div>
      </section>
      <section className="game-layout">
        <aside className="rail left-rail">
          <p className="eyebrow">操作协议</p>
          <div className="control"><kbd>移动</kbd><span>鼠标 / ← →</span></div>
          <div className="control"><kbd>发球</kbd><span>点击 / 空格</span></div>
          <div className="control"><kbd>导向</kbd><span>挡板边缘 = 大角度</span></div>
          <div className="control"><kbd>激光</kbd><span>获得后连续点击</span></div>
          <div className={`gate-status ${hud.gate ? "open" : ""}`}><span className="pulse" /><div><small>入口状态</small><b>{hud.gate ? "已突破" : "锁定"}</b></div></div>
        </aside>
        <div className="stage-wrap">
          <canvas ref={canvasRef} width={W} height={H} aria-label="裂隙打砖块游戏画布" />
          {qaMode && <div className="qa-panel" aria-label="入口碰撞验证">
            <b>QA ENTRY</b>{(["bottom", "left", "right", "top"] as GateSide[]).map(side => <button key={side} onClick={() => qaHitGate(side)}>{side}</button>)}<button onClick={() => qaHitGate("bottom", true)}>bottom edge</button><button onClick={qaClearLevel}>clear</button>
          </div>}
          {showPhaseCard && <div className={`phase-card ${hud.phase}`}>
            <span>{hud.phase === "won" ? "通关完成" : hud.phase === "gameover" ? "本局结束" : hud.phase === "between" ? "腔室清空" : `第 ${hud.level} 层`}</span>
            <strong>{phaseText}</strong>
            {hud.phase === "ready" && hud.canSelectLevel && <div className="level-select" aria-label="选择起始关卡">
              {Array.from({ length: TOTAL_LEVELS }, (_, index) => index + 1).map(level => <button key={level} className={hud.level === level ? "selected" : ""} onClick={() => selectLevel(level)} aria-pressed={hud.level === level}><small>LEVEL</small>{String(level).padStart(2, "0")}</button>)}
            </div>}
            {hud.phase !== "between" && <button className="start-action" onClick={launchOrFire}>{hud.phase === "won" || hud.phase === "gameover" ? "返回关卡选择" : "发射能量球"}</button>}
            <em>{hud.phase === "won" || hud.phase === "gameover" ? "新局重新获得 3 条命" : hud.phase === "between" ? "生命将跨关继承" : "挡板中心直上，边缘可大角度导向"}</em>
          </div>}
        </div>
        <aside className="rail power-rail">
          <p className="eyebrow">强化信号</p>
          {(Object.keys(powerMeta) as PowerType[]).map(type => {
            const active = type === "wide" ? hud.wide : type === "laser" ? hud.laser : 0;
            return <div className={`power-row ${active > 0 ? "active" : ""}`} key={type} style={{ "--power": powerMeta[type].color } as React.CSSProperties}>
              <span className="power-icon">{powerMeta[type].glyph}</span><div><b>{powerMeta[type].label}</b><small>{type === "multi" ? "1 → 3 → 9 → 27" : active > 0 ? `${(active / 1000).toFixed(1)} 秒` : "待获取"}</small></div>
            </div>;
          })}
          <p className="tip">标记砖必定掉落对应强化。失去所有球时，强化清空。</p>
        </aside>
      </section>
      <footer><span>目标：清空所有霓虹砖</span><span className="legend"><i className="brick neon" />可破坏 <i className="brick hard" />入口硬砖 <i className="brick metal" />金属围栏</span><span>墙砖轴向反弹 · 挡板角度导向</span></footer>
    </main>
  );
}
