/**
 * SIGHTLINE · 视准 — 评分、角度诊断、历史对比与训练处方（纯函数，无 DOM 依赖）
 *
 * 评分模型（满分 100）：
 *   准确率 35%  = 命中靶数 / 总射击数
 *   反应   35%  = 1.6s → 0 分，0.4s → 100 分（线性）
 *   首发   15%  = 首发命中靶数 / 已完成靶数
 *   稳定性 15%  = 1 - 命中耗时变异系数（至少 2 个命中才计）
 */
import {
  GAMEPLAY_KEYS,
  PRESETS,
  LIFETIME_OPTIONS,
  clamp,
  normalizeConfig,
  configKey,
  applyPatchToConfig,
  nextLifetimeUp,
  formatClock,
  formatShortDate,
} from "./config.js";

export const SCORE_WEIGHTS = Object.freeze({
  accuracy: 35,
  reaction: 35,
  firstShot: 15,
  consistency: 15,
});

export const GRADE_INFO = {
  S: { grade: "S", label: "精准而果断，节奏已经成形" },
  A: { grade: "A", label: "准确与速度兼备，继续扩大优势" },
  B: { grade: "B", label: "基础扎实，速度还有空间" },
  C: { grade: "C", label: "节奏初成，先收拢失误" },
  D: { grade: "D", label: "先稳住命中，再追求速度" },
};

export const HEAT_LABELS = [
  ["左上", "上", "右上"],
  ["左", "中", "右"],
  ["左下", "下", "右下"],
];

const safeNum = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const round1 = (v) => Math.round(v * 10) / 10;
const pct = (v) => `${Math.round(clamp(v, 0, 1) * 100)}%`;
const msToSec = (ms) => (ms === null || ms === undefined ? "—" : `${(ms / 1000).toFixed(2)}s`);

export function mean(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function stdDev(values, avg = mean(values)) {
  if (values.length < 2) return 0;
  const variance = values.reduce((acc, v) => acc + (v - avg) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

export function gradeFor(score) {
  const s = safeNum(score);
  if (s >= 90) return GRADE_INFO.S;
  if (s >= 80) return GRADE_INFO.A;
  if (s >= 68) return GRADE_INFO.B;
  if (s >= 54) return GRADE_INFO.C;
  return GRADE_INFO.D;
}

/* ────────────────────────────── 指标 ────────────────────────────── */

export function computeMetrics({ targets = [], totalShots = 0, durationSec = 0, maxStreak = 0 } = {}) {
  const list = Array.isArray(targets) ? targets : [];
  const hitTargets = list.filter((t) => t && t.status === "hit");
  const expiredTargets = list.filter((t) => t && t.status === "expired");
  const shots = Math.max(0, Math.round(safeNum(totalShots)));
  const hits = hitTargets.length;
  const resolved = list.length;
  const firstShotHits = hitTargets.filter((t) => safeNum(t.shots, 0) === 1).length;
  const reactions = hitTargets
    .map((t) => safeNum(t.ttkMs, NaN))
    .filter((v) => Number.isFinite(v) && v > 0);
  const avgReactionMs = reactions.length ? mean(reactions) : null;
  const reactionStdMs = reactions.length >= 2 ? stdDev(reactions) : 0;
  const cv = avgReactionMs && reactions.length >= 2 ? reactionStdMs / avgReactionMs : 0;
  const consistency = reactions.length >= 2
    ? clamp(1 - cv, 0, 1)
    : reactions.length === 1
      ? 0.65
      : 0;
  const duration = Math.max(0, safeNum(durationSec));
  const accuracy = shots > 0 ? clamp(hits / shots, 0, 1) : 0;
  const firstShotAccuracy = resolved > 0 ? clamp(firstShotHits / resolved, 0, 1) : 0;
  const expired = expiredTargets.length;
  return {
    resolved,
    targetsSpawned: resolved,
    hits,
    expired,
    shots,
    accuracy,
    firstShotHits,
    firstShotAccuracy,
    avgReactionMs,
    minReactionMs: reactions.length ? Math.min(...reactions) : null,
    maxReactionMs: reactions.length ? Math.max(...reactions) : null,
    reactionStdMs,
    reactionCv: cv,
    consistency,
    consistencySamples: reactions.length,
    avgShotsPerHit: hits > 0 ? shots / hits : shots,
    targetsPerMin: duration > 0 ? hits / (duration / 60) : 0,
    expiredRate: resolved > 0 ? expired / resolved : 0,
    durationSec: duration,
    maxStreak: Math.max(0, Math.round(safeNum(maxStreak))),
    reactions,
    reactionSampleCount: reactions.length,
  };
}

export function computeScore(metrics) {
  const m = metrics;
  const accuracyScore = clamp(m.accuracy, 0, 1) * 100;
  const reactionScore = m.avgReactionMs === null
    ? 0
    : clamp((1600 - m.avgReactionMs) / 1200, 0, 1) * 100;
  const firstShotScore = clamp(m.firstShotAccuracy, 0, 1) * 100;
  const consistencyScore = clamp(m.consistency, 0, 1) * 100;
  const rows = [
    { key: "accuracy", label: "准确率", weight: SCORE_WEIGHTS.accuracy, score: accuracyScore },
    { key: "reaction", label: "反应", weight: SCORE_WEIGHTS.reaction, score: reactionScore },
    { key: "firstShot", label: "首发精度", weight: SCORE_WEIGHTS.firstShot, score: firstShotScore },
    { key: "consistency", label: "稳定性", weight: SCORE_WEIGHTS.consistency, score: consistencyScore },
  ].map((r) => ({ ...r, scoreText: Math.round(r.score), contribution: round1((r.score * r.weight) / 100) }));
  const raw = rows.reduce((sum, r) => sum + (r.score * r.weight) / 100, 0);
  const score = Math.round(clamp(raw, 0, 100));
  const gradeInfo = gradeFor(score);
  return {
    score,
    grade: gradeInfo.grade,
    gradeLabel: gradeInfo.label,
    components: rows,
  };
}

/* ────────────────────────────── 角度热区 ────────────────────────────── */

export function buildHeatmap(targets = [], config = {}) {
  const c = normalizeConfig(config);
  const H = c.spreadH;
  const V = c.spreadV;
  const cells = HEAT_LABELS.flatMap((row, ry) =>
    row.map((label, cx) => ({
      key: ry * 3 + cx,
      row: ry,
      col: cx,
      label,
      n: 0,
      hits: 0,
      expired: 0,
      first: 0,
      shots: 0,
      ttkSum: 0,
      ttkCount: 0,
      minMs: Infinity,
      maxMs: -Infinity,
      avgMs: null,
      hitRate: null,
      firstRate: null,
    }))
  );
  for (const t of Array.isArray(targets) ? targets : []) {
    if (!t) continue;
    const yaw = safeNum(t.yaw);
    const pitch = safeNum(t.pitch);
    const cx = yaw < -H / 3 ? 0 : yaw > H / 3 ? 2 : 1;
    const ry = pitch > V / 3 ? 0 : pitch < -V / 3 ? 2 : 1;
    const cell = cells[ry * 3 + cx];
    cell.n += 1;
    cell.shots += Math.max(0, safeNum(t.shots));
    if (t.status === "hit") {
      cell.hits += 1;
      if (safeNum(t.shots) === 1) cell.first += 1;
      const ttk = safeNum(t.ttkMs, NaN);
      if (Number.isFinite(ttk) && ttk > 0) {
        cell.ttkSum += ttk;
        cell.ttkCount += 1;
        cell.minMs = Math.min(cell.minMs, ttk);
        cell.maxMs = Math.max(cell.maxMs, ttk);
      }
    } else if (t.status === "expired") {
      cell.expired += 1;
    }
  }
  const allTtk = [];
  for (const cell of cells) {
    if (cell.ttkCount > 0) {
      cell.avgMs = cell.ttkSum / cell.ttkCount;
    }
    cell.hitRate = cell.n > 0 ? cell.hits / cell.n : null;
    cell.firstRate = cell.n > 0 ? cell.first / cell.n : null;
    if (!Number.isFinite(cell.minMs)) cell.minMs = null;
    if (!Number.isFinite(cell.maxMs)) cell.maxMs = null;
  }
  for (const t of Array.isArray(targets) ? targets : []) {
    if (t && t.status === "hit" && Number.isFinite(safeNum(t.ttkMs, NaN))) allTtk.push(safeNum(t.ttkMs));
  }
  const avgMs = allTtk.length ? mean(allTtk) : null;
  const eligible = cells.filter((c2) => c2.ttkCount >= 2 && c2.avgMs !== null);
  const slowCell = eligible.length
    ? eligible.reduce((a, b) => (b.avgMs > a.avgMs ? b : a))
    : null;
  const fastCell = eligible.length
    ? eligible.reduce((a, b) => (b.avgMs < a.avgMs ? b : a))
    : null;
  return { cells, avgMs, slowCell, fastCell, eligibleCount: eligible.length };
}

export function buildAngleDiagnostics(targets = [], config = {}, heatmap = buildHeatmap(targets, config)) {
  const c = normalizeConfig(config);
  const H = c.spreadH;
  const V = c.spreadV;
  const list = (Array.isArray(targets) ? targets : []).filter((t) => t && t.status === "hit" && Number.isFinite(safeNum(t.ttkMs, NaN)));
  const bucket = (filterFn) => {
    const vals = list.filter(filterFn).map((t) => safeNum(t.ttkMs));
    return { n: vals.length, avgMs: vals.length ? mean(vals) : null };
  };
  const left = bucket((t) => safeNum(t.yaw) <= -H * 0.18);
  const right = bucket((t) => safeNum(t.yaw) >= H * 0.18);
  const up = bucket((t) => safeNum(t.pitch) >= V * 0.18);
  const down = bucket((t) => safeNum(t.pitch) <= -V * 0.18);
  const center = bucket((t) => Math.abs(safeNum(t.yaw)) < H * 0.2 && Math.abs(safeNum(t.pitch)) < V * 0.2);
  const outer = bucket((t) => Math.abs(safeNum(t.yaw)) >= H * 0.62 || Math.abs(safeNum(t.pitch)) >= V * 0.62);
  const lateral = {
    leftN: left.n,
    rightN: right.n,
    leftAvgMs: left.avgMs,
    rightAvgMs: right.avgMs,
    diffMs: left.avgMs !== null && right.avgMs !== null ? right.avgMs - left.avgMs : null,
    slower: left.avgMs !== null && right.avgMs !== null ? (right.avgMs > left.avgMs ? "right" : "left") : null,
  };
  const vertical = {
    upN: up.n,
    downN: down.n,
    upAvgMs: up.avgMs,
    downAvgMs: down.avgMs,
    diffMs: up.avgMs !== null && down.avgMs !== null ? up.avgMs - down.avgMs : null,
    slower: up.avgMs !== null && down.avgMs !== null ? (up.avgMs > down.avgMs ? "up" : "down") : null,
  };
  return {
    lateral,
    vertical,
    center,
    outer,
    slowCell: heatmap.slowCell,
    fastCell: heatmap.fastCell,
    sectorDiffMs: heatmap.slowCell && heatmap.fastCell ? heatmap.slowCell.avgMs - heatmap.fastCell.avgMs : null,
    globalAvgMs: heatmap.avgMs,
    expired: (Array.isArray(targets) ? targets : []).filter((t) => t && t.status === "expired").length,
  };
}

/* ────────────────────────────── 处方 ────────────────────────────── */

function diffPatch(base, desired = {}) {
  const next = applyPatchToConfig(base, desired);
  const patch = {};
  for (const k of GAMEPLAY_KEYS) {
    if (next[k] !== base[k]) patch[k] = next[k];
  }
  return Object.keys(patch).length ? patch : null;
}

export function describePatch(baseConfig, patch) {
  if (!patch) return "";
  const c = normalizeConfig(baseConfig);
  const n = normalizeConfig({ ...c, ...patch }, c);
  const parts = [];
  if (patch.duration !== undefined && n.duration !== c.duration) parts.push(`时长 ${c.duration}s → ${n.duration}s`);
  if (patch.delay !== undefined && n.delay !== c.delay) parts.push(`出现间隔 ${c.delay.toFixed(2)}s → ${n.delay.toFixed(2)}s`);
  if (patch.sizeDeg !== undefined && n.sizeDeg !== c.sizeDeg) parts.push(`目标角径 ${c.sizeDeg.toFixed(1)}° → ${n.sizeDeg.toFixed(1)}°`);
  if (patch.spreadH !== undefined && n.spreadH !== c.spreadH) parts.push(`水平张角 ±${c.spreadH}° → ±${n.spreadH}°`);
  if (patch.spreadV !== undefined && n.spreadV !== c.spreadV) parts.push(`俯仰张角 ±${c.spreadV}° → ±${n.spreadV}°`);
  if (patch.lifetime !== undefined && n.lifetime !== c.lifetime) parts.push(`存续 ${c.lifetime > 0 ? `${c.lifetime}s` : "不限"} → ${n.lifetime > 0 ? `${n.lifetime}s` : "不限"}`);
  if (patch.drift !== undefined && n.drift !== c.drift) parts.push(`靶标漂移 ${c.drift > 0 ? `±${c.drift}°` : "静止"} → ±${n.drift}°`);
  return parts.join("；");
}

export function buildSuggestions(ctx) {
  const { metrics: m, scoreInfo, config, heatmap, diagnostics: diag } = ctx;
  const c = normalizeConfig(config);
  const items = [];
  const seenPatches = new Set();
  const seenIds = new Set();
  let delayAdvice = null; // 'up' | 'down' | null，避免“提速/求稳”同时出现

  const add = (item) => {
    if (!item || seenIds.has(item.id)) return false;
    const patch = item.patch ? diffPatch(c, item.patch) : null;
    const sig = patch ? JSON.stringify(patch) : "";
    if (sig && seenPatches.has(sig)) return false;
    if (items.length >= 3) return false;
    seenIds.add(item.id);
    if (sig) seenPatches.add(sig);
    items.push({
      ...item,
      patch,
      actionLabel: item.actionLabel || (patch ? "采纳并再练" : "保持参数重练"),
      patchText: patch ? describePatch(c, patch) : "",
    });
    return true;
  };

  const resolvedN = m.resolved;
  const hitsN = m.hits;
  const expiredN = m.expired;
  const acc = m.accuracy;
  const first = m.firstShotAccuracy;
  const avgSec = m.avgReactionMs === null ? null : m.avgReactionMs / 1000;
  const weakSample = resolvedN < 4 || hitsN === 0;
  const lowAcc = resolvedN > 0 && (acc < 0.74 || (hitsN > 0 && m.avgShotsPerHit > 1.45));
  const accOk = !lowAcc && acc >= 0.74;
  const strongEnoughForAngles = acc >= 0.8 && first >= 0.78 && resolvedN >= 4;
  const presetName = PRESETS.find((p) => p.id === ctx.presetId)?.name || "自定义";

  /* 0. 样本不足：先打稳 */
  if (weakSample) {
    const desired = {
      delay: c.delay + 0.25,
      sizeDeg: c.sizeDeg + 0.3,
      spreadH: c.spreadH - 6,
      ...(expiredN > 0 && c.lifetime > 0 ? { lifetime: Math.max(nextLifetimeUp(c.lifetime), 3.5) } : {}),
    };
    const np = applyPatchToConfig(c, desired);
    add({
      id: "foundation-sample",
      cat: "foundation",
      kicker: hitsN === 0 ? "先打中第一靶" : "打底色",
      title: hitsN === 0 ? "先别追时间，把第一靶打稳" : "样本还小，先把节奏放慢",
      body:
        hitsN === 0
          ? `本轮只完成 ${resolvedN} 个靶，还没有形成命中。把出现间隔放到 ${np.delay.toFixed(2)}s、目标角径放大到 ${np.sizeDeg.toFixed(1)}°，击发前先确认准星压在亮色核心上，再按左键。`
          : `本轮只完成 ${resolvedN} 个靶（命中 ${hitsN} 个），评分还不稳定。把间隔调到 ${np.delay.toFixed(2)}s、角径放大到 ${np.sizeDeg.toFixed(1)}°，先连续完成 5 个靶，再考虑提速。`,
      patch: desired,
      actionLabel: "放慢节奏，重建命中",
    });
  }

  /* 1. 准确率 / 首发精度（二选一，不同时给） */
  if (!weakSample && lowAcc) {
    const desired = {
      delay: c.delay + 0.2,
      sizeDeg: c.sizeDeg + 0.3,
      spreadH: c.spreadH - 8,
      ...(c.drift > 2 ? { drift: Math.max(0, c.drift - 2) } : {}),
      ...(expiredN > 0 && c.lifetime > 0 ? { lifetime: Math.max(nextLifetimeUp(c.lifetime), 3.5) } : {}),
    };
    const np = applyPatchToConfig(c, desired);
    add({
      id: "accuracy-first",
      cat: "foundation",
      kicker: "准确率优先",
      title: "先把每一发子弹变成命中",
      body: `命中率 ${pct(acc)}：${m.shots} 发射击只换回 ${hitsN} 次命中，平均每命中 1 靶消耗 ${m.avgShotsPerHit.toFixed(1)} 发${expiredN ? `，另有 ${expiredN} 个漏靶` : ""}。先把角径放到 ${np.sizeDeg.toFixed(1)}°、间隔调到 ${np.delay.toFixed(2)}s，要求准星到位再击发。`,
      patch: desired,
      actionLabel: "收拢难度，先稳准星",
    });
  } else if (!weakSample && accOk && first < 0.78 && resolvedN >= 4 && m.expiredRate <= 0.1) {
    delayAdvice = "up";
    add({
      id: "first-shot-control",
      cat: "precision",
      kicker: "首发控制",
      title: "别让手指抢在准星前面",
      body: `首发命中率 ${pct(first)}（${m.firstShotHits}/${resolvedN} 靶），整体命中率却有 ${pct(acc)}：不少失误发生在靶标刚出现、准星还在路上时${avgSec !== null ? `，修正命中把每靶耗时拉长到 ${avgSec.toFixed(2)}s` : ""}。下一轮把出现间隔增加 0.15 秒，留出“定位—确认—击发”的半拍。`,
      patch: { delay: c.delay + 0.15 },
      actionLabel: "间隔 +0.15s，练首发",
    });
  }

  /* 2. 漏靶处理 */
  if (!weakSample && !lowAcc && expiredN > 0) {
    if (c.lifetime > 0) {
      const nextLife = nextLifetimeUp(c.lifetime);
      add({
        id: "expiry-lifetime",
        cat: "expiry",
        kicker: "漏靶处理",
        title: `${expiredN} 个靶没在存续内处理`,
        body: `漏靶率 ${pct(expiredN / resolvedN)}（${expiredN}/${resolvedN} 靶）。先把靶标存续调到 ${nextLife > 0 ? `${nextLife}s` : "不限"}，让“出现即处理”成为习惯；等漏靶归零，再逐档收紧存续时间。`,
        patch: { lifetime: nextLife },
        actionLabel: nextLife > 0 ? `延长存续至 ${nextLife}s` : "存续改为不限",
      });
    } else if (c.spreadH > 10) {
      add({
        id: "expiry-spread",
        cat: "expiry",
        kicker: "漏靶处理",
        title: "存续不限仍有漏靶，问题在找靶",
        body: `存续时间已经不限，仍有 ${expiredN} 个靶没有处理（${pct(expiredN / resolvedN)}）。通常是靶标出现在大角度时没有及时转向：先把水平张角收窄到 ±${Math.max(10, c.spreadH - 8)}°，用视轴雷达和屏外箭头练熟“先转向、再瞄准”。`,
        patch: { spreadH: c.spreadH - 8 },
        actionLabel: "收窄水平张角 8°",
      });
    }
  }

  /* 3. 反应速度（仅在准确率与首发都及格时提速） */
  let speedRuleAdded = false;
  if (!weakSample && accOk && first >= 0.78 && avgSec !== null) {
    if (avgSec > 1.15) {
      if (c.spreadH > 24) {
        add({
          id: "speed-find-target",
          cat: "speed",
          kicker: "反应提速",
          title: "先缩短“找靶”这一步",
          body: `平均 ${avgSec.toFixed(2)}s 才完成命中，时间主要花在找靶和转视角上。当前水平张角 ±${c.spreadH}°，下一轮先收到 ±${Math.max(10, c.spreadH - 8)}°，并练习看雷达连线预判方向；范围吃熟后再放大。`,
          patch: { spreadH: c.spreadH - 8 },
          actionLabel: "收窄张角，缩短找靶",
        });
        speedRuleAdded = true;
      } else if (c.delay > 0.3) {
        delayAdvice = "down";
        add({
          id: "speed-dense",
          cat: "speed",
          kicker: "反应提速",
          title: "用更密的出靶节奏打破慢瞄准",
          body: `平均 ${avgSec.toFixed(2)}s 命中，在 ±${c.spreadH}° 的小范围内已经偏慢。把出现间隔从 ${c.delay.toFixed(2)}s 压到 ${Math.max(0.15, c.delay - 0.15).toFixed(2)}s，用更密的节奏逼自己提前回中；命中率守住 76% 即可。`,
          patch: { delay: c.delay - 0.15 },
          actionLabel: "间隔 -0.15s，逼出速度",
        });
        speedRuleAdded = true;
      }
    } else if (avgSec > 0.82) {
      if (c.delay > 0.3) {
        delayAdvice = "down";
        add({
          id: "speed-cut-delay",
          cat: "speed",
          kicker: "反应提速",
          title: "把出靶间隔再压 0.15 秒",
          body: `平均 ${avgSec.toFixed(2)}s 命中，距离 0.60s 的快反线还有 ${Math.max(0, avgSec - 0.6).toFixed(2)}s。把出现间隔从 ${c.delay.toFixed(2)}s 压到 ${Math.max(0.15, c.delay - 0.15).toFixed(2)}s，用更密的出靶节奏逼自己提前回中，目标先把均速带进 0.80s。`,
          patch: { delay: c.delay - 0.15 },
          actionLabel: "间隔 -0.15s，冲 0.80s",
        });
        speedRuleAdded = true;
      }
    } else if (avgSec > 0.6 && c.delay > 0.25) {
      delayAdvice = "down";
      add({
        id: "speed-near-line",
        cat: "speed",
        kicker: "反应提速",
        title: "离 0.60 秒只差一步",
        body: `平均 ${avgSec.toFixed(2)}s，已经接近快反区间（0.60s）。把间隔从 ${c.delay.toFixed(2)}s 调到 ${Math.max(0.15, c.delay - 0.15).toFixed(2)}s，练“击发后立刻回到屏幕中心”的预瞄习惯；命中率守住 76% 就继续。`,
        patch: { delay: c.delay - 0.15 },
        actionLabel: "间隔 -0.15s，冲 0.60s",
      });
      speedRuleAdded = true;
    }
  }

  /* 4. 角度诊断 */
  if (!weakSample && !lowAcc && strongEnoughForAngles) {
    const slow = heatmap.slowCell;
    const fast = heatmap.fastCell;
    const globalAvg = m.avgReactionMs;
    if (
      slow && fast && slow.key !== fast.key &&
      slow.ttkCount >= 2 && fast.ttkCount >= 2 &&
      slow.avgMs - fast.avgMs >= 130 &&
      globalAvg !== null && slow.avgMs - globalAvg >= 70
    ) {
      const desired = {};
      let action = "";
      if (slow.row === 0 || slow.row === 2) {
        desired.spreadV = c.spreadV + 4;
        action = "俯仰张角 +4°";
      }
      if (slow.col === 0 || slow.col === 2) {
        if (c.spreadH < 72) {
          desired.spreadH = c.spreadH + 10;
          action = action || "水平张角 +10°";
        } else if (c.drift < 8) {
          desired.drift = c.drift + 2;
          action = action || "漂移 +2°";
        }
      }
      const npCheck = applyPatchToConfig(c, desired);
      if (!diffPatch(c, npCheck)) {
        if (c.drift < 8) { desired.drift = c.drift + 3; action = "加入 3° 漂移"; }
        else if (c.delay > 0.3) { desired.delay = c.delay - 0.1; action = "间隔 -0.1s"; }
        else if (c.spreadH < 74) { desired.spreadH = c.spreadH + 6; action = "水平张角 +6°"; }
      }
      add({
        id: "angle-slow-sector",
        cat: "angle",
        kicker: "角度诊断",
        title: `「${slow.label}」是你的慢区`,
        body: `${slow.label}扇区平均 ${msToSec(slow.avgMs)}（${slow.n} 靶，命中率 ${pct(slow.hitRate)}），比「${fast.label}」的 ${msToSec(fast.avgMs)} 慢 ${((slow.avgMs - fast.avgMs) / 1000).toFixed(2)}s。靶标出现在这个方位时，先把视角甩到位、让准星落稳再击发，别边转边开枪；下一轮用更偏向该方位的出靶范围补短板。`,
        patch: desired,
        actionLabel: action || "按此处方再练",
      });
    } else if (
      diag.lateral.leftN >= 2 && diag.lateral.rightN >= 2 &&
      Math.abs(diag.lateral.rightAvgMs - diag.lateral.leftAvgMs) >= 100
    ) {
      const slowerRight = diag.lateral.rightAvgMs > diag.lateral.leftAvgMs;
      const slowerN = slowerRight ? diag.lateral.rightN : diag.lateral.leftN;
      const slowerAvg = slowerRight ? diag.lateral.rightAvgMs : diag.lateral.leftAvgMs;
      const otherAvg = slowerRight ? diag.lateral.leftAvgMs : diag.lateral.rightAvgMs;
      const otherN = slowerRight ? diag.lateral.leftN : diag.lateral.rightN;
      const desired = c.drift < 7 ? { drift: c.drift + 3 } : (c.spreadH < 70 ? { spreadH: c.spreadH + 6 } : { spreadV: c.spreadV + 2 });
      const action = c.drift < 7 ? "加入 3° 漂移" : (c.spreadH < 70 ? "水平张角 +6°" : "俯仰张角 +2°");
      add({
        id: "angle-lateral",
        cat: "angle",
        kicker: "角度诊断",
        title: `${slowerRight ? "右" : "左"}侧甩枪慢了 ${((slowerAvg - otherAvg) / 1000).toFixed(2)}s`,
        body: `${slowerRight ? "右" : "左"}侧靶平均 ${msToSec(slowerAvg)}（${slowerN} 靶），比${slowerRight ? "左" : "右"}侧的 ${msToSec(otherAvg)}（${otherN} 靶）慢 ${((slowerAvg - otherAvg) / 1000).toFixed(2)}s。这通常是反方向甩枪时过冲或欠冲；下一轮增加变化，让准星学会在到位前减速。`,
        patch: desired,
        actionLabel: action,
      });
    } else if (
      diag.vertical.upN >= 2 && diag.vertical.downN >= 2 &&
      Math.abs(diag.vertical.upAvgMs - diag.vertical.downAvgMs) >= 90
    ) {
      const slowerUp = diag.vertical.upAvgMs > diag.vertical.downAvgMs;
      const slowerAvg = slowerUp ? diag.vertical.upAvgMs : diag.vertical.downAvgMs;
      const otherAvg = slowerUp ? diag.vertical.downAvgMs : diag.vertical.upAvgMs;
      const desired = c.spreadV < 26 ? { spreadV: c.spreadV + 4 } : { drift: Math.min(10, c.drift + 2) };
      add({
        id: "angle-vertical",
        cat: "angle",
        kicker: "角度诊断",
        title: `${slowerUp ? "上方" : "下方"}靶慢 ${((slowerAvg - otherAvg) / 1000).toFixed(2)}s`,
        body: `${slowerUp ? "上半区" : "下半区"}平均 ${msToSec(slowerAvg)}，比另一侧慢 ${((slowerAvg - otherAvg) / 1000).toFixed(2)}s。垂直方向的甩枪幅度小、容易被忽略；下一轮把俯仰范围拉大一点，强制自己练纵向定位。`,
        patch: desired,
        actionLabel: c.spreadV < 26 ? "俯仰张角 +4°" : "漂移 +2°",
      });
    }
  }

  /* 5. 稳定性（与提速建议互斥，避免“又提速又求稳”） */
  if (
    !weakSample && accOk && first >= 0.78 && !speedRuleAdded && !delayAdvice &&
    m.reactionSampleCount >= 4 && m.reactionCv > 0.32 && c.delay < 1.5
  ) {
    delayAdvice = "up";
    add({
      id: "consistency-rhythm",
      cat: "consistency",
      kicker: "稳定性",
      title: "命中节奏忽快忽慢",
      body: `最快 ${msToSec(m.minReactionMs)}、最慢 ${msToSec(m.maxReactionMs)}，波动系数 ${Math.round(m.reactionCv * 100)}%。这说明部分方位靠临场找，而不是稳定定位。把出现间隔增加到 ${Math.min(1.5, c.delay + 0.15).toFixed(2)}s，先让连续 5 靶的耗时都落在均值 ±20% 内，再提速。`,
      patch: { delay: c.delay + 0.15 },
      actionLabel: "间隔 +0.15s，先求稳",
    });
  }

  /* 6. 进阶：已经打得足够好，主动加难度 */
  const strong =
    (scoreInfo.score >= 80 && acc >= 0.85 && first >= 0.82 && avgSec !== null && avgSec <= 0.8) ||
    (scoreInfo.score >= 88 && acc >= 0.88 && avgSec !== null && avgSec <= 0.95);
  if (!weakSample && !lowAcc && strong) {
    let push = null;
    if (c.sizeDeg > 1.1) {
      const nextSize = c.sizeDeg - 0.2;
      push = {
        desired: { sizeDeg: nextSize },
        title: "给下一轮加一点难度",
        body: `准确率 ${pct(acc)}、首发 ${pct(first)}，平均 ${avgSec.toFixed(2)}s——当前角径 ${c.sizeDeg.toFixed(1)}° 对你来说还有容错。把角径缩到 ${nextSize.toFixed(1)}°（视觉面积约缩小 ${Math.round((1 - (nextSize / c.sizeDeg) ** 2) * 100)}%），逼自己把准星压得更靠近核心。`,
        actionLabel: "角径缩小 0.2°",
      };
    } else if (c.spreadH < 70) {
      const nextH = Math.min(75, c.spreadH + 10);
      push = {
        desired: { spreadH: nextH },
        title: "把视野边缘也练成舒适区",
        body: `当前 ±${c.spreadH}° 的范围已经被你吃透：准确率 ${pct(acc)}%、平均 ${avgSec.toFixed(2)}s。把水平张角拉到 ±${nextH}°，让靶标更常出现在视野边缘，练更大范围的甩枪。`,
        actionLabel: `水平张角 +${nextH - c.spreadH}°`,
      };
    } else if (c.drift < 9) {
      const nextDrift = Math.min(10, c.drift + 2);
      push = {
        desired: { drift: nextDrift },
        title: "让靶标开始移动",
        body: `固定靶的准确率已经到 ${pct(acc)}%。把漂移从 ${c.drift > 0 ? `±${c.drift}°` : "静止"} 加到 ±${nextDrift}°，靶标会左右往返，逼你练“预判 + 追枪”，而不是等它停稳。`,
        actionLabel: `漂移 +2°`,
      };
    } else if (c.delay > 0.3) {
      const nextDelay = Math.max(0.15, c.delay - 0.15);
      push = {
        desired: { delay: nextDelay },
        title: "压缩反应窗口",
        body: `在 ±${c.spreadH}°、角径 ${c.sizeDeg.toFixed(1)}°、±${c.drift}° 漂移下还能保持 ${pct(acc)} 命中率。把出靶间隔从 ${c.delay.toFixed(2)}s 压到 ${nextDelay.toFixed(2)}s，挑战更短的反应窗口。`,
        actionLabel: "间隔 -0.15s",
      };
    } else if (c.spreadV < 26) {
      const nextV = Math.min(28, c.spreadV + 4);
      push = {
        desired: { spreadV: nextV },
        title: "补齐纵向视野",
        body: `横向与节奏都已到位，把俯仰张角从 ±${c.spreadV}° 拉到 ±${nextV}°，让上下方向的甩枪也进入舒适区。`,
        actionLabel: "俯仰张角 +4°",
      };
    } else if (c.duration < 90) {
      const nextDuration = c.duration < 45 ? 45 : c.duration < 60 ? 60 : 90;
      push = {
        desired: { duration: nextDuration },
        title: "把强度拉长成耐力局",
        body: `当前难度已接近上限，且准确率仍有 ${pct(acc)}。把时长从 ${c.duration}s 延长到 ${nextDuration}s，检验后半程的专注度是否还能守住同样的命中率。`,
        actionLabel: `时长延长到 ${nextDuration}s`,
      };
    }
    if (push) {
      add({
        id: "push-difficulty",
        cat: "push",
        kicker: "进阶处方",
        title: push.title,
        body: push.body,
        patch: push.desired,
        actionLabel: push.actionLabel,
      });
    }
  }

  /* 7. 补位：动作习惯与训练方法（无参数补丁，保持当前参数即可开练） */
  const fillers = [];
  if (lowAcc || weakSample) {
    fillers.push({
      id: "fill-discipline",
      cat: "habit",
      kicker: "击发纪律",
      title: "先确认，再击发",
      body: `把每一枪都当成独立的一枪：等准星压住亮色核心后再扣扳机，不要连点。连续 3 靶首发命中后，再考虑加速；慢一点不会丢分，空枪和漏靶才会。`,
      patch: null,
    });
  }
  fillers.push({
    id: "fill-recenter",
    cat: "habit",
    kicker: "动作习惯",
    title: "击发后，把准星带回屏幕中心",
    body: `下一靶不会等你。每次命中后别盯着爆点，立刻把视角收回屏幕正中并等待；这能省掉 0.05–0.10 秒的二次找靶时间，也让大角度后的回位更稳定。`,
    patch: null,
  });
  if (!(lowAcc || weakSample)) {
    fillers.push({
      id: "fill-radar",
      cat: "habit",
      kicker: "读方位",
      title: "用视轴雷达提前半拍转向",
      body: `靶标出现前，雷达上的空心圆是你的视角；橙色靶点亮起后，直接朝连线方向甩枪。靶标落在屏幕外时跟着橙色箭头转，不要在场景里盲找。`,
      patch: null,
    });
  }
  fillers.push({
    id: "fill-grouping",
    cat: "method",
    kicker: "训练方法",
    title: "同一组参数连打 3 轮",
    body: `参数一变，分数就不可比。保持当前${ctx.presetId ? `「${presetName}」` : "自定义"}配置连打 3 轮，只看综合评分与平均反应的连续变化，比单轮高分更有意义。`,
    patch: null,
  });
  for (const f of fillers) {
    if (items.length >= 3) break;
    add(f);
  }

  return items.slice(0, 3);
}

/* ────────────────────────────── 对比、结语、总装 ────────────────────────────── */

function compareTo(prev, cur, curScore) {
  if (!prev) return null;
  const p = prev.metrics || {};
  return {
    score: curScore - safeNum(prev.score),
    accuracy: (cur.accuracy - safeNum(p.accuracy)) * 100,
    reactionMs: cur.avgReactionMs !== null && p.avgReactionMs !== null && p.avgReactionMs !== undefined
      ? cur.avgReactionMs - p.avgReactionMs
      : null,
    firstShot: (cur.firstShotAccuracy - safeNum(p.firstShotAccuracy)) * 100,
    targetsPerMin: cur.targetsPerMin - safeNum(p.targetsPerMin),
    hits: cur.hits - safeNum(p.hits),
  };
}

export function buildSummary({ metrics: m, scoreInfo, compare, qualified, isFirst, isPB, bestPriorScore, prev, presetName }) {
  const hits = m.hits;
  const resolved = m.resolved;
  const accPct = pct(m.accuracy);
  const firstPct = pct(m.firstShotAccuracy);
  const avgSec = m.avgReactionMs === null ? null : m.avgReactionMs / 1000;
  if (hits === 0) {
    return {
      headline: "这一轮还没有形成有效命中。",
      note: "先别追速度：把靶标放大、间隔拉长，看清核心再击发。稳定的第一枪比快更难，也更值钱。",
    };
  }
  if (!qualified) {
    return {
      headline: "样本还不够，这一轮只算热身。",
      note: `完成 ${resolved} 个靶、命中 ${hits} 个。至少打满 5 个靶且命中 1 个以上的轮次，才会进入个人最佳与同参数对比。`,
    };
  }
  if (isPB) {
    const gain = bestPriorScore !== null ? `，比此前最佳高 ${(scoreInfo.score - bestPriorScore).toFixed(0)} 分` : "";
    return {
      headline: "刷新个人最佳：准确与速度同时在线。",
      note: `综合评分 ${scoreInfo.score}${gain}；平均反应 ${avgSec !== null ? `${avgSec.toFixed(2)}s` : "—"}，命中率 ${accPct}，首发命中率 ${firstPct}。`,
    };
  }
  if (isFirst) {
    return {
      headline: "基线已建立，接下来的每一轮都有参照。",
      note: `综合评分 ${scoreInfo.score}${avgSec !== null ? `，平均反应 ${avgSec.toFixed(2)}s` : ""}，命中率 ${accPct}，首发命中率 ${firstPct}。按下方处方练下一轮，看看哪一项最先变化。`,
    };
  }
  if (compare && compare.score >= 4) {
    let driver = "整体节奏更稳";
    if (compare.accuracy >= 5 && compare.firstShot >= 4) driver = "命中率与首发精度一起提升";
    else if (compare.reactionMs !== null && compare.reactionMs <= -50) driver = `平均反应缩短了 ${Math.abs(compare.reactionMs / 1000).toFixed(2)}s`;
    else if (compare.accuracy >= 5) driver = `命中率提高了 ${compare.accuracy.toFixed(0)} 个百分点`;
    return {
      headline: `比上一轮进步 ${compare.score} 分，${driver}。`,
      note: `本轮 ${scoreInfo.score} 分（${scoreInfo.grade} 级）：${hits} 次命中 / ${resolved} 个靶，平均 ${avgSec !== null ? `${avgSec.toFixed(2)}s` : "—"}，每靶耗时与失误都在收敛。`,
    };
  }
  if (compare && compare.score <= -4) {
    let drag = "失误变多";
    if (compare.reactionMs !== null && compare.reactionMs >= 60) drag = `平均反应变慢 ${(compare.reactionMs / 1000).toFixed(2)}s`;
    else if (compare.accuracy <= -6) drag = `命中率下降 ${Math.abs(compare.accuracy).toFixed(0)} 个百分点`;
    else if (compare.firstShot <= -6) drag = "首发精度回落";
    return {
      headline: `比上一轮回落 ${Math.abs(compare.score)} 分，${drag}。`,
      note: `本轮 ${scoreInfo.score} 分（${scoreInfo.grade} 级）。如果上一轮参数更难，这次回落并不代表退步；先看同参数对比，再决定要不要加难度。`,
    };
  }
  // 小幅波动或没有上轮：找出最亮眼的一项来写结语
  let headline = "基本盘已经建立，下一步是让节奏更稳定。";
  if (m.accuracy >= 0.9 && m.firstShotAccuracy >= 0.85) headline = "出手很干净：每一发都尽量算数。";
  else if (avgSec !== null && avgSec <= 0.56) headline = "出手很果断，平均命中已经压进 0.56 秒。";
  else if (m.firstShotAccuracy >= 0.85) headline = "首发很稳，准星几乎不需要二次修正。";
  else if (m.consistency >= 0.78 && m.reactionSamples >= 3) headline = "节奏很稳：好与坏都落在可预期的区间里。";
  else if (prev && Math.abs(compare?.score || 0) < 4) headline = "与上一轮基本持平，节奏正在固化。";
  return {
    headline,
    note: `本轮 ${scoreInfo.score} 分（${scoreInfo.grade} 级）：命中 ${hits} / ${resolved} 靶，命中率 ${accPct}，首发 ${firstPct}${avgSec !== null ? `，平均 ${avgSec.toFixed(2)}s` : ""}。${presetName ? `「${presetName}」` : ""}`,
  };
}

/**
 * 对单轮成绩做完整分析。纯函数：session 为本轮，prior 为写入本轮之前的全部历史。
 */
export function analyzeSession(session, priorSessions = []) {
  const rawConfig = session?.config || {};
  const config = normalizeConfig(rawConfig);
  const key = session?.configKey || configKey(config);
  const targets = Array.isArray(session?.targets) ? session.targets : [];
  const metrics = computeMetrics({
    targets,
    totalShots: session?.totalShots || 0,
    durationSec: session?.durationSec ?? 0,
    maxStreak: session?.maxStreak || 0,
  });
  const scoreInfo = computeScore(metrics);
  const qualified = metrics.resolved >= 5 && metrics.hits >= 1 && metrics.durationSec >= 5;
  const heatmap = buildHeatmap(targets, config);
  const diagnostics = buildAngleDiagnostics(targets, config, heatmap);
  const prior = Array.isArray(priorSessions) ? priorSessions.filter(Boolean) : [];
  const prev = prior.length ? prior[prior.length - 1] : null;
  const current = {
    id: session?.id || "current",
    createdAt: session?.createdAt || Date.now(),
    score: scoreInfo.score,
    grade: scoreInfo.grade,
    qualified,
    presetId: session?.presetId || null,
    presetName: session?.presetName || "自定义训练",
    configKey: key,
    config,
    metrics: {
      accuracy: metrics.accuracy,
      avgReactionMs: metrics.avgReactionMs,
      firstShotAccuracy: metrics.firstShotAccuracy,
      targetsPerMin: metrics.targetsPerMin,
      hits: metrics.hits,
    },
  };
  const qualifiedPrior = prior.filter((s) => s.qualified !== false && s.metrics);
  const sameConfig = qualifiedPrior.filter((s) => s.configKey === key);
  const sameConfigBest = sameConfig.length ? sameConfig.reduce((a, b) => (b.score > a.score ? b : a)) : null;
  const sameConfigPrev = sameConfig.length ? sameConfig[sameConfig.length - 1] : null;
  const allBestPrior = qualifiedPrior.length ? qualifiedPrior.reduce((a, b) => (b.score > a.score ? b : a)) : null;
  const bestPriorScore = allBestPrior ? allBestPrior.score : null;
  const isFirst = prior.length === 0;
  const isPB = qualified && allBestPrior !== null && scoreInfo.score > allBestPrior.score;
  const sameConfigIsPB = qualified && sameConfig.length > 0 && scoreInfo.score > sameConfigBest.score;
  const compare = compareTo(prev, metrics, scoreInfo.score);
  const compareSameConfig = compareTo(sameConfigPrev, metrics, scoreInfo.score);
  const compareBest = allBestPrior ? compareTo(allBestPrior, metrics, scoreInfo.score) : null;

  const presetName = session?.presetName || PRESETS.find((p) => configKey(p) === key)?.name || "自定义训练";
  const presetId = session?.presetId || (PRESETS.find((p) => configKey(p) === key)?.id ?? null);

  const summary = buildSummary({
    metrics,
    scoreInfo,
    compare,
    qualified,
    isFirst,
    isPB,
    bestPriorScore,
    prev,
    presetName,
  });

  const suggestions = buildSuggestions({ metrics, scoreInfo, config, heatmap, diagnostics, presetId });

  // 趋势：最近 10 轮（含本轮）
  const trendAll = [...prior, current].slice(-10).map((s, i, arr) => ({
    id: s.id,
    createdAt: s.createdAt,
    score: s.score,
    grade: s.grade || gradeFor(s.score).grade,
    qualified: s.qualified !== false,
    presetName: s.presetName || "训练",
    label: formatShortDate(s.createdAt),
    isCurrent: i === arr.length - 1,
  }));

  return {
    presetName,
    presetId,
    config,
    configKey: key,
    metrics,
    scoreInfo,
    qualified,
    heatmap,
    diagnostics,
    comparisons: {
      prev: prev
        ? {
            id: prev.id,
            createdAt: prev.createdAt,
            score: prev.score,
            presetName: prev.presetName || "训练",
            configKey: prev.configKey,
            sameConfig: prev.configKey === key,
            metrics: prev.metrics,
          }
        : null,
      deltaPrev: compare,
      sameConfigPrev: sameConfigPrev
        ? { id: sameConfigPrev.id, score: sameConfigPrev.score, createdAt: sameConfigPrev.createdAt }
        : null,
      sameConfigBest: sameConfigBest
        ? {
            id: sameConfigBest.id,
            score: sameConfigBest.score,
            createdAt: sameConfigBest.createdAt,
            delta: sameConfigBest ? scoreInfo.score - sameConfigBest.score : null,
          }
        : null,
      compareSameConfig,
      sameConfigIsPB,
      bestPrior: allBestPrior
        ? { id: allBestPrior.id, score: allBestPrior.score, grade: allBestPrior.grade, presetName: allBestPrior.presetName, createdAt: allBestPrior.createdAt }
        : null,
      deltaBest: compareBest,
      isFirst,
      isPB,
      priorCount: prior.length,
    },
    summary,
    suggestions,
    trend: trendAll,
    historyCount: prior.length + 1,
  };
}

/** 历史概览，用于大厅与趋势展示 */
export function summarizeHistory(history = []) {
  const list = Array.isArray(history) ? history.filter(Boolean) : [];
  const qualified = list.filter((s) => s.qualified !== false);
  const best = qualified.length ? qualified.reduce((a, b) => (b.score > a.score ? b : a)) : null;
  // “最近评分”只展示计入排名的完整轮次；热身/样本不足的轮次仍保留在历史与对比基准里
  const last = qualified.length ? qualified[qualified.length - 1] : null;
  return {
    count: list.length,
    best,
    last,
    lastAny: list.length ? list[list.length - 1] : null,
    avgScore: qualified.length ? Math.round(mean(qualified.map((s) => s.score))) : null,
    last10: list.slice(-10),
  };
}

export { msToSec, pct };