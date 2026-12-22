/**
 * SIGHTLINE · 视准 — 训练参数、预设与纯工具函数
 * 所有字段都可在 URL 无关的纯函数中校验，方便单元测试与本地存档迁移。
 */

export const DURATION_OPTIONS = [30, 45, 60, 90];
export const LIFETIME_OPTIONS = [2.0, 2.8, 3.5, 4.5, 0]; // 0 = 不限时

/** 射击场景：只改变环境与氛围，不改变难度，也不进入配置指纹 */
export const ENVIRONMENTS = Object.freeze([
  {
    id: "indoor",
    name: "室内混凝土靶场",
    short: "室内靶场",
    en: "CONCRETE RANGE",
    description: "灰色混凝土、荧光灯带与挡弹墙",
  },
  {
    id: "town",
    name: "城镇街区靶场",
    short: "城镇靶场",
    en: "TOWN DISTRICT",
    description: "阴天小镇街区、沿街店面与路障",
  },
]);

export const DEFAULT_CONFIG = Object.freeze({
  duration: 60,
  delay: 0.55,
  sizeDeg: 1.5,
  spreadH: 44,
  spreadV: 20,
  lifetime: 2.8,
  drift: 4,
  sensitivity: 0.9,
  sound: true,
  environment: "indoor",
});

/** 影响难度与成绩可比性的字段（不含灵敏度、声音、场景） */
export const GAMEPLAY_KEYS = ["duration", "delay", "sizeDeg", "spreadH", "spreadV", "lifetime", "drift"];

export const LIMITS = {
  duration: [30, 90],
  delay: [0.15, 1.5],
  sizeDeg: [0.9, 2.4],
  spreadH: [10, 75],
  spreadV: [6, 28],
  drift: [0, 10],
  sensitivity: [0.4, 2.2],
};

export const PRESETS = Object.freeze([
  {
    id: "calibration",
    name: "基础校准",
    en: "CALIBRATION",
    tagline: "放慢节奏，熟悉锁定、转向与击发",
    duration: 45,
    delay: 0.85,
    sizeDeg: 1.9,
    spreadH: 26,
    spreadV: 12,
    lifetime: 4.5,
    drift: 0,
    level: 1,
    levelLabel: "热身 · 入门",
  },
  {
    id: "reflex",
    name: "反应冲刺",
    en: "REFLEX SPRINT",
    tagline: "短间隔快出靶，压缩看见到击发的时间",
    duration: 30,
    delay: 0.25,
    sizeDeg: 1.7,
    spreadH: 22,
    spreadV: 10,
    lifetime: 2.0,
    drift: 0,
    level: 2,
    levelLabel: "速度 · 专注",
  },
  {
    id: "flick",
    name: "甩枪视野",
    en: "FLICK RANGE",
    tagline: "大角度出靶，练习转体、定位与大甩枪",
    duration: 45,
    delay: 0.75,
    sizeDeg: 1.5,
    spreadH: 65,
    spreadV: 24,
    lifetime: 3.5,
    drift: 0,
    level: 3,
    levelLabel: "角度 · 控枪",
  },
  {
    id: "balanced",
    name: "综合实战",
    en: "FIELD STANDARD",
    tagline: "角度、节奏与 4° 漂移的综合考验",
    duration: 60,
    delay: 0.55,
    sizeDeg: 1.5,
    spreadH: 44,
    spreadV: 20,
    lifetime: 2.8,
    drift: 4,
    level: 4,
    levelLabel: "均衡 · 进阶",
  },
  {
    id: "stress",
    name: "极限压力",
    en: "OVERDRIVE",
    tagline: "小目标、快出靶、8° 漂移，逼近极限",
    duration: 45,
    delay: 0.3,
    sizeDeg: 1.2,
    spreadH: 68,
    spreadV: 26,
    lifetime: 2.0,
    drift: 8,
    level: 5,
    levelLabel: "极限 · 挑战",
  },
]);

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const roundTo = (value, step) => Math.round(value / step) * step;
export const degToRad = (deg) => (deg * Math.PI) / 180;
export const radToDeg = (rad) => (rad * 180) / Math.PI;
/** 把角度差折算到 [-180, 180] */
export const wrapDeg = (deg) => {
  let v = ((deg + 180) % 360 + 360) % 360 - 180;
  return v === -180 ? 180 : v;
};

export function snapToOption(value, options, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  let best = options[0];
  let dist = Infinity;
  for (const o of options) {
    const d = Math.abs(o - n);
    if (d < dist) { dist = d; best = o; }
  }
  return best;
}

/** 将任意输入校验、量化到界面可表达的合法参数 */
export function normalizeConfig(raw = {}, base = DEFAULT_CONFIG) {
  const src = raw && typeof raw === "object" ? raw : {};
  const merged = { ...DEFAULT_CONFIG, ...(base || {}), ...src };
  const num = (key) => {
    const n = Number(merged[key]);
    return Number.isFinite(n) ? n : DEFAULT_CONFIG[key];
  };
  return {
    duration: snapToOption(num("duration"), DURATION_OPTIONS, DEFAULT_CONFIG.duration),
    delay: Number(clamp(roundTo(num("delay"), 0.05), 0.15, 1.5).toFixed(2)),
    sizeDeg: Number(clamp(roundTo(num("sizeDeg"), 0.1), 0.9, 2.4).toFixed(1)),
    spreadH: Math.round(clamp(num("spreadH"), 10, 75)),
    spreadV: Math.round(clamp(num("spreadV"), 6, 28)),
    lifetime: snapToOption(num("lifetime"), LIFETIME_OPTIONS, DEFAULT_CONFIG.lifetime),
    drift: Math.round(clamp(num("drift"), 0, 10)),
    sensitivity: Number(clamp(roundTo(num("sensitivity"), 0.05), 0.4, 2.2).toFixed(2)),
    sound: src.sound === undefined ? Boolean(merged.sound !== false) : Boolean(src.sound),
    environment: ENVIRONMENTS.some((e) => e.id === merged.environment) ? merged.environment : DEFAULT_CONFIG.environment,
  };
}

export function gameplayConfig(config) {
  const c = normalizeConfig(config);
  const out = {};
  for (const k of GAMEPLAY_KEYS) out[k] = c[k];
  return out;
}

/** 参数指纹：只含影响难度/成绩的字段 */
export function configKey(config) {
  return JSON.stringify(gameplayConfig(config));
}

export function findMatchingPreset(config) {
  const key = configKey(config);
  return PRESETS.find((p) => configKey(p) === key) || null;
}

/** 套用预设时保留用户的灵敏度与声音偏好 */
export function applyPresetToConfig(config, presetId, fallback = DEFAULT_CONFIG) {
  const current = normalizeConfig(config, fallback);
  const preset = PRESETS.find((p) => p.id === presetId);
  if (!preset) return current;
  const next = { ...current };
  for (const k of GAMEPLAY_KEYS) next[k] = preset[k];
  return normalizeConfig(next, current);
}

/** 将建议补丁套到配置上；不修改入参 */
export function applyPatchToConfig(config, patch) {
  const current = normalizeConfig(config);
  return normalizeConfig({ ...current, ...(patch && typeof patch === "object" ? patch : {}) }, current);
}

export function describeConfig(config) {
  const c = normalizeConfig(config);
  const lifetime = c.lifetime > 0 ? `存续 ${formatNumber(c.lifetime, 1)}s` : "存续不限";
  return `${c.duration}s · 间隔 ${c.delay.toFixed(2)}s · 角径 ${c.sizeDeg.toFixed(1)}° · ±${c.spreadH}° / ±${c.spreadV}° · ${lifetime}${c.drift > 0 ? ` · 漂移 ±${c.drift}°` : ""}`;
}

export function formatNumber(value, digits = 0) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  return Number(value).toFixed(digits);
}

export function presetSummary(preset) {
  return `间隔 ${preset.delay.toFixed(2)}s · 角径 ${preset.sizeDeg.toFixed(1)}° · ±${preset.spreadH}°/±${preset.spreadV}°${preset.drift ? ` · 漂移±${preset.drift}°` : ""}`;
}

export function formatClock(ts, withTime = true) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n) => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
  return withTime ? `${date} ${p(d.getHours())}:${p(d.getMinutes())}` : date;
}

export function formatShortDate(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 下一档存续时间（0 视为最高/不限，不再上调） */
export function nextLifetimeUp(lifetime) {
  if (lifetime <= 0) return 0;
  const idx = LIFETIME_OPTIONS.indexOf(lifetime);
  if (idx < 0) return 4.5;
  const higher = LIFETIME_OPTIONS.filter((v) => v > lifetime);
  return higher.length ? higher[0] : 0;
}