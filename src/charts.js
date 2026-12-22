/**
 * SIGHTLINE · 视准 — 复盘报告用的矢量图表（纯字符串生成，无第三方依赖）
 */
const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const FONT_NUM = '"DIN Condensed", "Avenir Next Condensed", "Arial Narrow", sans-serif';
const FONT_BODY = '"PingFang SC", "Hiragino Sans GB", "Avenir Next", sans-serif';
const INK = "#102228";
const MUTED = "#6a716d";
const TEAL = "#0f7f88";
const AMBER = "#bd8322";
const ORANGE = "#d94b2b";
const PAPER = "#efe8d8";

function fmt1(n) {
  return (Math.round(n * 10) / 10).toFixed(1);
}

function emptyChart(message) {
  return `<div class="chart-empty"><span>${esc(message)}</span></div>`;
}

/* ─────────────── 逐靶节奏 ─────────────── */

export function renderRhythmChart(targets = [], metrics = {}, { maxBars = 32 } = {}) {
  const all = Array.isArray(targets) ? targets : [];
  if (!all.length) return emptyChart("本轮没有完成的靶标");
  const truncated = all.length > maxBars;
  const shown = truncated ? all.slice(-maxBars) : all;
  const offset = all.length - shown.length;

  const W = 600;
  const H = 224;
  const L = 40;
  const R = 14;
  const T = 20;
  const B = 32;
  const PW = W - L - R;
  const PH = H - T - B;

  const hitSecs = shown.filter((t) => t.status === "hit" && Number.isFinite(Number(t.ttkMs))).map((t) => Number(t.ttkMs) / 1000);
  const rawMax = hitSecs.length ? Math.max(...hitSecs) : 0.8;
  const yMax = Math.max(0.8, Math.ceil((rawMax * 1.18) / 0.2) * 0.2);
  const Y = (v) => T + PH * (1 - Math.max(0, Math.min(v, yMax)) / yMax);
  const n = shown.length;
  const slot = PW / n;
  const bw = Math.max(3, Math.min(22, slot * (n > 24 ? 0.62 : 0.52)));
  const rx = n > 24 ? 1.2 : 2;

  let svg = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="逐靶命中耗时">`;
  svg += `<defs><linearGradient id="rhythmFade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${TEAL}" stop-opacity="0.22"/><stop offset="1" stop-color="${TEAL}" stop-opacity="0"/></linearGradient></defs>`;

  // 横向网格 + Y 轴刻度
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const v = (yMax * i) / ticks;
    const y = Y(v);
    svg += `<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" stroke="${INK}" stroke-opacity="${i === 0 ? 0.35 : 0.11}" stroke-width="1"/>`;
    svg += `<text x="${L - 9}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-family='${FONT_NUM}' font-size="11" fill="${MUTED}">${v.toFixed(1)}</text>`;
  }
  svg += `<text x="${L - 9}" y="${T - 8}" text-anchor="end" font-family='${FONT_BODY}' font-size="9.5" fill="${MUTED}">秒</text>`;

  // 柱
  shown.forEach((t, i) => {
    const idx = offset + i + 1;
    const cx = L + slot * (i + 0.5);
    const x = cx - bw / 2;
    const isHit = t.status === "hit" && Number.isFinite(Number(t.ttkMs));
    let title = "";
    if (isHit) {
      const v = Number(t.ttkMs) / 1000;
      const h = Math.max(2, PH * (v / yMax));
      const y = T + PH - h;
      const first = Number(t.shots) === 1;
      const color = first ? TEAL : AMBER;
      svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" fill="${color}" opacity="${t.status === "hit" ? 0.94 : 0.6}"><title>第 ${idx} 靶 · ${fmt1(v)}s · ${first ? "首发命中" : `修正命中（${t.shots} 发）`} · 方位 ${Number(t.yaw).toFixed(1)}° / ${Number(t.pitch).toFixed(1)}°</title></rect>`;
      if (first) {
        svg += `<rect x="${(x - 0.7).toFixed(1)}" y="${(y - 0.7).toFixed(1)}" width="${(bw + 1.4).toFixed(1)}" height="${(h + 1.4).toFixed(1)}" rx="${rx + 0.6}" fill="none" stroke="${TEAL}" stroke-opacity="0.25" stroke-width="1"/>`;
      }
      title = `第 ${idx} 靶：${fmt1(v)}s`;
    } else {
      // 漏靶：短柱 + ×
      const h = 5;
      const y = T + PH - h;
      svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h}" rx="${rx}" fill="${ORANGE}"><title>第 ${idx} 靶 · 漏靶（存续超时） · 方位 ${Number(t.yaw || 0).toFixed(1)}° / ${Number(t.pitch || 0).toFixed(1)}°</title></rect>`;
      if (n <= 22) {
        svg += `<text x="${cx.toFixed(1)}" y="${(y - 7).toFixed(1)}" text-anchor="middle" font-family='${FONT_NUM}' font-size="13" font-weight="700" fill="${ORANGE}">×</text>`;
      }
      title = `第 ${idx} 靶：漏靶`;
    }
    // X 轴标签
    const step = n <= 10 ? 1 : n <= 20 ? 2 : 5;
    if (i === 0 || i === n - 1 || (i + offset) % step === 0) {
      svg += `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" font-family='${FONT_NUM}' font-size="10.5" fill="${MUTED}">#${idx}</text>`;
    }
  });

  // 均值线
  if (metrics?.avgReactionMs !== null && metrics?.avgReactionMs !== undefined && hitSecs.length) {
    const avg = Number(metrics.avgReactionMs) / 1000;
    const y = Y(avg);
    svg += `<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" stroke="${ORANGE}" stroke-width="1.3" stroke-dasharray="5 4" stroke-opacity="0.85"/>`;
    svg += `<text x="${W - R - 2}" y="${(y - 6).toFixed(1)}" text-anchor="end" font-family='${FONT_BODY}' font-size="10.5" font-weight="600" fill="${ORANGE}" stroke="${PAPER}" stroke-width="3" paint-order="stroke">均值 ${avg.toFixed(2)}s</text>`;
  }
  svg += `</svg>`;

  return {
    svg,
    truncated,
    shownCount: shown.length,
    totalCount: all.length,
    legend:
      '<span class="legend-item"><i style="background:#0f7f88"></i>首发命中</span>' +
      '<span class="legend-item"><i style="background:#bd8322"></i>修正命中</span>' +
      '<span class="legend-item"><i class="legend-x"></i>漏靶 / 超时</span>' +
      '<span class="legend-item"><i class="legend-dash"></i>平均耗时</span>' +
      (truncated ? `<span class="legend-note">仅显示最近 ${maxBars} 靶（共 ${all.length} 靶）</span>` : ""),
  };
}

/* ─────────────── 评分趋势 ─────────────── */

export function renderTrendChart(trend = [], { priorBest = null } = {}) {
  const pts = Array.isArray(trend) ? trend.filter((p) => p && Number.isFinite(Number(p.score))) : [];
  if (!pts.length) return emptyChart("完成一轮训练后，这里会出现评分趋势");
  const W = 600;
  const H = 224;
  const L = 40;
  const R = 22;
  const T = 26;
  const B = 32;
  const PW = W - L - R;
  const PH = H - T - B;

  const scores = pts.map((p) => Number(p.score));
  const minS = Math.min(...scores);
  const maxS = Math.max(...scores);
  let base = Math.max(0, Math.floor((minS - 10) / 10) * 10);
  let top = Math.min(100, Math.max(60, Math.ceil((maxS + 12) / 10) * 10));
  if (top - base < 30) top = Math.min(100, base + 30);
  if (top - base < 30) base = Math.max(0, top - 30);
  const span = top - base;
  const Y = (v) => T + PH * (1 - (Math.max(base, Math.min(top, v)) - base) / span);
  const n = pts.length;
  const X = (i) => (n === 1 ? L + PW * 0.5 : L + (PW * i) / (n - 1));

  let svg = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="最近评分趋势">`;
  svg += `<defs><linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${TEAL}" stop-opacity="0.20"/><stop offset="1" stop-color="${TEAL}" stop-opacity="0"/></linearGradient></defs>`;

  // 横向网格
  for (let i = 0; i <= 3; i++) {
    const v = base + (span * i) / 3;
    const y = Y(v);
    svg += `<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" stroke="${INK}" stroke-opacity="${i === 0 ? 0.35 : 0.11}" stroke-width="1"/>`;
    svg += `<text x="${L - 9}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-family='${FONT_NUM}' font-size="11" fill="${MUTED}">${Math.round(v)}</text>`;
  }

  // 此前最佳参考线
  if (priorBest !== null && priorBest !== undefined && Number.isFinite(Number(priorBest)) && priorBest >= base && priorBest <= top) {
    const y = Y(priorBest);
    svg += `<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" stroke="${ORANGE}" stroke-width="1.2" stroke-dasharray="3 5" stroke-opacity="0.56"/>`;
    svg += `<text x="${W - R - 2}" y="${(y - 5).toFixed(1)}" text-anchor="end" font-family='${FONT_BODY}' font-size="9.5" fill="${ORANGE}" opacity="0.85">此前最佳 ${priorBest}</text>`;
  }

  // 面积与折线
  const coords = pts.map((p, i) => [X(i), Y(Number(p.score))]);
  if (n >= 1) {
    const area = `M ${coords[0][0].toFixed(1)} ${(T + PH).toFixed(1)} ` + coords.map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ") + ` L ${coords[n - 1][0].toFixed(1)} ${(T + PH).toFixed(1)} Z`;
    svg += `<path d="${area}" fill="url(#trendFill)"/>`;
    if (n >= 2) {
      const line = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
      svg += `<path d="${line}" fill="none" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
  }

  // 数据点与标签
  pts.forEach((p, i) => {
    const x = X(i);
    const y = Y(Number(p.score));
    const isCurrent = !!p.isCurrent || i === n - 1;
    const provisional = p.qualified === false;
    const r = isCurrent ? 5.6 : 3.8;
    svg += `<g><title>${esc(p.label || "")} · ${esc(p.presetName || "训练")} · ${p.score} 分${provisional ? " · 样本不足" : ""}</title>`;
    if (isCurrent) {
      svg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="10.5" fill="${ORANGE}" opacity="0.13"/>`;
      svg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="${ORANGE}"/>`;
      svg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.1" fill="${PAPER}"/>`;
    } else if (provisional) {
      svg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="${PAPER}" stroke="${INK}" stroke-width="1.6" stroke-opacity="0.5"/>`;
    } else {
      svg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="${INK}"/>`;
    }
    svg += `</g>`;

    const labelEvery = n <= 7 ? 1 : n <= 10 ? 2 : 3;
    const showVal = isCurrent || n <= 7 || (n - 1 - i) % labelEvery === 0 || i === 0;
    if (showVal) {
      const ty = y - (isCurrent ? 14 : 10);
      const anchor = i === 0 && !isCurrent ? "start" : i === n - 1 && !isCurrent ? "end" : "middle";
      const tx = anchor === "start" ? x - 2 : anchor === "end" ? x + 1 : x;
      svg += `<text x="${tx.toFixed(1)}" y="${Math.max(T - 6, ty).toFixed(1)}" text-anchor="${anchor}" font-family='${FONT_NUM}' font-size="${isCurrent ? 15 : 12}" font-weight="${isCurrent ? 700 : 600}" fill="${isCurrent ? ORANGE : INK}" stroke="${PAPER}" stroke-width="3.2" paint-order="stroke">${p.score}</text>`;
    }
    // X 轴日期
    const showX = n <= 6 || i === 0 || i === n - 1 || i % 2 === 0;
    if (showX) {
      svg += `<text x="${x.toFixed(1)}" y="${H - 12}" text-anchor="${i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle"}" font-family='${FONT_BODY}' font-size="10" fill="${MUTED}">${esc(p.label || `#${i + 1}`)}</text>`;
    }
  });
  svg += `</svg>`;
  return { svg, count: n };
}