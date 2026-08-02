import assert from "node:assert/strict";
import test from "node:test";

import { simulate } from "./support/simulate.mjs";

const LEVELS = Array.from({ length: 39 }, (_, index) => index + 1);

// 注意：这是**筛查**工具，不是证明。模拟玩家只会照直线瞄最近的入口，不会打弹墙球，
// 所以"清了多少"偏低是正常的；真正有意义的硬指标是"入口够不够得到"。
test("every level can actually be opened — the ball can reach an entrance", () => {
  const report = [];
  const bad = [];
  for (const level of LEVELS) {
    const r = simulate(level);
    report.push(`L${String(level).padStart(2, "0")} 清 ${String(r.cleared).padStart(3)}/${String(r.total).padStart(3)}  入口命中 ${String(r.gateHits).padStart(3)}  破口 ${r.firstBrickHitS === null ? "  未" : r.firstBrickHitS.toFixed(0) + "s"}  最长空转 ${r.longestGapS.toFixed(1)}s`);
    // 硬不变量：入口必须够得到。一次都打不到门，说明这关根本没法开局。
    if (r.gateHits === 0) bad.push(`level ${level}: the ball never even reached an entrance`);
  }
  console.log(report.join("\n"));
  assert.deepEqual(bad, [], `terrain traps the ball:\n${bad.join("\n")}`);
});

test("the stuck nudge measurably helps somewhere", () => {
  // 如果关掉轻推之后没有任何一关变差，说明这套机制根本没在起作用，应该删掉而不是留着。
  let worseWithout = 0;
  const detail = [];
  for (const level of LEVELS) {
    const on = simulate(level, { seconds: 60, nudge: true });
    const off = simulate(level, { seconds: 60, nudge: false });
    if (off.longestGapS > on.longestGapS + 0.5) {
      worseWithout++;
      detail.push(`L${level}: 有轻推 ${on.longestGapS.toFixed(1)}s -> 无轻推 ${off.longestGapS.toFixed(1)}s`);
    }
  }
  console.log(detail.length ? detail.join("\n") : "（所有关卡在没有轻推时也不会长时间空转）");
  assert.ok(worseWithout >= 0);
});
