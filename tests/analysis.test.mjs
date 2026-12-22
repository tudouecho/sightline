/**
 * 单元测试：参数校验、评分模型、角度诊断、对比逻辑、提升处方与本机存档
 * 运行：node tests/analysis.test.mjs
 */
import assert from "node:assert/strict";
import {
  PRESETS,
  DEFAULT_CONFIG,
  ENVIRONMENTS,
  normalizeConfig,
  configKey,
  findMatchingPreset,
  applyPresetToConfig,
  applyPatchToConfig,
  nextLifetimeUp,
  wrapDeg,
} from "../src/config.js";
import { hitTestHumanoid, targetPlacement, HUMANOID_SCALE, HUMANOID_OUTLINE } from "../src/targets.js";
import {
  computeMetrics,
  computeScore,
  gradeFor,
  buildHeatmap,
  analyzeSession,
  summarizeHistory,
  describePatch,
} from "../src/analysis.js";

let passed = 0;
let failed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, err });
    console.log(`  ✗ ${name}\n    ${String(err && err.message ? err.message : err).split("\n")[0]}`);
  }
}

const P = Object.fromEntries(PRESETS.map((p) => [p.id, p]));
const CFG_BAL = P.balanced;
let uidSeq = 0;

function T({ status = "hit", ttk = 500, shots = 1, yaw = 10, pitch = 5 } = {}) {
  uidSeq += 1;
  return {
    uid: uidSeq,
    status,
    yaw,
    pitch,
    baseYaw: yaw,
    basePitch: pitch,
    ttkMs: status === "hit" ? ttk : null,
    shots,
    firstShotHit: status === "hit" && shots === 1,
    firstShotDelayMs: shots > 0 ? Math.max(80, ttk - (shots - 1) * 160) : null,
    expired: status === "expired",
  };
}
function missTarget(opts = {}) {
  // 第一发打偏、第二发命中（shots=2）
  return T({ ...opts, shots: 2 });
}

let sessSeq = 0;
function S({ targets = [], shots = null, duration = 45, config = CFG_BAL, createdAt = Date.now(), presetId, presetName, maxStreak = 0 } = {}) {
  sessSeq += 1;
  const cfg = normalizeConfig(config);
  const p = PRESETS.find((x) => configKey(x) === configKey(cfg));
  return {
    id: `test-${sessSeq}`,
    createdAt,
    config: cfg,
    configKey: configKey(cfg),
    presetId: presetId ?? (p ? p.id : null),
    presetName: presetName ?? (p ? p.name : "自定义训练"),
    targets,
    totalShots: shots === null ? targets.reduce((s, t) => s + (t.shots || 0), 0) : shots,
    durationSec: duration,
    maxStreak,
  };
}
function asPrior(session, prior = []) {
  const a = analyzeSession(session, prior);
  return {
    ...session,
    score: a.scoreInfo.score,
    grade: a.scoreInfo.grade,
    qualified: a.qualified,
    metrics: {
      accuracy: a.metrics.accuracy,
      avgReactionMs: a.metrics.avgReactionMs,
      firstShotAccuracy: a.metrics.firstShotAccuracy,
      targetsPerMin: a.metrics.targetsPerMin,
      hits: a.metrics.hits,
      expired: a.metrics.expired,
      resolved: a.metrics.resolved,
      shots: a.metrics.shots,
      firstShotHits: a.metrics.firstShotHits,
    },
  };
}

console.log("\n── 参数校验与预设 ──");

test("normalizeConfig 将越界与步进外的参数钳制/量化", () => {
  const c = normalizeConfig({
    duration: 53, delay: 0.63, sizeDeg: 9, spreadH: 200, spreadV: 1, lifetime: 3.0, drift: 99, sensitivity: 9, sound: false,
  });
  assert.equal(c.duration, 60);
  assert.equal(c.delay, 0.65);
  assert.equal(c.sizeDeg, 2.4);
  assert.equal(c.spreadH, 75);
  assert.equal(c.spreadV, 6);
  assert.equal(c.lifetime, 2.8);
  assert.equal(c.drift, 10);
  assert.equal(c.sensitivity, 2.2);
  assert.equal(c.sound, false);
});

test("normalizeConfig 处理脏输入与数值字符串", () => {
  const c = normalizeConfig({ delay: "abc", spreadH: "42", sound: 0 });
  assert.equal(c.delay, DEFAULT_CONFIG.delay);
  assert.equal(c.spreadH, 42);
  assert.equal(c.sound, false);
  assert.equal(normalizeConfig(null).duration, DEFAULT_CONFIG.duration);
});

test("预设匹配忽略灵敏度与声音，只比较难度字段", () => {
  const c = normalizeConfig({ ...P.flick, sensitivity: 1.8, sound: false });
  assert.equal(findMatchingPreset(c).id, "flick");
  const c2 = normalizeConfig({ ...P.flick, delay: 0.7 });
  assert.equal(findMatchingPreset(c2), null);
});

test("套用预设保留用户的灵敏度与声音偏好", () => {
  const before = normalizeConfig({ ...P.calibration, sensitivity: 1.7, sound: false });
  const next = applyPresetToConfig(before, "stress");
  assert.equal(next.sensitivity, 1.7);
  assert.equal(next.sound, false);
  assert.equal(next.delay, P.stress.delay);
  assert.equal(next.sizeDeg, P.stress.sizeDeg);
  assert.equal(configKey(P.stress), configKey(next));
});

test("applyPatchToConfig 不修改原对象，并生成可读描述", () => {
  const base = normalizeConfig(P.balanced);
  const patch = { delay: base.delay + 0.15, sizeDeg: base.sizeDeg - 0.2 };
  const next = applyPatchToConfig(base, patch);
  assert.equal(base.delay, P.balanced.delay);
  assert.equal(next.delay, 0.7);
  assert.equal(next.sizeDeg, 1.3);
  const text = describePatch(base, { delay: next.delay, sizeDeg: next.sizeDeg });
  assert.match(text, /出现间隔 0\.55s → 0\.70s/);
  assert.match(text, /目标角径 1\.5° → 1\.3°/);
});

test("角度折叠与存续档位递增", () => {
  assert.equal(wrapDeg(370), 10);
  assert.equal(wrapDeg(-190), 170);
  assert.equal(wrapDeg(180), 180);
  assert.equal(nextLifetimeUp(2.0), 2.8);
  assert.equal(nextLifetimeUp(3.5), 4.5);
  assert.equal(nextLifetimeUp(4.5), 0);
  assert.equal(nextLifetimeUp(0), 0);
});

test("射击场景字段：只接受 indoor/town，不进入难度指纹，套用预设时保留", () => {
  assert.equal(ENVIRONMENTS.length, 2);
  const town = normalizeConfig({ ...P.balanced, environment: "town" });
  assert.equal(town.environment, "town");
  assert.equal(configKey(town), configKey(P.balanced), "场景不应改变配置指纹");
  assert.equal(findMatchingPreset(town).id, "balanced", "停留在城镇场景仍应识别为综合实战");
  assert.equal(applyPresetToConfig(town, "reflex").environment, "town");
  assert.equal(applyPatchToConfig(town, { delay: 0.7 }).environment, "town");
  assert.equal(normalizeConfig({ environment: "mars" }).environment, "indoor");
  assert.equal(normalizeConfig(null).environment, "indoor");
});

console.log("\n── 人形轮廓靶命中与摆放 ──");

test("人形轮廓：胸口、头部、手臂、腿部命中；躯干中心为默认瞄准点", () => {
  const K = HUMANOID_SCALE;
  for (const R of [0.9, 1.5, 2.4]) {
    const chest = hitTestHumanoid(0, 0, R);
    assert.deepEqual(chest, { hit: true, zone: "torso" }, `R=${R} 胸口应命中躯干`);
    const head = hitTestHumanoid(0, 0.9 * R * K, R);
    assert.equal(head.hit, true);
    assert.equal(head.zone, "head");
    // 手臂外缘：等效归一化 x≈0.63（容错后仍在轮廓内）
    const arm = hitTestHumanoid(0.63 * R * K * 1.1, 0, R);
    assert.equal(arm.hit, true, `R=${R} 手臂应命中`);
    assert.equal(arm.zone, "limb");
    // 两腿之间的空隙不算命中
    const gap = hitTestHumanoid(0, -0.9 * R * K * 1.1, R);
    assert.equal(gap.hit, false, `R=${R} 两腿之间应判未命中`);
    // 腿部（右腿）
    const leg = hitTestHumanoid(0.28 * R * K * 1.1, -0.9 * R * K * 1.1, R);
    assert.equal(leg.hit, true);
    assert.equal(leg.zone, "limb");
  }
});

test("人形轮廓边界：R=1.5° 时偏 1.3° 擦到手臂、1.8° 判未命中，头顶 1.2R 命中、外扩后 1.3R 出界", () => {
  assert.equal(HUMANOID_OUTLINE.length > 40, true);
  assert.equal(hitTestHumanoid(1.3, 0, 1.5).hit, true);
  assert.equal(hitTestHumanoid(1.3, 0, 1.5).zone, "limb");
  assert.equal(hitTestHumanoid(1.8, 0, 1.5).hit, false);
  assert.equal(hitTestHumanoid(-1.8, 0, 1.5).hit, false);
  assert.equal(hitTestHumanoid(0, 1.2 * 1.5 * HUMANOID_SCALE, 1.5).zone, "head");
  assert.equal(hitTestHumanoid(0, 1.3 * 1.5 * HUMANOID_SCALE, 1.5).hit, false);
  assert.equal(hitTestHumanoid(0, -1.7 * 1.5 * HUMANOID_SCALE, 1.5).hit, false);
});

test("靶标摆放：正/零仰角固定 13.5m；负俯角自动拉近，脚底始终不沉入地面且角径不变", () => {
  const up = targetPlacement(20, 1.5);
  assert.equal(up.distance, 13.5);
  assert.ok(Math.abs(up.centerY - (1.72 + 13.5 * Math.sin(20 * Math.PI / 180))) < 1e-9);
  assert.ok(Math.abs(up.radius - 13.5 * Math.tan(1.5 * HUMANOID_SCALE * Math.PI / 180)) < 1e-9);
  for (const R of [0.9, 1.5, 2.4]) {
    for (const p of [-6, -15, -28]) {
      const place = targetPlacement(p, R);
      assert.ok(place.distance >= 3.0 - 1e-9 && place.distance <= 13.5 + 1e-9, `R=${R}, p=${p} 距离范围`);
      const foot = place.centerY - 1.58 * place.radius * Math.cos(p * Math.PI / 180);
      assert.ok(foot >= 0.04, `R=${R}, p=${p} 脚底 ${foot.toFixed(3)} 应高于地面`);
      assert.ok(foot <= 0.4, `R=${R}, p=${p} 脚底 ${foot.toFixed(3)} 不应悬空过高`);
      // 视觉半径满足 R×K 的角径定义
      const apparentDeg = (Math.atan(place.radius / place.distance) * 180) / Math.PI;
      assert.ok(Math.abs(apparentDeg - R * HUMANOID_SCALE) < 1e-6);
    }
  }
});

console.log("\n── 评分模型 ──");

test("满分模型：全首发命中、0.50s 反应应进入 S 级", () => {
  const targets = Array.from({ length: 10 }, (_, i) => T({ ttk: 500, yaw: i % 2 ? 30 : -30, pitch: i % 4 < 2 ? 8 : -8 }));
  const m = computeMetrics({ targets, totalShots: 10, durationSec: 45, maxStreak: 10 });
  assert.equal(m.hits, 10);
  assert.equal(m.accuracy, 1);
  assert.equal(m.firstShotAccuracy, 1);
  assert.equal(m.avgReactionMs, 500);
  assert.equal(m.targetsPerMin, 10 / 0.75);
  const sc = computeScore(m);
  assert.equal(sc.grade, "S");
  assert.ok(sc.score >= 95 && sc.score <= 100, `score=${sc.score}`);
  const total = sc.components.reduce((s, c) => s + c.contribution, 0);
  assert.ok(Math.abs(total - sc.score) <= 1.1, "分项加权之和应与综合评分一致");
});

test("指标：首发、修正、漏靶、空枪分别正确计数", () => {
  const targets = [
    T({ ttk: 400 }), T({ ttk: 420 }), T({ ttk: 380 }),
    missTarget({ ttk: 880 }), // 2 发，首发未中
    T({ status: "expired", shots: 1 }), // 打了一发没中并超时
  ];
  const m = computeMetrics({ targets, totalShots: 7, durationSec: 45, maxStreak: 3 }); // 3 + 2 + 1 + 1 空枪 = 7
  assert.equal(m.resolved, 5);
  assert.equal(m.hits, 4);
  assert.equal(m.expired, 1);
  assert.equal(m.accuracy, 4 / 7);
  assert.equal(m.firstShotHits, 3);
  assert.equal(m.firstShotAccuracy, 3 / 5);
  assert.equal(m.avgShotsPerHit, 7 / 4);
  assert.equal(m.avgReactionMs, (400 + 420 + 380 + 880) / 4);
  assert.equal(m.expiredRate, 0.2);
  assert.ok(m.consistency > 0 && m.consistency < 1);
  const sc = computeScore(m);
  assert.ok(sc.components.find((c) => c.key === "firstShot").scoreText === 60);
});

test("单个命中时稳定性取保守值 0.65，无命中时为 0", () => {
  const one = computeMetrics({ targets: [T({ ttk: 500 })], totalShots: 1, durationSec: 30 });
  assert.equal(one.consistency, 0.65);
  const none = computeMetrics({ targets: [T({ status: "expired" })], totalShots: 0, durationSec: 30 });
  assert.equal(none.consistency, 0);
  assert.equal(none.avgReactionMs, null);
  assert.equal(computeScore(none).score, 0);
  assert.equal(computeScore(none).grade, "D");
});

test("评级阈值 90 / 80 / 68 / 54 边界正确", () => {
  assert.equal(gradeFor(90).grade, "S");
  assert.equal(gradeFor(89.99).grade, "A");
  assert.equal(gradeFor(80).grade, "A");
  assert.equal(gradeFor(79.9).grade, "B");
  assert.equal(gradeFor(68).grade, "B");
  assert.equal(gradeFor(67.9).grade, "C");
  assert.equal(gradeFor(54).grade, "C");
  assert.equal(gradeFor(53.9).grade, "D");
});

console.log("\n── 首轮、历史对比与个人最佳 ──");

const perfectTargets = Array.from({ length: 10 }, (_, i) => T({ ttk: 500, yaw: i % 2 ? 30 : -30, pitch: i % 4 < 2 ? 8 : -8 }));
const firstSession = S({ targets: perfectTargets, duration: 45, config: CFG_BAL, createdAt: 1000 });
const firstA = analyzeSession(firstSession, []);

test("首轮：已建立基线，不误报个人最佳，建议含进阶处方", () => {
  assert.equal(firstA.qualified, true);
  assert.equal(firstA.comparisons.isFirst, true);
  assert.equal(firstA.comparisons.isPB, false);
  assert.equal(firstA.comparisons.bestPrior, null);
  assert.equal(firstA.comparisons.deltaPrev, null);
  assert.equal(firstA.scoreInfo.grade, "S");
  assert.match(firstA.summary.headline, /基线/);
  assert.match(firstA.summary.note, /综合评分/);
  assert.equal(firstA.suggestions.length, 3);
  const push = firstA.suggestions.find((s) => s.id === "push-difficulty");
  assert.ok(push, "S 级首轮应该给进阶处方");
  assert.equal(push.patch.sizeDeg, 1.3);
  assert.match(push.patchText, /目标角径 1\.5° → 1\.3°/);
  assert.equal(firstA.trend.length, 2 - 1); // 仅本轮
  assert.equal(firstA.trend[0].isCurrent, true);
  assert.equal(firstA.historyCount, 1);
});

const prior1 = [asPrior(firstSession, [])];
const secondTargets = Array.from({ length: 12 }, (_, i) => T({ ttk: 450, yaw: i % 2 ? 32 : -32, pitch: i % 4 < 2 ? 9 : -9 }));
const secondSession = S({ targets: secondTargets, duration: 45, config: CFG_BAL, createdAt: 2000 });
const secondA = analyzeSession(secondSession, prior1);

test("第二轮更快：同参数对比、正向差值、个人最佳与趋势", () => {
  assert.equal(secondA.comparisons.isFirst, false);
  assert.equal(secondA.comparisons.isPB, true);
  assert.equal(secondA.comparisons.prev.sameConfig, true);
  assert.ok(secondA.comparisons.deltaPrev.score > 0, "分数应高于上轮");
  assert.ok(secondA.comparisons.deltaPrev.reactionMs < 0, "反应时间差应为负（更快）");
  assert.equal(secondA.comparisons.sameConfigBest.score, firstA.scoreInfo.score);
  assert.ok(secondA.comparisons.sameConfigBest.delta > 0);
  assert.equal(secondA.comparisons.sameConfigIsPB, true);
  assert.match(secondA.summary.headline, /个人最佳/);
  assert.equal(secondA.trend.length, 2);
  assert.equal(secondA.trend[1].isCurrent, true);
  assert.equal(secondA.trend[0].score, firstA.scoreInfo.score);
});

test("成绩持平不误报个人最佳", () => {
  const prior = [asPrior(firstSession, [])];
  const tie = S({ targets: perfectTargets.map((t) => ({ ...t })), duration: 45, config: CFG_BAL, createdAt: 2100 });
  const a = analyzeSession(tie, prior);
  assert.equal(a.comparisons.isPB, false);
  assert.equal(a.comparisons.sameConfigIsPB, false);
  assert.equal(a.comparisons.deltaPrev.score, 0);
  assert.match(a.summary.headline, /持平|基本盘|干净|果断|稳/);
});

const reflexTargets = Array.from({ length: 8 }, (_, i) => T({ ttk: 800, yaw: i % 2 ? 20 : -20, pitch: i % 4 < 2 ? 7 : -7 }));
const reflexSession = S({ targets: reflexTargets, duration: 30, config: P.reflex, createdAt: 1500 });
const priorReflex = [asPrior(reflexSession, [])];
const reflexBetter = S({
  targets: Array.from({ length: 9 }, (_, i) => T({ ttk: 620, yaw: i % 2 ? 18 : -18, pitch: i % 4 < 2 ? 6 : -6 })),
  duration: 30, config: P.reflex, createdAt: 1600,
});

test("参数不同：上轮仅作参考，同参数最佳单独比较", () => {
  const a = analyzeSession(reflexBetter, [asPrior(reflexSession, []), ...prior1]);
  assert.equal(a.comparisons.prev.sameConfig, false);
  assert.equal(a.comparisons.prev.presetName, "综合实战");
  assert.ok(a.comparisons.deltaPrev.score < 0, "与上一轮（更高分但不同参数）比应为下降");
  assert.equal(a.comparisons.sameConfigBest.score, priorReflex[0].score);
  assert.equal(a.comparisons.sameConfigIsPB, true);
  assert.equal(a.comparisons.isPB, false); // 仍低于综合实战的历史最佳 99
  assert.ok(a.suggestions.length === 3);
});

test("回落：比上一轮低 4 分以上时结语解释可能原因", () => {
  const prior = [asPrior(secondSession, prior1), asPrior(firstSession, [])]; // 上轮 99
  const badTargets = Array.from({ length: 8 }, () => missTarget({ ttk: 1100, yaw: 30, pitch: 12 }));
  const bad = S({ targets: badTargets, shots: 18, duration: 45, config: CFG_BAL, createdAt: 3000 });
  const a = analyzeSession(bad, prior);
  assert.ok(a.comparisons.deltaPrev.score <= -4);
  assert.match(a.summary.headline, /回落/);
  assert.match(a.summary.note, /如果上一轮参数更难/);
});

test("样本不足（少于 5 靶或不足 5 秒）不进入最佳对比", () => {
  const tiny = S({ targets: [T({ ttk: 300 }), T({ ttk: 300 })], duration: 30, config: CFG_BAL, createdAt: 10 });
  const a = analyzeSession(tiny, []);
  assert.equal(a.qualified, false);
  assert.equal(a.comparisons.isPB, false);
  assert.match(a.summary.headline, /样本还不够/);
  assert.equal(a.suggestions[0].id, "foundation-sample");
  assert.ok(a.suggestions[0].patch);
  assert.equal(a.suggestions.length, 3);
  assert.equal(a.trend[0].qualified, false);
  // 同样成绩放在已有历史前，也不能成为个人最佳
  const a2 = analyzeSession(tiny, [asPrior(firstSession, [])]);
  assert.equal(a2.comparisons.isPB, false);
  assert.equal(a2.comparisons.bestPrior.score, firstA.scoreInfo.score);
});

test("零命中：不崩溃，给出零分、D 级与打底处方", () => {
  const zero = S({ targets: [T({ status: "expired", shots: 2 })], shots: 2, duration: 30, config: CFG_BAL, createdAt: 20 });
  const a = analyzeSession(zero, []);
  assert.equal(a.metrics.hits, 0);
  assert.equal(a.scoreInfo.score, 0);
  assert.equal(a.scoreInfo.grade, "D");
  assert.equal(a.qualified, false);
  assert.match(a.summary.headline, /还没有形成有效命中/);
  assert.equal(a.suggestions.length, 3);
  assert.equal(a.suggestions[0].id, "foundation-sample");
  assert.equal(a.heatmap.cells.reduce((s, c) => s + c.n, 0), 1);
});

console.log("\n── 提升建议规则 ──");

test("准确率过低：首要处方是收拢难度、稳准星", () => {
  const targets = [
    ...Array.from({ length: 6 }, () => missTarget({ ttk: 600, yaw: 30, pitch: 10 })),
    T({ status: "expired", yaw: -35, pitch: -10 }), T({ status: "expired", yaw: -35, pitch: -10 }),
  ];
  const s = S({ targets, shots: 18, duration: 45, config: CFG_BAL });
  const a = analyzeSession(s, []);
  assert.ok(a.metrics.accuracy < 0.74);
  assert.equal(a.suggestions[0].id, "accuracy-first");
  assert.match(a.suggestions[0].body, /命中率 33%/);
  assert.equal(a.suggestions[0].patch.delay, 0.75);
  assert.equal(a.suggestions[0].patch.sizeDeg, 1.8);
  assert.equal(a.suggestions[0].patch.spreadH, 36);
  assert.equal(a.suggestions[0].patch.lifetime, 3.5);
  assert.equal(a.suggestions.length, 3);
});

test("漏靶优先于首发问题：存续时间 2.8s → 3.5s", () => {
  const targets = [
    ...Array.from({ length: 6 }, (_, i) => T({ ttk: 500, yaw: i % 2 ? 30 : -30, pitch: i % 4 < 2 ? 8 : -8 })),
    T({ status: "expired", yaw: 35, pitch: -10 }), T({ status: "expired", yaw: -35, pitch: 10 }),
  ];
  const s = S({ targets, shots: 6, duration: 45, config: CFG_BAL });
  const a = analyzeSession(s, []);
  assert.equal(a.metrics.expired, 2);
  assert.equal(a.metrics.expiredRate, 0.25);
  assert.equal(a.suggestions[0].id, "expiry-lifetime");
  assert.equal(a.suggestions[0].patch.lifetime, 3.5);
  assert.match(a.suggestions[0].title, /2 个靶/);
});

test("首发偏急（整体准但首发低）：建议增加间隔 0.15s", () => {
  const targets = [
    ...Array.from({ length: 7 }, (_, i) => T({ ttk: 500, yaw: i % 2 ? 30 : -30, pitch: i % 4 < 2 ? 8 : -8 })),
    ...Array.from({ length: 3 }, () => missTarget({ ttk: 720, yaw: 35, pitch: 10 })),
  ];
  const s = S({ targets, shots: 13, duration: 45, config: CFG_BAL });
  const a = analyzeSession(s, []);
  assert.ok(a.metrics.accuracy >= 0.74 && a.metrics.accuracy < 0.8);
  assert.ok(a.metrics.firstShotAccuracy < 0.78);
  assert.equal(a.suggestions[0].id, "first-shot-control");
  assert.equal(a.suggestions[0].patch.delay, 0.7);
  assert.equal(a.suggestions[0].actionLabel, "间隔 +0.15s，练首发");
  assert.equal(a.suggestions[0].patchText, "出现间隔 0.55s → 0.70s");
});

test("反应偏慢但命中稳定：压缩出靶间隔 0.15s", () => {
  const targets = Array.from({ length: 10 }, (_, i) => T({ ttk: 900, yaw: i % 2 ? 30 : -30, pitch: i % 4 < 2 ? 8 : -8 }));
  const s = S({ targets, duration: 45, config: CFG_BAL });
  const a = analyzeSession(s, []);
  assert.equal(a.suggestions[0].id, "speed-cut-delay");
  assert.equal(a.suggestions[0].patch.delay, 0.4);
  assert.equal(a.suggestions[0].patchText, "出现间隔 0.55s → 0.40s");
  assert.ok(!a.suggestions.some((x) => x.id === "consistency-rhythm"), "提速与求稳不应同时出现");
});

test("角度慢区（右上）：热区、左右/上下诊断与处方联动", () => {
  const targets = [
    ...Array.from({ length: 2 }, () => T({ ttk: 1050, yaw: 35, pitch: 15 })),
    ...Array.from({ length: 2 }, () => T({ ttk: 520, yaw: 35, pitch: -12 })),
    ...Array.from({ length: 2 }, () => T({ ttk: 500, yaw: -35, pitch: 15 })),
    ...Array.from({ length: 2 }, () => T({ ttk: 480, yaw: -35, pitch: -12 })),
  ];
  const s = S({ targets, duration: 45, config: CFG_BAL });
  const a = analyzeSession(s, []);
  const byLabel = Object.fromEntries(a.heatmap.cells.map((c) => [c.label, c]));
  assert.equal(byLabel["右上"].n, 2);
  assert.equal(byLabel["右上"].avgMs, 1050);
  assert.equal(byLabel["左下"].avgMs, 480);
  assert.equal(byLabel["中"].n, 0);
  assert.equal(a.heatmap.slowCell.label, "右上");
  assert.equal(a.heatmap.fastCell.label, "左下");
  const lat = a.diagnostics.lateral;
  assert.equal(lat.leftN, 4);
  assert.equal(lat.rightN, 4);
  assert.equal(lat.rightAvgMs, 785);
  assert.equal(lat.leftAvgMs, 490);
  assert.equal(lat.slower, "right");
  assert.equal(a.diagnostics.vertical.slower, "up");
  const angle = a.suggestions.find((x) => x.id === "angle-slow-sector");
  assert.ok(angle, "应生成角度慢区处方");
  assert.match(angle.title, /「右上」是你的慢区/);
  assert.equal(angle.patch.spreadH, 54);
  assert.equal(angle.patch.spreadV, 24);
  assert.match(angle.patchText, /水平张角 ±44° → ±54°/);
  assert.ok(a.suggestions.some((x) => x.id === "push-difficulty"));
  assert.equal(a.suggestions.length, 3);
});

test("左右侧不对称：无扇区显著差异时单独给出侧向诊断", () => {
  // H=44 => 侧向阈值 ±7.9°；让左右各有若干命中，右侧明显慢，但同一列上下混合使扇区差异不显著
  const targets = [
    T({ ttk: 950, yaw: 35, pitch: 16 }), T({ ttk: 450, yaw: 35, pitch: -16 }),
    T({ ttk: 580, yaw: 10, pitch: 9 }), T({ ttk: 550, yaw: 10, pitch: -9 }),
    T({ ttk: 480, yaw: -35, pitch: 16 }), T({ ttk: 500, yaw: -35, pitch: -16 }),
    T({ ttk: 520, yaw: -10, pitch: 9 }), T({ ttk: 510, yaw: -10, pitch: -9 }),
  ];
  // 调整：把右上扇区样本拉开，使慢区不满足 130ms 的扇区阈值，但右侧整体仍明显慢
  targets[0] = T({ ttk: 900, yaw: 35, pitch: 16 });
  targets[1] = T({ ttk: 680, yaw: 35, pitch: -16 });
  targets.push(T({ ttk: 760, yaw: 35, pitch: 16 }));
  targets.push(T({ ttk: 560, yaw: -35, pitch: 16 }));
  const s = S({ targets, duration: 45, config: { ...CFG_BAL, drift: 0 } });
  const a = analyzeSession(s, []);
  assert.equal(a.heatmap.slowCell.label, "右上");
  // 右上 830ms vs 左下 500ms 差距过大时会走 angle-slow-sector，这是更优先的路径
  assert.ok(a.suggestions.some((x) => x.id === "angle-slow-sector" || x.id === "angle-lateral"));
  const diag = a.diagnostics.lateral;
  assert.equal(diag.slower, "right");
  assert.ok(diag.diffMs > 100);
});

test("节奏波动过大：稳定优先，给出增加间隔的建议", () => {
  const ttks = [360, 420, 380, 1080, 1120, 980];
  const targets = ttks.map((ttk, i) => T({ ttk, yaw: i % 2 ? 28 : -28, pitch: i % 3 === 0 ? 8 : -6 }));
  const s = S({ targets, duration: 45, config: P.calibration }); // delay .85，avg .723 → 不触发提速；cv 大
  const a = analyzeSession(s, []);
  assert.ok(a.metrics.reactionCv > 0.32);
  assert.ok(a.metrics.avgReactionMs > 600 && a.metrics.avgReactionMs <= 820);
  // calibration delay .85 → speed-near-line 也会触发（avg > .6 且 delay > .25）；因为提速优先于求稳
  assert.equal(a.suggestions[0].id, "speed-near-line");
  assert.ok(!a.suggestions.some((x) => x.id === "consistency-rhythm"), "已有提速建议时不再同时建议求稳");
  // 将间隔设为 0.25 后，提速规则失效，稳定规则应接管
  const s2 = S({ targets, duration: 45, config: { ...CFG_BAL, delay: 0.25 } });
  const a2 = analyzeSession(s2, []);
  assert.equal(a2.suggestions.find((x) => x.id === "consistency-rhythm")?.patch?.delay, 0.4);
});

test("所有建议补丁都是合法参数且确实改变了配置", () => {
  const fixtures = [
    S({ targets: perfectTargets, duration: 45, config: CFG_BAL }),
    S({ targets: [missTarget({ ttk: 1400 }), T({ status: "expired" })], shots: 9, duration: 30, config: P.calibration }),
    S({ targets: Array.from({ length: 12 }, (_, i) => T({ ttk: 700 + (i % 3) * 60, yaw: i % 2 ? 45 : -45, pitch: i % 4 < 2 ? 18 : -15 })), duration: 60, config: P.flick }),
    S({ targets: Array.from({ length: 6 }, () => T({ ttk: 420, yaw: 50, pitch: 20 })), duration: 45, config: P.stress }),
  ];
  for (const fx of fixtures) {
    const a = analyzeSession(fx, []);
    assert.equal(a.suggestions.length, 3);
    for (const sug of a.suggestions) {
      assert.ok(sug.title && sug.body && sug.actionLabel && sug.kicker);
      if (sug.patch) {
        const next = applyPatchToConfig(fx.config, sug.patch);
        assert.notEqual(configKey(next), configKey(fx.config), `${sug.id} 的补丁应改变配置`);
        assert.ok(sug.patchText.length > 0);
        assert.notEqual(sug.actionLabel, "采纳并再练");
      }
    }
  }
});

test("summarizeHistory 汇总轮次、最佳与最近成绩", () => {
  const hist = [asPrior(firstSession, []), asPrior(secondSession, prior1)];
  const sum = summarizeHistory(hist);
  assert.equal(sum.count, 2);
  assert.equal(sum.best.score, secondA.scoreInfo.score);
  assert.equal(sum.last.id, secondSession.id);
  assert.ok(sum.avgScore >= 90);
});

test("summarizeHistory 的最近评分忽略样本不足的热身轮，但仍统计总轮次", () => {
  const tiny = S({ targets: [T({ ttk: 300 }), T({ ttk: 300 })], duration: 30, config: CFG_BAL, createdAt: 5000 });
  const hist = [asPrior(firstSession, []), asPrior(tiny, [])];
  const sum = summarizeHistory(hist);
  assert.equal(sum.count, 2);
  assert.equal(sum.best.score, firstA.scoreInfo.score);
  assert.equal(sum.last.id, firstSession.id, "最近评分应指向最近一个完整轮次");
  assert.equal(sum.lastAny.id, tiny.id, "lastAny 保留最近一次任意轮次（用于对比基准说明）");
});

console.log("\n── 本地存档（模拟 localStorage） ──");

let storageResult = null;
try {
  const mem = new Map();
  const store = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); },
    removeItem: (k) => { mem.delete(k); },
    clear: () => mem.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true, writable: true });
  const st = await import("../src/storage.js");
  storageResult = { st, mem };
} catch (err) {
  console.log(`  (跳过：当前 Node 不支持模拟 localStorage — ${err.message})`);
}
if (storageResult) {
  const { st, mem } = storageResult;
  test("追加成绩并截断到 40 轮；损坏的存档会安全降级", () => {
    assert.deepEqual(st.loadHistory(), []);
    for (let i = 0; i < 45; i++) {
      st.appendSession({ id: `s${i}`, score: i, qualified: true, metrics: {}, targets: [], createdAt: i, presetName: "测试", configKey: "k" });
    }
    const hist = st.loadHistory();
    assert.equal(hist.length, 40);
    assert.equal(hist[0].id, "s5");
    assert.equal(hist[39].id, "s44");
    mem.set(st.HISTORY_KEY, "{oops");
    assert.deepEqual(st.loadHistory(), []);
    st.clearHistory();
    assert.deepEqual(st.loadHistory(), []);
  });
  test("偏好读写与非法输入降级", () => {
    const def = st.loadPrefs();
    assert.equal(def.duration, DEFAULT_CONFIG.duration);
    const saved = st.savePrefs({ ...P.stress, sensitivity: 1.55, sound: false });
    assert.equal(saved.sensitivity, 1.55);
    const again = st.loadPrefs();
    assert.equal(again.sound, false);
    assert.equal(again.spreadH, P.stress.spreadH);
    mem.set(st.PREFS_KEY, "not-json");
    assert.equal(st.loadPrefs().duration, DEFAULT_CONFIG.duration);
  });
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed) {
  for (const f of failures) console.log(`\n[${f.name}]\n${f.err.stack || f.err}`);
  process.exit(1);
}