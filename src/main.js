/**
 * SIGHTLINE · 视准 — 应用控制器
 * 大厅 / 参数 / 指针锁定与兼容输入 / 训练循环 / 复盘报告 / 本地存档
 */
import { Vector3 } from "../vendor/three.module.js";
import {
  PRESETS,
  DURATION_OPTIONS,
  LIFETIME_OPTIONS,
  ENVIRONMENTS,
  normalizeConfig,
  applyPresetToConfig,
  findMatchingPreset,
  configKey,
  applyPatchToConfig,
  clamp,
  degToRad,
  radToDeg,
  wrapDeg,
  formatClock,
} from "./config.js";
import { analyzeSession, summarizeHistory } from "./analysis.js";
import { RangeScene, dirFromAngles } from "./scene.js";
import { hitTestHumanoid, zoneLabel, targetPlacement } from "./targets.js";
import { RangeAudio } from "./audio.js";
import { loadHistory, appendSession, clearHistory, loadPrefs, savePrefs, HISTORY_LIMIT } from "./storage.js";
import { Radar } from "./radar.js";
import { renderRhythmChart, renderTrendChart } from "./charts.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const els = {
  stage: $("#stage"),
  webglFallback: $("#webgl-fallback"),
  lobby: $("#lobby"),
  btnSound: $("#btn-sound"),
  soundLabel: $("#sound-label"),
  statCount: $("#stat-count"),
  statBest: $("#stat-best"),
  statLast: $("#stat-last"),
  activeModeBadge: $("#active-mode-badge"),
  envRow: $("#env-row"),
  presetList: $("#preset-list"),
  customMark: $("#custom-mark"),
  durationRow: $("#duration-row"),
  sliderGrid: $("#slider-grid"),
  lifetimeRow: $("#lifetime-row"),
  btnStart: $("#btn-start"),
  hud: $("#hud"),
  hudPreset: $("#hud-preset"),
  hudClock: $("#hud-clock"),
  hudTime: $("#hud-time"),
  hudProgress: $("#hud-progress"),
  hudStatus: $("#hud-status"),
  hudTargetCount: $("#hud-target-count"),
  radarCanvas: $("#radar-canvas"),
  hudAcc: $("#hud-acc"),
  hudReact: $("#hud-react"),
  hudTempo: $("#hud-tempo"),
  hudFirst: $("#hud-first"),
  combo: $("#combo"),
  comboNum: $("#combo-num"),
  btnHudPause: $("#btn-hud-pause"),
  reticle: $("#reticle"),
  hitmarker: $("#hitmarker"),
  popLayer: $("#pop-layer"),
  offarrow: $("#offarrow"),
  offarrowSvg: $("#offarrow svg"),
  btnTouchFire: $("#btn-touch-fire"),
  countdown: $("#countdown"),
  countdownArc: $("#countdown-arc"),
  countdownNum: $("#countdown-num"),
  countdownLabel: $("#countdown-label"),
  pause: $("#pause"),
  pauseElapsed: $("#pause-elapsed"),
  pauseHits: $("#pause-hits"),
  pauseAcc: $("#pause-acc"),
  pauseStreak: $("#pause-streak"),
  btnResume: $("#btn-resume"),
  btnPauseEnd: $("#btn-pause-end"),
  btnPauseSound: $("#btn-pause-sound"),
  btnAbandon: $("#btn-abandon"),
  aar: $("#aar"),
  aarSheet: $("#aar-sheet"),
  toast: $("#toast"),
};

const SLIDERS = [
  { key: "delay", label: "出现间隔", min: 0.15, max: 1.5, step: 0.05, fmt: (v) => `${Number(v).toFixed(2)}s`, aria: "出现间隔，单位秒" },
  { key: "sizeDeg", label: "目标角径", min: 0.9, max: 2.4, step: 0.1, fmt: (v) => `${Number(v).toFixed(1)}°`, aria: "目标角径，单位度" },
  { key: "spreadH", label: "水平张角", min: 10, max: 75, step: 1, fmt: (v) => `±${Math.round(v)}°`, aria: "水平张角，单位度" },
  { key: "spreadV", label: "俯仰张角", min: 6, max: 28, step: 1, fmt: (v) => `±${Math.round(v)}°`, aria: "俯仰张角，单位度" },
  { key: "drift", label: "靶标漂移", min: 0, max: 10, step: 1, fmt: (v) => (Number(v) === 0 ? "静止" : `±${Math.round(v)}°`), aria: "靶标漂移幅度，单位度" },
  { key: "sensitivity", label: "鼠标灵敏度", min: 0.4, max: 2.2, step: 0.05, fmt: (v) => `${Number(v).toFixed(2)}×`, aria: "鼠标或触控灵敏度" },
];

const LOOK_BASE = 0.13; // 度 / 像素 / 灵敏度倍率
const FIRE_COOLDOWN = 0.095; // 秒（模拟时间）
const DEG = Math.PI / 180;
let cdStepMs = 620; // 仅调试 API 可缩短，正常训练固定 620ms/步
let cdGoMs = 380;
const COUNTDOWN_CIRC = 345.6;

/* ─────────────── 应用状态 ─────────────── */

let scene = null;
let audio = null;
let radar = null;
let history = [];
let config = loadPrefs();
let activePresetId = "custom";

let phase = "lobby"; // lobby | arming | countdown | running | paused | result
let inputMode = "none"; // none | pointerlock | fallback | touch
let pendingLockIntent = null; // start | resume
let lockTimer = null;
let forceLocked = false; // 调试 / 自动化：跳过真实指针锁定，按正常 HUD 运行
let debugTouch = false;
let debugNoAutoSpawn = false;

let session = null;
let simT = 0;
let timeScale = 1;
let countdown = null;
let bot = null;
let lastAnalysis = null;
let lastSession = null;
let lastSavedOk = true;
let lastFrameMs = 0;
let lastSceneRenderAt = 0;
let lastRadarAt = 0;

let fallbackDragging = false;
let touchDrag = null;
let lockFallbackWarned = false;
let toastTimer = null;
let aarFocusReturn = null;

const tmpDir = new Vector3();
const tmpborne = new Vector3();
const tmpTargetDir = new Vector3();

const hudCache = new Map();
const setCached = (el, key, text) => {
  if (!el) return;
  if (hudCache.get(key) === text) return;
  hudCache.set(key, text);
  el.textContent = text;
};

/* ─────────────── 小工具 ─────────────── */

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const round1 = (n) => Math.round(n * 10) / 10;
const signed = (n, digits = 0) => `${n >= 0 ? "+" : "-"}${Math.abs(n).toFixed(digits)}`;
const pctText = (v) => `${Math.round(clamp(v, 0, 1) * 100)}%`;

function detectTouch() {
  try {
    return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
  } catch {
    return false;
  }
}

let touchCopyApplied = false;
function applyTouchCopy() {
  if (touchCopyApplied) return;
  touchCopyApplied = true;
  const lede = $(".hero-lede");
  if (lede) {
    lede.textContent = "把「看见」到「命中」之间的时间，压到最短。靶标会按你设定的延迟与方位出现——在画面上拖动转向，点按右下角开火键完成每一次击发；每轮结束，得到一份关于准确、反应与效率的复盘。";
  }
  const steps = $$(".hero-guide .guide-step b");
  if (steps.length >= 3) {
    steps[0].textContent = "点击开始，进入训练场";
    steps[1].textContent = "拖动画面，把准星甩到靶标核心";
    steps[2].textContent = "点按开火键射击，首发命中更准";
  }
  const hint = $(".start-hint");
  if (hint) hint.textContent = "点击开始 · 倒计时后自动出靶 · 拖动画面转向";
  const firstStep = $(".hero-guide .guide-step small");
  if (firstStep) firstStep.textContent = "01 · 准备";
}

function showToast(text, ms = 3200) {
  if (!els.toast) return;
  els.toast.textContent = text;
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), ms);
}

function setInputMode(mode) {
  inputMode = mode;
  document.body.classList.remove("mode-pointerlock", "mode-fallback", "mode-touch");
  if (mode === "pointerlock" || mode === "fallback" || mode === "touch") document.body.classList.add(`mode-${mode}`);
  fallbackDragging = false;
  touchDrag = null;
}

function clearLockTimer() {
  if (lockTimer) {
    clearTimeout(lockTimer);
    lockTimer = null;
  }
}

/* ═════════════════════════════════════════════════════════════
   大厅：预设、参数与存档概览
   ═════════════════════════════════════════════════════════════ */

function presetCardHtml(p, index, selected, best) {
  const bestText = best ? `最佳 ${best.score}` : "未训练";
  const bestCls = best ? " has-best" : "";
  return `
    <button class="preset-card" type="button" role="radio" aria-checked="${selected}" tabindex="${selected ? 0 : -1}" data-preset="${p.id}">
      <span class="preset-idx">${String(index + 1).padStart(2, "0")}</span>
      <span class="preset-main">
        <span class="preset-title"><b>${esc(p.name)}</b><i>${esc(p.en)}</i></span>
        <span class="preset-tagline">${esc(p.tagline)}</span>
      </span>
      <span class="preset-side">
        <span class="preset-best${bestCls}">${bestText}</span>
        <span class="preset-params">${p.delay.toFixed(2)}s · ${p.sizeDeg.toFixed(1)}° · ±${p.spreadH}°</span>
      </span>
    </button>`;
}

function bestForPreset(preset) {
  const key = configKey(preset);
  const list = history.filter((s) => s && s.qualified !== false && s.configKey === key && Number.isFinite(s.score));
  return list.length ? list.reduce((a, b) => (b.score > a.score ? b : a)) : null;
}

function buildPresetList() {
  if (!els.presetList) return;
  els.presetList.innerHTML = PRESETS.map((p, i) => presetCardHtml(p, i, p.id === activePresetId, bestForPreset(p))).join("");
}

function updatePresetSelection() {
  if (!els.presetList) return;
  for (const btn of $$(".preset-card", els.presetList)) {
    const on = btn.dataset.preset === activePresetId;
    btn.setAttribute("aria-checked", String(on));
    btn.tabIndex = on ? 0 : -1;
  }
}

function buildTuningUi() {
  if (els.envRow) {
    els.envRow.innerHTML =
      '<span class="env-label">场景</span>' +
      ENVIRONMENTS.map((e) => `<button type="button" class="env-btn" data-env="${e.id}" aria-pressed="false" title="${esc(e.description)}"><i></i><b>${esc(e.name)}</b><small>${esc(e.en)}</small></button>`).join("");
  }
  if (els.durationRow) {
    els.durationRow.innerHTML =
      '<span class="chip-label">时长</span>' +
      DURATION_OPTIONS.map((d) => `<button type="button" class="chip" data-duration="${d}" aria-pressed="false">${d}<span class="chip-unit">s</span></button>`).join("");
  }
  if (els.lifetimeRow) {
    els.lifetimeRow.innerHTML =
      '<span class="chip-label">存续</span>' +
      LIFETIME_OPTIONS.map((v) => {
        const label = v === 0 ? "不限" : `${v.toFixed(1)}<span class="chip-unit">s</span>`;
        return `<button type="button" class="chip" data-lifetime="${v}" aria-pressed="false" aria-label="${v === 0 ? "存续不限" : `存续 ${v.toFixed(1)} 秒`}">${label}</button>`;
      }).join("");
  }
  if (els.sliderGrid) {
    els.sliderGrid.innerHTML = SLIDERS.map((s) => `
      <div class="slider-item">
        <div class="slider-top">
          <label for="slider-${s.key}">${s.label}</label>
          <output id="out-${s.key}" for="slider-${s.key}"></output>
        </div>
        <input type="range" id="slider-${s.key}" data-key="${s.key}" min="${s.min}" max="${s.max}" step="${s.step}" aria-label="${s.aria}">
      </div>`).join("");
  }
}

function syncTuningUi() {
  const c = config;
  if (els.envRow) {
    for (const btn of $$(".env-btn", els.envRow)) {
      const on = btn.dataset.env === c.environment;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
  }
  if (els.durationRow) {
    for (const btn of $$(".chip", els.durationRow)) {
      const on = Number(btn.dataset.duration) === c.duration;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
  }
  if (els.lifetimeRow) {
    for (const btn of $$(".chip", els.lifetimeRow)) {
      const on = Number(btn.dataset.lifetime) === c.lifetime;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
  }
  for (const s of SLIDERS) {
    const input = $(`#slider-${s.key}`, els.sliderGrid);
    const out = $(`#out-${s.key}`, els.sliderGrid);
    if (!input) continue;
    input.value = String(c[s.key]);
    if (out) out.textContent = s.fmt(c[s.key]);
    const pct = clamp((c[s.key] - s.min) / (s.max - s.min), 0, 1) * 100;
    input.style.setProperty("--fill", `${pct.toFixed(1)}%`);
  }
  const preset = activePresetId !== "custom" ? PRESETS.find((p) => p.id === activePresetId) : null;
  if (els.customMark) {
    els.customMark.textContent = preset ? "预设" : "自定义";
    els.customMark.classList.toggle("custom", !preset);
  }
  if (els.activeModeBadge) {
    els.activeModeBadge.textContent = preset ? preset.name : "自定义训练";
    els.activeModeBadge.classList.toggle("custom", !preset);
  }
}

function syncSoundUi() {
  const on = !!config.sound;
  if (audio) audio.setEnabled(on);
  if (els.btnSound) {
    els.btnSound.setAttribute("aria-pressed", String(on));
    els.btnSound.setAttribute("aria-label", on ? "关闭音效" : "开启音效");
  }
  if (els.soundLabel) els.soundLabel.textContent = on ? "声音 开" : "声音 关";
  if (els.btnPauseSound) els.btnPauseSound.textContent = `声音：${on ? "开" : "关"}`;
}

function updateLobbyStats() {
  const sum = summarizeHistory(history);
  if (els.statCount) els.statCount.textContent = String(sum.count);
  if (els.statBest) els.statBest.textContent = sum.best ? String(sum.best.score) : "—";
  if (els.statLast) els.statLast.textContent = sum.last ? String(sum.last.score) : "—";
}

function refreshLobby() {
  updateLobbyStats();
  buildPresetList();
  updatePresetSelection();
  syncTuningUi();
  syncSoundUi();
}

function applyConfigChange(patch, opts = {}) {
  config = normalizeConfig({ ...config, ...patch, sound: config.sound }, config);
  activePresetId = findMatchingPreset(config)?.id || "custom";
  savePrefs(config);
  if (phase === "lobby" && scene) scene.setEnvironment(config.environment);
  syncTuningUi();
  updatePresetSelection();
  if (opts.sound !== false && audio && config.sound) audio.ui();
}

function selectPreset(id, silent = false) {
  if (phase !== "lobby") return;
  if (!PRESETS.some((p) => p.id === id)) return;
  if (audio) audio.ensure();
  config = applyPresetToConfig(config, id);
  activePresetId = id;
  savePrefs(config);
  syncTuningUi();
  updatePresetSelection();
  if (!silent) audio.ui();
}

function resetToMatchingPreset() {
  const p = findMatchingPreset(config);
  if (p) selectPreset(p.id);
}

function toggleSound() {
  config = normalizeConfig({ ...config, sound: !config.sound }, config);
  if (session) session.config = { ...session.config, sound: config.sound };
  savePrefs(config);
  if (audio) {
    audio.ensure();
    audio.setEnabled(config.sound);
    if (config.sound) audio.ui();
  }
  syncSoundUi();
}

function bindLobbyEvents() {
  els.btnStart.addEventListener("click", () => {
    if (phase === "lobby" || phase === "result") startSession();
  });

  els.btnSound.addEventListener("click", toggleSound);
  els.btnPauseSound.addEventListener("click", () => {
    toggleSound();
    if (config.sound && audio) audio.ui();
  });

  els.presetList.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-preset]");
    if (!btn) return;
    selectPreset(btn.dataset.preset);
    if (e.detail > 0) btn.blur();
  });
  els.presetList.addEventListener("keydown", (e) => {
    const keys = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const cards = $$(".preset-card", els.presetList);
    const idx = cards.indexOf(document.activeElement);
    if (idx < 0) return;
    e.preventDefault();
    let next = idx;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (idx + 1) % cards.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (idx - 1 + cards.length) % cards.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = cards.length - 1;
    selectPreset(cards[next].dataset.preset);
    cards[next].focus();
  });

  if (els.envRow) {
    els.envRow.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-env]");
      if (!btn) return;
      const id = btn.dataset.env;
      if (id !== config.environment) applyConfigChange({ environment: id });
      if (e.detail > 0) btn.blur();
    });
  }
  els.durationRow.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-duration]");
    if (!btn) return;
    applyConfigChange({ duration: Number(btn.dataset.duration) });
    if (e.detail > 0) btn.blur();
  });
  els.lifetimeRow.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-lifetime]");
    if (!btn) return;
    applyConfigChange({ lifetime: Number(btn.dataset.lifetime) });
    if (e.detail > 0) btn.blur();
  });
  els.sliderGrid.addEventListener("input", (e) => {
    const input = e.target.closest("input[data-key]");
    if (!input) return;
    applyConfigChange({ [input.dataset.key]: Number(input.value) }, { sound: false });
  });
}

/* ═════════════════════════════════════════════════════════════
   输入：指针锁定 / 兼容模式 / 触控
   ═════════════════════════════════════════════════════════════ */

function applyLook(dx, dy, mult = 1) {
  if (!scene) return;
  if (phase !== "running" && phase !== "countdown" && phase !== "armed") return;
  const k = LOOK_BASE * config.sensitivity * mult;
  let yaw = scene.viewYaw + dx * k;
  let pitch = scene.viewPitch - dy * k;
  if (yaw > 84) yaw = 84;
  if (yaw < -84) yaw = -84;
  if (pitch > 50) pitch = 50;
  if (pitch < -50) pitch = -50;
  scene.setView(yaw, pitch);
  scene.nudgeLook(dx, dy);
}

function requestLockFor(intent) {
  pendingLockIntent = intent;
  phase = "arming";
  clearLockTimer();
  let p = null;
  try {
    p = els.stage.requestPointerLock();
  } catch {
    handleLockFailure();
    return;
  }
  if (p && typeof p.catch === "function") {
    p.catch(() => {
      if (phase === "arming" && pendingLockIntent) handleLockFailure();
    });
  }
  lockTimer = setTimeout(() => {
    if (phase === "arming" && pendingLockIntent) handleLockFailure();
  }, 950);
}

function handleLockFailure() {
  const intent = pendingLockIntent;
  pendingLockIntent = null;
  clearLockTimer();
  if (phase !== "arming") return;
  setInputMode("fallback");
  if (!lockFallbackWarned) {
    lockFallbackWarned = true;
    showToast("当前环境不允许锁定鼠标，已切换兼容模式：按住右键拖动转向，左键击发。", 4200);
  }
  if (audio) audio.ensure();
  beginCountdown(intent === "resume");
}

function bindPointerLockEvents() {
  document.addEventListener("pointerlockchange", () => {
    const locked = document.pointerLockElement === els.stage;
    if (locked) {
      clearLockTimer();
      const intent = pendingLockIntent;
      pendingLockIntent = null;
      setInputMode("pointerlock");
      if (phase === "arming") beginCountdown(intent === "resume");
      return;
    }
    if (inputMode === "pointerlock" && (phase === "running" || phase === "countdown")) {
      pauseGame("locklost");
    }
  });
  document.addEventListener("pointerlockerror", () => {
    if (phase === "arming" && pendingLockIntent) handleLockFailure();
  });

  document.addEventListener("mousemove", (e) => {
    if (inputMode === "pointerlock" && document.pointerLockElement === els.stage) {
      if (phase !== "running" && phase !== "countdown") return;
      const dx = clamp(e.movementX || 0, -180, 180);
      const dy = clamp(e.movementY || 0, -180, 180);
      if (dx || dy) applyLook(dx, dy);
    } else if (inputMode === "fallback" && fallbackDragging && (phase === "running" || phase === "countdown")) {
      const dx = clamp(e.movementX || 0, -180, 180);
      const dy = clamp(e.movementY || 0, -180, 180);
      if (dx || dy) applyLook(dx, dy, 0.92);
    }
  });

  document.addEventListener("mousedown", (e) => {
    if (phase !== "running" && phase !== "countdown") return;
    if (inputMode === "fallback") {
      if (e.button === 2) {
        if (phase === "running" || phase === "countdown") {
          fallbackDragging = true;
          e.preventDefault();
        }
        return;
      }
      if (e.button === 0) {
        if (e.target && e.target.closest && e.target.closest("button")) return;
        e.preventDefault();
        if (phase === "running") attemptFire();
      }
    } else if (inputMode === "pointerlock") {
      if (e.button === 0) {
        if (e.target && e.target.closest && e.target.closest("button")) return;
        e.preventDefault();
        if (phase === "running") attemptFire();
      }
    }
  });
  document.addEventListener("mouseup", (e) => {
    if (e.button === 2) fallbackDragging = false;
  });
  document.addEventListener("contextmenu", (e) => {
    if (phase === "running" || phase === "paused" || phase === "countdown" || inputMode === "fallback") e.preventDefault();
  });

  // 触控：在画面上拖动转向
  const isTouchPointer = (e) => e.pointerType === "touch" || e.pointerType === "pen";
  els.stage.addEventListener("pointerdown", (e) => {
    if (inputMode !== "touch" || !isTouchPointer(e)) return;
    if (phase !== "running" && phase !== "countdown") return;
    if (e.target && e.target.closest && e.target.closest("button")) return;
    touchDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    try { els.stage.setPointerCapture(e.pointerId); } catch { /* noop */ }
    e.preventDefault();
  });
  els.stage.addEventListener("pointermove", (e) => {
    if (!touchDrag || e.pointerId !== touchDrag.id) return;
    if (phase !== "running" && phase !== "countdown") return;
    const dx = e.clientX - touchDrag.x;
    const dy = e.clientY - touchDrag.y;
    touchDrag.x = e.clientX;
    touchDrag.y = e.clientY;
    if (dx || dy) applyLook(dx, dy, 2.05);
    e.preventDefault();
  });
  const endTouch = (e) => {
    if (touchDrag && e.pointerId === touchDrag.id) touchDrag = null;
  };
  els.stage.addEventListener("pointerup", endTouch);
  els.stage.addEventListener("pointercancel", endTouch);

  // 触控开火键（pointerdown 降低延迟；键盘通过 keydown 支持）
  els.btnTouchFire.addEventListener("pointerdown", (e) => {
    if (inputMode !== "touch") return;
    e.preventDefault();
    e.stopPropagation();
    if (phase === "running") attemptFire();
  });
  els.btnTouchFire.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (phase === "running") attemptFire();
    }
  });

  els.btnHudPause.addEventListener("click", () => pauseGame("button"));
}

function bindKeyboard() {
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && phase === "lobby" && !e.repeat) {
      const ae = document.activeElement;
      if (!ae || ae === document.body || ae === document.documentElement) {
        e.preventDefault();
        startSession();
      }
    } else if (e.key === "Escape" && !e.repeat) {
      if (phase === "running" || phase === "countdown") {
        if (inputMode === "fallback" || inputMode === "touch") {
          e.preventDefault();
          pauseGame("esc");
        }
      } else if (phase === "result") {
        e.preventDefault();
        closeAarToLobby();
      } else if (phase === "paused" && (inputMode === "fallback" || inputMode === "touch")) {
        e.preventDefault();
        resumeGame();
      }
    }
  });
}

/* ═════════════════════════════════════════════════════════════
   会话准备 / 倒计时 / 暂停
   ═════════════════════════════════════════════════════════════ */

function buildSessionSnapshot(snap) {
  const preset = PRESETS.find((p) => configKey(p) === configKey(snap));
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    config: { ...snap },
    configKey: configKey(snap),
    presetId: preset ? preset.id : null,
    presetName: preset ? preset.name : "自定义训练",
    targets: [],
    totalShots: 0,
    durationSec: 0,
    maxStreak: 0,
    streak: 0,
    lastSide: null,
    lastPitchSign: null,
    nextUid: 1,
    current: null,
    nextSpawnAt: null,
    runStartT: null,
    lastShotAt: -999,
    endReason: null,
  };
}

function prepareSession() {
  clearLockTimer();
  pendingLockIntent = null;
  clearTimeout(toastTimer);
  if (els.toast) els.toast.classList.remove("show");
  if (els.pause) els.pause.hidden = true;
  if (els.aar) els.aar.hidden = true;
  if (els.countdown) els.countdown.hidden = true;
  if (els.lobby) els.lobby.hidden = true;
  if (els.hud) els.hud.hidden = false;
  document.body.classList.remove("mode-lobby");
  els.countdown.classList.remove("go");
  document.body.style.cursor = "";
  phase = "arming";

  config = normalizeConfig(config);
  savePrefs(config);
  session = buildSessionSnapshot(config);
  simT = 0;
  timeScale = 1;
  bot = null;
  countdown = null;
  lastAnalysis = null;
  lastSession = null;
  hudCache.clear();

  if (scene) scene.enterPlay(session.config);
  els.hudPreset.textContent = session.presetName;
  els.hudAcc.textContent = "—";
  els.hudReact.textContent = "—";
  els.hudTempo.textContent = "0.0";
  els.hudFirst.textContent = "—";
  els.hudTargetCount.textContent = "已命中 0";
  els.hudTime.textContent = String(session.config.duration).padStart(2, "0");
  els.hudProgress.style.transform = "scaleX(1)";
  els.hudClock.classList.remove("danger");
  els.hudStatus.textContent = "准备出靶";
  els.hudStatus.className = "wait";
  els.comboNum.textContent = "0";
  els.combo.classList.remove("hot", "bump");
  els.popLayer.innerHTML = "";
  els.reticle.classList.remove("firing", "miss");
  els.hitmarker.classList.remove("show", "first");
  els.offarrow.classList.remove("show");
  els.btnTouchFire.blur();
}

function setPhase(p) {
  phase = p;
}

function startSession(configOverride = null, opts = {}) {
  if (phase !== "lobby" && phase !== "result") return false;
  if (audio) audio.ensure();
  if (configOverride && typeof configOverride === "object") {
    config = normalizeConfig({ ...configOverride, sound: config.sound }, config);
    activePresetId = findMatchingPreset(config)?.id || "custom";
    savePrefs(config);
  }
  if (audio) {
    audio.ensure();
    audio.setEnabled(config.sound);
  }
  if (debugTouch || detectTouch()) applyTouchCopy();
  prepareSession();
  const touch = debugTouch || detectTouch();
  if (touch) {
    setInputMode("touch");
    beginCountdown(false);
    return true;
  }
  if (forceLocked) {
    setInputMode("pointerlock");
    beginCountdown(false);
    return true;
  }
  requestLockFor("start");
  return true;
}

function beginCountdown(resume) {
  clearLockTimer();
  pendingLockIntent = null;
  if (phase === "result" || phase === "lobby") return;
  els.pause.hidden = true;
  const steps = resume ? ["2", "1", "GO"] : ["3", "2", "1", "GO"];
  countdown = {
    resume: !!resume,
    steps,
    idx: -1,
    start: performance.now(),
    goAt: (steps.length - 1) * cdStepMs,
    total: (steps.length - 1) * cdStepMs + cdGoMs,
  };
  phase = "countdown";
  els.countdown.hidden = false;
  els.countdown.classList.remove("go");
  els.countdownLabel.textContent = resume ? "继续" : "准备";
  updateCountdown(performance.now());
  if (scene) scene.setView(scene.viewYaw, scene.viewPitch);
}

function updateCountdown(now) {
  if (!countdown) return;
  const c = countdown;
  const elapsed = now - c.start;
  if (elapsed >= c.total) {
    finishCountdown();
    return;
  }
  const idx = Math.min(c.steps.length - 1, Math.floor(elapsed / cdStepMs));
  const isGo = idx === c.steps.length - 1;
  if (idx !== c.idx) {
    c.idx = idx;
    const label = c.steps[idx];
    els.countdownNum.textContent = label;
    els.countdownLabel.textContent = isGo ? "开火" : c.resume ? "稳住节奏" : "准备";
    els.countdown.classList.toggle("go", isGo);
    els.countdownNum.classList.remove("pop");
    void els.countdownNum.offsetWidth;
    els.countdownNum.classList.add("pop");
    if (audio) audio.tick(isGo);
  }
  const within = isGo
    ? clamp((elapsed - c.goAt) / cdGoMs, 0, 1)
    : clamp((elapsed - idx * cdStepMs) / cdStepMs, 0, 1);
  if (els.countdownArc) els.countdownArc.style.strokeDashoffset = String((COUNTDOWN_CIRC * within).toFixed(1));
}

function finishCountdown() {
  countdown = null;
  els.countdown.hidden = true;
  els.countdown.classList.remove("go");
  if (!session) {
    phase = "lobby";
    return;
  }
  if (session.runStartT === null) {
    session.runStartT = simT;
    session.nextSpawnAt = simT + session.config.delay;
  }
  phase = "running";
  els.hudStatus.className = "wait";
  if (scene) scene.setView(scene.viewYaw, scene.viewPitch);
}

function pauseGame(reason = "manual") {
  if (phase !== "running" && phase !== "countdown") return;
  if (countdown) {
    countdown = null;
    els.countdown.hidden = true;
    els.countdown.classList.remove("go");
  }
  phase = "paused";
  botPausedReset();
  touchDrag = null;
  fallbackDragging = false;
  els.pause.hidden = false;
  updatePauseStats();
  if (audio) audio.ui();
}

function updatePauseStats() {
  if (!session) return;
  const live = getLiveStats();
  const elapsed = session.runStartT !== null ? clamp(simT - session.runStartT, 0, session.config.duration) : 0;
  if (els.pauseElapsed) els.pauseElapsed.textContent = `${Math.round(elapsed)}s`;
  if (els.pauseHits) els.pauseHits.textContent = String(live.hits);
  if (els.pauseAcc) els.pauseAcc.textContent = live.shots > 0 ? pctText(live.accuracy) : "—";
  if (els.pauseStreak) els.pauseStreak.textContent = `×${session.streak || 0}`;
}

function botPausedReset() {
  if (bot) {
    bot.uid = null;
    bot.plan = null;
  }
}

function resumeGame() {
  if (phase !== "paused") return false;
  if (audio) audio.ensure();
  els.pause.hidden = true;
  botPausedReset();
  if (inputMode === "pointerlock" && !forceLocked) {
    requestLockFor("resume");
  } else {
    beginCountdown(true);
  }
  return true;
}

function endFromPause() {
  if (phase !== "paused") return;
  els.pause.hidden = true;
  finishSession("manual");
}

function abandonFromPause() {
  if (phase !== "paused") return;
  els.pause.hidden = true;
  countdown = null;
  bot = null;
  els.countdown.hidden = true;
  session = null;
  phase = "lobby";
  setInputMode("none");
  els.hud.hidden = true;
  els.offarrow.classList.remove("show");
  if (document.pointerLockElement === els.stage) document.exitPointerLock();
  if (scene) scene.enterLobby();
  els.lobby.hidden = false;
  document.body.classList.add("mode-lobby");
  refreshLobby();
  showToast("已放弃本轮，未写入训练记录。", 2400);
}

/* ═════════════════════════════════════════════════════════════
   训练循环：出靶 / 命中 / 漏靶
   ═════════════════════════════════════════════════════════════ */

function pickTargetAngles(forced = null) {
  const cfg = session.config;
  const H = cfg.spreadH;
  const V = cfg.spreadV;
  const D = cfg.drift;
  if (forced && Number.isFinite(forced.yaw) && Number.isFinite(forced.pitch)) {
    return { baseYaw: clamp(forced.yaw, -H, H), basePitch: clamp(forced.pitch, -V, V) };
  }
  const n = session.targets.length;
  const maxYaw = Math.max(0, H - D);
  let side;
  let yawMag;
  if (n === 0) {
    side = Math.random() < 0.5 ? -1 : 1;
    yawMag = maxYaw * (0.22 + 0.2 * Math.random());
  } else {
    side = session.lastSide && Math.random() < 0.66 ? -session.lastSide : Math.random() < 0.5 ? -1 : 1;
    yawMag = maxYaw * (0.18 + 0.82 * Math.sqrt(Math.random()));
  }
  const psign = session.lastPitchSign && Math.random() < 0.6 ? -session.lastPitchSign : Math.random() < 0.5 ? -1 : 1;
  const pMag = n === 0 ? V * (0.25 + 0.35 * Math.random()) : V * (0.12 + 0.88 * Math.sqrt(Math.random()));
  const baseYaw = clamp(side * yawMag, -maxYaw, maxYaw);
  const basePitch = clamp(psign * pMag, -V, V);
  session.lastSide = side === 0 ? session.lastSide : side;
  session.lastPitchSign = psign;
  return { baseYaw, basePitch };
}

function spawnTarget(forced = null) {
  if (!session || !scene) return null;
  const cfg = session.config;
  const angles = pickTargetAngles(forced);
  const target = {
    uid: session.nextUid++,
    spawnT: simT,
    age: 0,
    baseYaw: angles.baseYaw,
    basePitch: angles.basePitch,
    yaw: angles.baseYaw,
    pitch: angles.basePitch,
    shots: 0,
    firstShotAt: null,
    firstShotHit: null,
    driftAmp: cfg.drift,
    driftPeriod: 2.65 + Math.random() * 0.65,
    phase: Math.random() * Math.PI * 2,
    lifetime: cfg.lifetime,
    sizeDeg: cfg.sizeDeg,
    radiusMeters: 0,
    vis: null,
  };
  if (cfg.drift > 0) target.yaw = target.baseYaw + cfg.drift * Math.sin(target.phase);
  session.current = target;
  scene.spawnTarget(target);
  if (audio) audio.spawn();
  return target;
}

function updateCurrentTarget() {
  const t = session.current;
  if (!t) return;
  t.age = simT - t.spawnT;
  if (t.driftAmp > 0) {
    t.yaw = t.baseYaw + t.driftAmp * Math.sin((t.age * Math.PI * 2) / t.driftPeriod + t.phase);
  } else {
    t.yaw = t.baseYaw;
  }
  t.pitch = t.basePitch;
  if (session.config.lifetime > 0 && t.age >= session.config.lifetime) resolveExpire(t);
}

function recordFromTarget(t, status, extra = {}) {
  const ttkMs = status === "hit" ? Math.max(1, Math.round((simT - t.spawnT) * 1000)) : null;
  return {
    uid: t.uid,
    status,
    yaw: round1(t.yaw),
    pitch: round1(t.pitch),
    baseYaw: round1(t.baseYaw),
    basePitch: round1(t.basePitch),
    spawnT: Math.round(t.spawnT * 1000) / 1000,
    resolvedT: Math.round(simT * 1000) / 1000,
    ttkMs,
    shots: t.shots,
    firstShotHit: status === "hit" && t.shots === 1,
    firstShotDelayMs: t.firstShotAt !== null ? Math.round((t.firstShotAt - t.spawnT) * 1000) : null,
    ...extra,
  };
}

function resolveHit(target, isFirst, zone = "torso") {
  if (!session || session.current !== target) return null;
  const record = recordFromTarget(target, "hit", { hitZone: zone });
  session.targets.push(record);
  session.current = null;
  const cfg = session.config;
  session.nextSpawnAt = simT + cfg.delay;
  if (scene) scene.onHitTarget(target, isFirst);
  if (audio) audio.hit(isFirst);
  const ttkText = `${(record.ttkMs / 1000).toFixed(2)}s`;
  const z = zoneLabel(zone);
  showHitmarker(isFirst || zone === "head");
  popupText(`${z ? `${z} · ` : ""}${isFirst ? "首发命中" : "修正命中"}`, ttkText, isFirst ? "first" : "");
  return record;
}

function resolveExpire(target) {
  if (!session || session.current !== target) return null;
  const record = recordFromTarget(target, "expired", { expired: true });
  session.targets.push(record);
  session.current = null;
  session.streak = 0;
  session.nextSpawnAt = simT + session.config.delay;
  if (scene) scene.onExpireTarget(target);
  if (audio) audio.expire();
  updateCombo(false);
  popupText("存续超时", "漏靶", "expired", 70, 36);
  flashReticle("miss");
  return record;
}

function attemptFire() {
  if (phase !== "running" || !session || !scene) return { fired: false, hit: false, reason: "not-running" };
  if (simT - session.lastShotAt < FIRE_COOLDOWN) return { fired: false, hit: false, reason: "cooldown" };
  session.lastShotAt = simT;
  session.totalShots += 1;
  const cfg = session.config;
  const target = session.current;
  const dir = scene.getViewDirection(tmpDir).clone();
  let hit = false;
  let hitZone = null;
  let endPoint = null;
  let targetShots = 0;

  if (target) {
    target.shots += 1;
    targetShots = target.shots;
    if (target.shots === 1) target.firstShotAt = simT;
    dirFromAngles(target.yaw, target.pitch, tmpTargetDir);
    // 人形轮廓命中：把瞄准方向换算成相对靶心的水平/俯仰角差，再套用轮廓多边形（外扩 10%）
    const dx = wrapDeg(scene.viewYaw - target.yaw) * Math.cos(target.pitch * DEG);
    const dy = scene.viewPitch - target.pitch;
    const info = hitTestHumanoid(dx, dy, cfg.sizeDeg);
    hit = info.hit;
    hitZone = info.zone;
    if (hit) {
      const place = targetPlacement(target.pitch, cfg.sizeDeg);
      endPoint = scene.camera.position.clone().addScaledVector(tmpTargetDir, place.distance);
    } else if (target.shots === 1) {
      target.firstShotHit = false;
    }
  }
  if (!endPoint) {
    endPoint = scene.camera.position.clone().addScaledVector(dir, 32);
  }
  scene.triggerFire(endPoint);
  if (audio) audio.shot();
  flashReticle("firing");

  if (hit) {
    const first = target.shots === 1;
    session.streak += 1;
    session.maxStreak = Math.max(session.maxStreak, session.streak);
    resolveHit(target, first, hitZone || "torso");
    updateCombo(true);
  } else {
    session.streak = 0;
    if (audio) audio.miss();
    flashReticle("miss");
    updateCombo(false);
    if (target) popupText("未命中", "MISS", "miss", -58, 40);
    else popupText("空枪", "MISS", "miss", 52, 40);
  }
  return { fired: true, hit, first: hit && targetShots === 1, targetShots, zone: hitZone, streak: session.streak, shots: session.totalShots };
}

function updateBot() {
  if (!bot || phase !== "running" || !session) return;
  const cur = session.current;
  if (!cur) {
    bot.uid = null;
    bot.plan = null;
    return;
  }
  const o = bot.opts;
  if (bot.uid !== cur.uid) {
    bot.uid = cur.uid;
    const idx = session.targets.length;
    const expire = o.expireEvery > 0 && (idx + 1) % o.expireEvery === 0;
    const miss = !expire && o.missEvery > 0 && (idx + 1) % o.missEvery === 0;
    const jitter = (Math.random() * 2 - 1) * o.jitterMs;
    const reactSec = Math.max(0.07, (o.reactionMs + jitter) / 1000);
    bot.plan = {
      expire,
      miss,
      reactAt: cur.spawnT + reactSec,
      stage: 0,
      secondAt: 0,
    };
  }
  const p = bot.plan;
  if (!p || p.expire) return;
  if (p.stage === 0 && simT >= p.reactAt) {
    if (p.miss) {
      scene.setView(cur.yaw + 6.5, cur.pitch + 4.5);
      attemptFire();
      p.stage = 1;
      p.secondAt = simT + o.secondDelayMs / 1000;
    } else {
      scene.setView(cur.yaw, cur.pitch);
      attemptFire();
      p.stage = 2;
    }
  } else if (p.stage === 1 && simT >= p.secondAt) {
    scene.setView(cur.yaw, cur.pitch);
    attemptFire();
    p.stage = 2;
  }
}

function startBot(opts = {}) {
  bot = {
    opts: { reactionMs: 480, jitterMs: 70, missEvery: 0, expireEvery: 0, secondDelayMs: 180, ...opts },
    uid: null,
    plan: null,
  };
  return true;
}

function updateGame(dtReal, now) {
  if (phase !== "running" || !session) return;
  const dtGame = dtReal * timeScale;
  simT += dtGame;
  const cfg = session.config;
  const elapsed = simT - session.runStartT;
  const timeLeft = cfg.duration - elapsed;

  if (timeLeft <= 0) {
    finishSession("time");
    return;
  }
  updateCurrentTarget();
  if (!session.current && !debugNoAutoSpawn && simT >= session.nextSpawnAt) {
    if (timeLeft > 0.55) {
      spawnTarget();
    } else {
      session.nextSpawnAt = Infinity;
    }
  }
  updateBot();
  if (phase === "running" && session.runStartT !== null) {
    session.sessionElapsed = simT - session.runStartT;
  }
}

function getLiveStats() {
  if (!session) return { hits: 0, expired: 0, resolved: 0, shots: 0, accuracy: 0, avgMs: null, tempo: 0, firstHits: 0, firstAcc: 0 };
  const list = session.targets;
  const hitList = list.filter((t) => t.status === "hit");
  const resolved = list.length;
  const shots = session.totalShots;
  const reactions = hitList.map((t) => t.ttkMs).filter((v) => Number.isFinite(v) && v > 0);
  const avgMs = reactions.length ? reactions.reduce((a, b) => a + b, 0) / reactions.length : null;
  const elapsed = session.runStartT !== null ? clamp(simT - session.runStartT, 0, session.config.duration) : 0;
  const firstHits = hitList.filter((t) => t.shots === 1).length;
  return {
    hits: hitList.length,
    expired: list.filter((t) => t.status === "expired").length,
    resolved,
    shots,
    accuracy: shots > 0 ? hitList.length / shots : 0,
    avgMs,
    tempo: elapsed > 0.25 ? hitList.length / (elapsed / 60) : 0,
    firstHits,
    firstAcc: resolved > 0 ? firstHits / resolved : 0,
  };
}

/* ═════════════════════════════════════════════════════════════
   特效 DOM：飘字 / 命中标记 / 准星
   ═════════════════════════════════════════════════════════════ */

function flashReticle(kind) {
  if (!els.reticle) return;
  els.reticle.classList.remove("firing", "miss");
  void els.reticle.offsetWidth;
  if (kind) els.reticle.classList.add(kind);
}

function showHitmarker(first) {
  if (!els.hitmarker) return;
  els.hitmarker.classList.remove("show", "first");
  void els.hitmarker.offsetWidth;
  els.hitmarker.classList.add("show");
  if (first) els.hitmarker.classList.add("first");
}

function popupHtml(small, big) {
  return `<small>${esc(small)}</small>${esc(big)}`;
}

function popupText(small, big, cls = "", dx = null, dy = null) {
  if (!els.popLayer) return;
  const el = document.createElement("span");
  el.className = `hitpop${cls ? ` ${cls}` : ""}`;
  el.innerHTML = popupHtml(small, big);
  const x = dx === null ? Math.random() * 140 - 70 : dx;
  const y = dy === null ? -(32 + Math.random() * 42) : -Math.abs(dy);
  el.style.left = `calc(50% + ${x.toFixed(0)}px)`;
  el.style.top = `calc(50% + ${y.toFixed(0)}px)`;
  els.popLayer.appendChild(el);
  const remove = () => el.remove();
  el.addEventListener("animationend", remove, { once: true });
  setTimeout(remove, 1100);
}

function updateCombo(bump) {
  if (!els.combo) return;
  const streak = session ? session.streak || 0 : 0;
  els.comboNum.textContent = String(streak);
  els.combo.classList.toggle("hot", streak >= 3);
  if (bump) {
    els.combo.classList.remove("bump");
    void els.combo.offsetWidth;
    els.combo.classList.add("bump");
  }
}

/* ═════════════════════════════════════════════════════════════
   结束本轮 + 保存 + 复盘
   ═════════════════════════════════════════════════════════════ */

function finishSession(reason = "time") {
  if (!session) return false;
  if (!["running", "paused", "countdown", "arming"].includes(phase)) return false;
  clearLockTimer();
  pendingLockIntent = null;
  if (countdown) {
    countdown = null;
    els.countdown.hidden = true;
    els.countdown.classList.remove("go");
  }
  if (els.pause) els.pause.hidden = true;
  bot = null;
  touchDrag = null;
  fallbackDragging = false;

  // 尚未命中的在途靶不计入靶数；但已打出的空枪 / 未中弹仍留在 totalShots 中
  if (session.current) session.current = null;

  const cfg = session.config;
  let durationSec = 0;
  if (reason === "time") durationSec = cfg.duration;
  else if (session.runStartT !== null) durationSec = clamp(simT - session.runStartT, 0, cfg.duration);
  durationSec = Math.round(durationSec * 100) / 100;

  phase = "result";
  session.endReason = reason;
  // 退出指针锁定（放在 phase 改变之后，pointerlockchange 不会触发暂停）
  if (document.pointerLockElement === els.stage) document.exitPointerLock();
  setInputMode("none");
  els.hud.hidden = true;
  els.offarrow.classList.remove("show");
  els.popLayer.innerHTML = "";

  const preset = PRESETS.find((p) => configKey(p) === session.configKey);
  const saved = {
    id: session.id,
    createdAt: session.createdAt,
    config: { ...cfg },
    configKey: session.configKey,
    presetId: preset ? preset.id : null,
    presetName: preset ? preset.name : "自定义训练",
    targets: session.targets.map((t) => ({ ...t })),
    totalShots: session.totalShots,
    durationSec,
    maxStreak: session.maxStreak,
    endReason: reason,
  };

  const analysis = analyzeSession(saved, history);
  saved.score = analysis.scoreInfo.score;
  saved.grade = analysis.scoreInfo.grade;
  saved.qualified = analysis.qualified;
  saved.metrics = {
    accuracy: analysis.metrics.accuracy,
    avgReactionMs: analysis.metrics.avgReactionMs,
    firstShotAccuracy: analysis.metrics.firstShotAccuracy,
    targetsPerMin: analysis.metrics.targetsPerMin,
    hits: analysis.metrics.hits,
    expired: analysis.metrics.expired,
    resolved: analysis.metrics.resolved,
    shots: analysis.metrics.shots,
    firstShotHits: analysis.metrics.firstShotHits,
  };

  const result = appendSession(saved);
  history = result.history;
  lastSavedOk = result.saved;
  lastAnalysis = analysis;
  lastSession = saved;

  if (scene) scene.enterLobby();
  if (audio) audio.finish();
  refreshLobby();
  openAar(saved, analysis);
  return true;
}

/* ─────────────── 复盘 HTML ─────────────── */

function deltaCell(value, { digits = 1, suffix = "", lowerBetter = false, ref = "较上轮", noPrev = false } = {}) {
  if (noPrev) return `<div class="ledger-delta flat"><span class="delta-text">首轮 · 建立基线</span></div>`;
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return `<div class="ledger-delta flat"><span class="delta-text">上轮无此项数据</span></div>`;
  }
  const v = Number(value);
  const eps = 0.5 * 10 ** -digits;
  if (Math.abs(v) < eps) return `<div class="ledger-delta flat"><span class="arrow">→</span><span class="delta-text">持平</span><span class="delta-ref">${esc(ref)}</span></div>`;
  const good = lowerBetter ? v < 0 : v > 0;
  const arrow = v > 0 ? "↑" : "↓";
  return `<div class="ledger-delta ${good ? "good" : "bad"}"><span class="arrow">${arrow}</span><span class="delta-text">${signed(v, digits)}${suffix}</span><span class="delta-ref">${esc(ref)}</span></div>`;
}

function buildAngleFacts(a) {
  const m = a.metrics;
  const hm = a.heatmap;
  const d = a.diagnostics;
  const cfg = a.config;
  const facts = [];
  const slow = hm.slowCell;
  const fast = hm.fastCell;

  if (m.hits === 0) {
    facts.push({
      text: `<b>本轮没有有效命中</b>，暂时无法比较方位。先按处方把目标放大、间隔拉长，积累 4 个以上命中，热区才具备参考价值。`,
      small: "下一步：先求命中，再求速度。",
    });
  } else if (slow && fast && slow.key !== fast.key && slow.ttkCount >= 2 && fast.ttkCount >= 2 && slow.avgMs - fast.avgMs >= 90) {
    facts.push({
      text: `<b>慢区：${slow.label}</b> 平均 ${(slow.avgMs / 1000).toFixed(2)}s（${slow.n} 靶），比最快的「${fast.label}」慢 ${((slow.avgMs - fast.avgMs) / 1000).toFixed(2)}s。`,
      small: "靶标出现在这个方位时，先把视角甩到位，再让准星落稳。",
    });
  } else if (hm.eligibleCount >= 2) {
    facts.push({
      text: `<b>各扇区比较均衡</b> 最快与最慢扇区只差 ${slow && fast ? ((slow.avgMs - fast.avgMs) / 1000).toFixed(2) : "0.00"}s，没有明显拖后腿的方位。`,
      small: "可以继续用大张角或漂移增加变化，避免只练舒适区。",
    });
  } else {
    facts.push({
      text: `<b>扇区样本还偏少</b> 本轮命中 ${m.hits} 个，至少每个扇区 2 靶后，慢区判断才可靠。`,
      small: `当前水平 ±${cfg.spreadH}°、俯仰 ±${cfg.spreadV}°，共 9 个扇区。`,
    });
  }

  const lat = d.lateral;
  if (lat.leftN >= 2 && lat.rightN >= 2) {
    const diff = lat.rightAvgMs - lat.leftAvgMs;
    const abs = Math.abs(diff);
    if (abs >= 60) {
      facts.push({
        text: `<b>${diff > 0 ? "右侧" : "左侧"}稍慢</b> 右 ${(lat.rightAvgMs / 1000).toFixed(2)}s / 左 ${(lat.leftAvgMs / 1000).toFixed(2)}s，相差 ${(abs / 1000).toFixed(2)}s。`,
        small: `样本：左 ${lat.leftN} 靶、右 ${lat.rightN} 靶；差距 ≥0.10s 时会写入处方。`,
      });
    } else {
      facts.push({
        text: `<b>左右侧基本对称</b> 右 ${(lat.rightAvgMs / 1000).toFixed(2)}s / 左 ${(lat.leftAvgMs / 1000).toFixed(2)}s，仅差 ${(abs / 1000).toFixed(2)}s。`,
        small: `样本：左 ${lat.leftN} 靶、右 ${lat.rightN} 靶。`,
      });
    }
  } else {
    facts.push({
      text: `<b>左右对比样本不足</b> 左侧 ${lat.leftN} 靶、右侧 ${lat.rightN} 靶（各需 ≥2 靶）。`,
      small: `把水平张角保持在 ±30° 以上，更容易同时练到两侧。`,
    });
  }

  const ver = d.vertical;
  if (ver.upN >= 2 && ver.downN >= 2) {
    const diff = ver.upAvgMs - ver.downAvgMs;
    const abs = Math.abs(diff);
    if (abs >= 60) {
      facts.push({
        text: `<b>${diff > 0 ? "上半区" : "下半区"}稍慢</b> 上 ${(ver.upAvgMs / 1000).toFixed(2)}s / 下 ${(ver.downAvgMs / 1000).toFixed(2)}s，相差 ${(abs / 1000).toFixed(2)}s。`,
        small: `样本：上 ${ver.upN} 靶、下 ${ver.downN} 靶；差距 ≥0.09s 时会写入处方。`,
      });
    } else {
      facts.push({
        text: `<b>上下方向较均衡</b> 上 ${(ver.upAvgMs / 1000).toFixed(2)}s / 下 ${(ver.downAvgMs / 1000).toFixed(2)}s，仅差 ${(abs / 1000).toFixed(2)}s。`,
        small: `样本：上 ${ver.upN} 靶、下 ${ver.downN} 靶。`,
      });
    }
  } else {
    const upN = ver.upN;
    const downN = ver.downN;
    facts.push({
      text: `<b>上下对比样本不足</b> 上 ${upN} 靶、下 ${downN} 靶（各需 ≥2 靶）。`,
      small: `当前俯仰张角 ±${cfg.spreadV}°，可保持或适度加大到 ±${Math.min(28, cfg.spreadV + 4)}°。`,
    });
  }

  if (m.expired > 0) {
    facts.push({
      text: `<b>漏靶 ${m.expired} 个</b> 占已完成靶的 ${Math.round(m.expiredRate * 100)}%。`,
      small: cfg.lifetime > 0
        ? `当前存续 ${cfg.lifetime}s；先保证“出现即处理”，再考虑收紧时间。`
        : "存续已设为不限，漏靶说明大角度找靶偏慢：先收窄张角，或主动看视轴雷达预判。",
    });
  } else {
    facts.push({
      text: `<b>零漏靶</b> 本轮每个出现的靶标都在存续内被处理。`,
      small: cfg.lifetime > 0 ? `当前存续 ${cfg.lifetime}s，节奏留有余量。` : "存续不限；可以尝试逐档收紧存续时间。",
    });
  }
  return facts.slice(0, 4);
}

function buildAarHtml(saved, a) {
  const m = a.metrics;
  const scoreInfo = a.scoreInfo;
  const c = a.comparisons;
  const cfg = a.config;
  const roundNo = history.length;
  const presetName = saved.presetName || a.presetName || "自定义训练";
  const accPct = pctText(m.accuracy);
  const firstPct = pctText(m.firstShotAccuracy);
  const avgSec = m.avgReactionMs === null ? "—" : (m.avgReactionMs / 1000).toFixed(2);
  const noPrev = c.isFirst;

  const stampChar = a.qualified ? scoreInfo.grade : "–";
  const stampClass = a.qualified ? `grade-${scoreInfo.grade}` : "grade-provisional";

  /* 标题与参数摘要 */
  const envName = ENVIRONMENTS.find((e) => e.id === cfg.environment)?.name || ENVIRONMENTS[0].name;
  const lifetimeText = cfg.lifetime > 0 ? `存续 ${cfg.lifetime}s` : "存续不限";
  const meta = `${envName} · ${formatClock(saved.createdAt)} · ${Math.round(saved.durationSec)}s · 角径 ${cfg.sizeDeg.toFixed(1)}° · 张角 ±${cfg.spreadH}° / ±${cfg.spreadV}° · 间隔 ${cfg.delay.toFixed(2)}s · ${lifetimeText}${cfg.drift > 0 ? ` · 漂移 ±${cfg.drift}°` : " · 固定靶"}`;

  /* 评分标签 */
  let scoreBadge = "";
  if (c.isPB) scoreBadge = `<span class="pb-tag">NEW BEST · 刷新个人最佳</span>`;
  else if (c.isFirst && a.qualified) scoreBadge = `<span class="pb-tag plain">FIRST RUN · 基线已建立</span>`;
  else if (!a.qualified) scoreBadge = `<span class="pb-tag plain">热身轮 · 样本不足</span>`;
  else if (c.bestPrior) scoreBadge = `<span class="pb-tag plain">历史最佳 ${c.bestPrior.score} 分</span>`;

  /* 评分构成 */
  const compRows = scoreInfo.components.map((comp) => `
    <div class="comp-row" title="${comp.label}：单项 ${comp.scoreText} 分 × 权重 ${comp.weight}% = ${comp.contribution} 分">
      <span class="comp-label">${comp.label}<small>${comp.weight}%</small></span>
      <span class="comp-track"><i style="width:${clamp(comp.score, 0, 100).toFixed(1)}%"></i></span>
      <span class="comp-val"><b>${comp.scoreText}</b><small>+${comp.contribution}</small></span>
    </div>`).join("");

  /* 四项核心指标 */
  const dp = c.deltaPrev;
  const ledger = `
    <div class="ledger-cell">
      <div class="ledger-label"><span>命中率</span><small>命中 ${m.hits} / 射击 ${m.shots} 发</small></div>
      <div class="ledger-value">${Math.round(m.accuracy * 100)}<small>%</small></div>
      ${deltaCell(dp ? dp.accuracy : null, { digits: 1, suffix: "pt", noPrev })}
    </div>
    <div class="ledger-cell">
      <div class="ledger-label"><span>平均反应</span><small>${m.hits} 个命中靶</small></div>
      <div class="ledger-value">${avgSec}<small>${m.avgReactionMs === null ? "" : "s"}</small></div>
      ${deltaCell(dp && dp.reactionMs !== null ? dp.reactionMs / 1000 : null, { digits: 2, suffix: "s", lowerBetter: true, noPrev })}
    </div>
    <div class="ledger-cell">
      <div class="ledger-label"><span>效率</span><small>每命中 1 靶耗 ${m.avgShotsPerHit.toFixed(1)} 发</small></div>
      <div class="ledger-value">${m.targetsPerMin.toFixed(1)}<small>靶/分</small></div>
      ${deltaCell(dp ? dp.targetsPerMin : null, { digits: 1, noPrev })}
    </div>
    <div class="ledger-cell">
      <div class="ledger-label"><span>首发精度</span><small>首发命中 ${m.firstShotHits} / ${m.resolved} 靶</small></div>
      <div class="ledger-value">${Math.round(m.firstShotAccuracy * 100)}<small>%</small></div>
      ${deltaCell(dp ? dp.firstShot : null, { digits: 1, suffix: "pt", noPrev })}
    </div>`;

  /* 对比说明与徽章 */
  let compareNote;
  if (noPrev) {
    compareNote = "这是你的第一轮训练：评分与指标已作为个人基线保存；下一轮开始，这里会显示与上一次的逐项对比。";
  } else if (c.prev) {
    compareNote = `对比基准：上一轮「${esc(c.prev.presetName)}」${c.prev.sameConfig ? "（参数相同）" : "（参数不同，分数变化仅供参考）"} · ${formatClock(c.prev.createdAt)}。`;
  } else {
    compareNote = "";
  }
  const chips = [];
  if (!a.qualified) chips.push(`<span class="compare-chip warn">样本不足 · 不计入最佳</span>`);
  if (c.isPB) chips.push(`<span class="compare-chip best">NEW BEST · 个人最佳</span>`);
  else if (c.isFirst && a.qualified) chips.push(`<span class="compare-chip best">基线建立 · 首轮</span>`);
  if (c.sameConfigBest) {
    const d = c.sameConfigBest.delta;
    if (d > 0) chips.push(`<span class="compare-chip best">同参数最佳 ${scoreInfo.score} 分 · 本轮刷新</span>`);
    else if (d === 0) chips.push(`<span class="compare-chip">同参数最佳 ${c.sameConfigBest.score} 分 · 追平</span>`);
    else chips.push(`<span class="compare-chip">同参数最佳 ${c.sameConfigBest.score} 分 · 差 ${Math.abs(d)} 分</span>`);
  }
  if (c.prev && !c.prev.sameConfig) chips.push(`<span class="compare-chip warn">上轮参数不同</span>`);
  if (c.bestPrior && !c.isPB && a.qualified) chips.push(`<span class="compare-chip">距历史最佳 ${Math.max(0, c.bestPrior.score - scoreInfo.score)} 分</span>`);
  if (!chips.length) chips.push(`<span class="compare-chip">已保存至本机 · 第 ${roundNo} 轮</span>`);

  /* 图表 */
  const rhythm = renderRhythmChart(saved.targets, m, { maxBars: 32 });
  const rhythmHead = typeof rhythm === "object" ? `${rhythm.totalCount} 靶 · 越低越快` : "";
  const rhythmHtml = typeof rhythm === "object"
    ? `<div class="chart-scroll">${rhythm.svg}</div>
       <figcaption class="chart-caption"><div class="chart-legend">${rhythm.legend}</div><span class="legend-note chart-swipe">左右滑动查看</span></figcaption>`
    : rhythm;

  const trend = renderTrendChart(a.trend, { priorBest: c.bestPrior ? c.bestPrior.score : null });
  const trendHead = typeof trend === "object" ? `近 ${a.trend.length} 轮 · 含本轮` : "";
  const trendLegend = `<span class="legend-item"><i style="background:#102228;border-radius:50%"></i>历史轮次</span><span class="legend-item"><i style="background:#d94b2b;border-radius:50%"></i>本轮</span><span class="legend-item"><i class="legend-dash"></i>此前最佳</span>`;
  const trendHtml = typeof trend === "object"
    ? `<div class="chart-scroll">${trend.svg}</div>
       <figcaption class="chart-caption"><div class="chart-legend">${trendLegend}${a.trend.length === 1 ? '<span class="legend-note">完成下一轮后会连成趋势线</span>' : ""}</div><span class="legend-note chart-swipe">左右滑动查看</span></figcaption>`
    : trend;

  /* 角度热区 */
  const hm = a.heatmap;
  const heatCells = hm.cells.filter((cl) => cl.ttkCount >= 2);
  const minAvg = heatCells.length ? Math.min(...heatCells.map((cl) => cl.avgMs)) : 0;
  const maxAvg = heatCells.length ? Math.max(...heatCells.map((cl) => cl.avgMs)) : 1;
  const hasRealSlow = hm.slowCell && hm.fastCell && hm.slowCell.key !== hm.fastCell.key && hm.slowCell.ttkCount >= 2 && hm.fastCell.ttkCount >= 2 && hm.slowCell.avgMs - hm.fastCell.avgMs >= 100;
  const heatHtml = hm.cells.map((cell) => {
    const isSlow = hasRealSlow && hm.slowCell.key === cell.key;
    if (!cell.n) {
      return `<div class="heat-cell empty" title="本轮未在此扇区出靶">
        <div class="heat-top"><span class="heat-label">${cell.label}</span><span class="heat-n">0 靶</span></div>
        <div class="heat-time">—</div>
        <div class="heat-meta">本轮未出靶</div>
      </div>`;
    }
    const eligible = cell.ttkCount >= 2;
    const intensity = eligible ? clamp((cell.avgMs - minAvg) / Math.max(1, maxAvg - minAvg), 0, 1) : 0;
    const bg = eligible
      ? ` style="background:rgba(217,75,43,${(0.045 + 0.21 * intensity).toFixed(3)})"`
      : ` style="background:rgba(16,34,40,0.018)"`;
    if (cell.ttkCount) {
      return `<div class="heat-cell${isSlow ? " slow" : ""}"${bg} title="${cell.label}：${cell.n} 靶，命中 ${cell.hits}，平均 ${(cell.avgMs / 1000).toFixed(2)}s${cell.expired ? `，漏靶 ${cell.expired}` : ""}">
        <div class="heat-top"><span class="heat-label">${cell.label}</span><span class="heat-n">${cell.n} 靶</span></div>
        <div class="heat-time">${(cell.avgMs / 1000).toFixed(2)}<small>s</small></div>
        <div class="heat-meta">命中 ${cell.hits}/${cell.n}${cell.expired ? ` · 漏 ${cell.expired}` : ""}${cell.first ? ` · 首发 ${cell.first}` : ""}</div>
      </div>`;
    }
    return `<div class="heat-cell expired-only" title="${cell.label}：${cell.n} 靶全部漏靶">
      <div class="heat-top"><span class="heat-label">${cell.label}</span><span class="heat-n">${cell.n} 靶</span></div>
      <div class="heat-time">全部漏靶</div>
      <div class="heat-meta">命中 0/${cell.n}${cell.shots ? ` · 出枪 ${cell.shots}` : ""}</div>
    </div>`;
  }).join("");

  const factsHtml = buildAngleFacts(a).map((f, i) => `
    <li><span class="fact-idx">${String(i + 1).padStart(2, "0")}</span><div class="fact-text">${f.text}${f.small ? `<small>${f.small}</small>` : ""}</div></li>`).join("");

  /* 处方卡 */
  const rxHtml = a.suggestions.map((sug, i) => {
    const patchBlock = sug.patchText
      ? `<div class="rx-patch">${esc(sug.patchText)}</div>`
      : `<div class="rx-patch habit">不加难度 · 保持当前参数，专注动作细节</div>`;
    return `
      <article class="rx-card${i === 0 ? " primary" : ""}">
        <div class="rx-top"><span class="rx-kicker">${esc(sug.kicker)}</span><span class="rx-num">处方 ${String(i + 1).padStart(2, "0")}</span></div>
        <h4 class="rx-title">${esc(sug.title)}</h4>
        <p class="rx-body">${esc(sug.body)}</p>
        ${patchBlock}
        <button class="rx-btn" type="button" data-aar-action="adopt" data-index="${i}">${esc(sug.actionLabel || "采纳并再练")}</button>
      </article>`;
  }).join("");

  const savedNote = lastSavedOk
    ? `训练记录仅保存在当前浏览器（已有 ${history.length} 轮，最多保留 ${HISTORY_LIMIT} 轮）；清理站点数据或更换设备前不会自动同步。`
    : `本轮成绩已生成，但浏览器未能写入本地存档（可能是隐私模式或存储受限）；关闭页面前请先完成复盘。`;

  return `
    <header class="aar-topline">
      <div>
        <span class="aar-kicker">AFTER ACTION REPORT · 训练复盘</span>
        <h2 id="aar-title">第 ${roundNo} 轮<em>·</em><i>${esc(presetName)}</i></h2>
        <p class="aar-meta">${esc(meta)}</p>
      </div>
      <div class="aar-top-actions">
        <span class="aar-saved">${lastSavedOk ? "已存入本机" : "未能写入本机"}</span>
        <button class="paper-ghost" type="button" data-aar-action="lobby">返回大厅</button>
      </div>
    </header>

    <section class="aar-hero" aria-label="综合评分">
      <div class="aar-scorebox">
        <div class="aar-stamp ${stampClass}" aria-label="${a.qualified ? `评级 ${scoreInfo.grade}` : "样本不足，暂不评级"}"><span>${stampChar}</span><small>${a.qualified ? "评级" : "待定"}</small></div>
        <div class="aar-score-copy">
          <div class="aar-score-line">
            <div class="aar-score-num">${scoreInfo.score}<small>/100 ${a.qualified ? "综合评分" : "参考分 · 不计排名"}</small></div>
            ${scoreBadge}
          </div>
          <p class="aar-headline">${esc(a.summary.headline)}</p>
          <p class="aar-note">${esc(a.summary.note)}</p>
        </div>
      </div>
      <div class="aar-components" aria-label="评分构成">
        ${compRows}
      </div>
    </section>

    <section class="aar-ledger" aria-label="核心指标与上轮对比">
      ${ledger}
    </section>
    <p class="aar-compare-note"><span>${compareNote}</span><span class="compare-chips">${chips.join("")}</span></p>

    <section class="aar-section aar-charts" aria-label="图表">
      <figure class="chart-figure">
        <div class="chart-head"><h4>逐靶节奏</h4><span>${rhythmHead}</span></div>
        ${rhythmHtml}
      </figure>
      <figure class="chart-figure">
        <div class="chart-head"><h4>评分趋势</h4><span>${trendHead}</span></div>
        ${trendHtml}
      </figure>
    </section>

    <section class="aar-section aar-angle" aria-label="角度热区与方位诊断">
      <div class="heat-wrap">
        <div class="section-head"><div class="section-title"><small>ANGLE MAP</small><h3>角度热区 · 平均命中耗时</h3></div><span class="section-note">颜色越深 = 该扇区越慢 · 仅统计命中靶</span></div>
        <div class="heat-labels-top" aria-hidden="true"><span>左</span><span>中</span><span>右</span></div>
        <div class="heat-body">
          <div class="heat-ylabels" aria-hidden="true"><span>上</span><span>中</span><span>下</span></div>
          <div class="heat-grid">${heatHtml}</div>
        </div>
        <div class="heat-foot">分界：水平 ±${Math.round(cfg.spreadH / 3)}° / ±${Math.round((cfg.spreadH * 2) / 3)}°，俯仰 ±${Math.round(cfg.spreadV / 3)}° / ±${Math.round((cfg.spreadV * 2) / 3)}°。颜色与「慢区」只在样本 ≥2 靶的扇区之间比较；单靶格为中性底色，样本量小的格子波动较大，请结合下方处方判断。</div>
      </div>
      <div class="angle-notes">
        <h4>方位诊断</h4>
        <ul class="angle-facts">${factsHtml}</ul>
      </div>
    </section>

    <section class="aar-section" aria-label="提升处方">
      <div class="section-head"><div class="section-title"><small>NEXT ROUND PRESCRIPTION</small><h3>下一轮，练这三件事</h3></div><span class="section-note">每条处方都可单独采纳；评分模型：准确 35% · 反应 35% · 首发 15% · 稳定 15%</span></div>
      <div class="aar-rx-grid">${rxHtml}</div>
    </section>

    <footer class="aar-foot">
      <p class="aar-foot-note">${savedNote}</p>
      <div class="aar-foot-actions">
        <button class="paper-btn-outline" type="button" data-aar-action="lobby">返回大厅改参数</button>
        <button class="paper-btn-primary" type="button" data-aar-action="retry">同参数再练一次</button>
      </div>
    </footer>`;
}

function openAar(saved, analysis) {
  els.aarSheet.innerHTML = buildAarHtml(saved, analysis);
  els.aar.hidden = false;
  els.aarSheet.scrollTop = 0;
  requestAnimationFrame(() => {
    try { els.aarSheet.focus({ preventScroll: true }); } catch { /* noop */ }
  });
}

function closeAarToLobby() {
  if (phase !== "result") return;
  els.aar.hidden = true;
  els.aarSheet.innerHTML = "";
  lastAnalysis = null;
  lastSession = null;
  phase = "lobby";
  setInputMode("none");
  if (scene) {
    scene.setEnvironment(config.environment);
    scene.enterLobby();
  }
  refreshLobby();
  els.lobby.hidden = false;
  els.lobby.scrollTop = 0;
  document.body.classList.add("mode-lobby");
  if (els.btnStart) els.btnStart.focus({ preventScroll: true });
}

function startFromResult(cfgOverride) {
  if (phase !== "result") return;
  const sound = config.sound;
  const nextCfg = normalizeConfig({ ...(cfgOverride || {}), sound }, cfgOverride || {});
  els.aar.hidden = true;
  els.aarSheet.innerHTML = "";
  lastAnalysis = null;
  lastSession = null;
  startSession(nextCfg);
}

function bindAarEvents() {
  els.aarSheet.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-aar-action]");
    if (!btn || phase !== "result") return;
    const action = btn.dataset.aarAction;
    if (audio) {
      audio.ensure();
      if (config.sound) audio.ui();
    }
    if (action === "lobby") {
      closeAarToLobby();
    } else if (action === "retry") {
      const base = lastSession ? { ...lastSession.config } : { ...config };
      startFromResult({ ...base, sound: config.sound });
    } else if (action === "adopt") {
      const idx = Number(btn.dataset.index);
      const sug = lastAnalysis && lastAnalysis.suggestions[idx];
      const base = lastSession ? lastSession.config : config;
      const nextCfg = sug && sug.patch ? { ...base, ...sug.patch, sound: config.sound } : { ...base, sound: config.sound };
      startFromResult(nextCfg);
    }
  });
}

/* ═════════════════════════════════════════════════════════════
   HUD 实时刷新 / 雷达 / 屏外箭头
   ═════════════════════════════════════════════════════════════ */

function paintHud() {
  if (!session) return;
  const cfg = session.config;
  const elapsed = session.runStartT !== null ? clamp(simT - session.runStartT, 0, cfg.duration) : 0;
  const left = Math.max(0, cfg.duration - elapsed);
  const leftInt = Math.ceil(left);
  setCached(els.hudTime, "time", String(leftInt).padStart(2, "0"));
  if (els.hudProgress) els.hudProgress.style.transform = `scaleX(${clamp(left / cfg.duration, 0, 1).toFixed(4)})`;
  if (els.hudClock) els.hudClock.classList.toggle("danger", phase === "running" && left <= 5);

  const live = getLiveStats();
  setCached(els.hudAcc, "acc", live.shots > 0 ? pctText(live.accuracy) : "—");
  setCached(els.hudReact, "react", live.avgMs === null ? "—" : `${(live.avgMs / 1000).toFixed(2)}s`);
  setCached(els.hudTempo, "tempo", live.tempo.toFixed(1));
  setCached(els.hudFirst, "first", live.resolved > 0 ? pctText(live.firstAcc) : "—");
  setCached(els.hudTargetCount, "count", `已命中 ${live.hits}`);

  let status = "";
  let cls = "wait";
  if (phase === "countdown" || phase === "arming") {
    status = "准备出靶";
  } else if (session.current) {
    const t = session.current;
    if (cfg.lifetime > 0) {
      const rem = Math.max(0, cfg.lifetime - t.age);
      status = `靶标存续 ${rem.toFixed(1)}s`;
      cls = rem < 0.6 ? "accent" : "";
    } else {
      status = "常驻靶 · 左键击发";
      cls = "";
    }
  } else if (session.nextSpawnAt === Infinity) {
    status = "本轮即将结束";
  } else if (phase === "running" && session.runStartT !== null) {
    const wait = Math.max(0, (session.nextSpawnAt ?? simT) - simT);
    status = wait <= 0.05 ? "靶标即将出现" : `下一靶 ${wait.toFixed(1)}s 后出现`;
    cls = "wait";
  } else {
    status = "准备出靶";
    cls = "wait";
  }
  setCached(els.hudStatus, "status", status);
  if (els.hudStatus && els.hudStatus.dataset.cls !== cls) {
    els.hudStatus.dataset.cls = cls;
    els.hudStatus.className = cls;
  }
}

function updateOffArrow() {
  if (!els.offarrow || !scene) return;
  if (phase !== "running" || !session || !session.current) {
    els.offarrow.classList.remove("show");
    return;
  }
  const t = session.current;
  const halfV = scene.camera.fov / 2;
  const halfH = radToDeg(Math.atan(Math.tan(degToRad(halfV)) * scene.camera.aspect));
  const dyaw = wrapDeg(t.yaw - scene.viewYaw);
  const dpitch = t.pitch - scene.viewPitch;
  const visible = Math.abs(dyaw) < halfH * 0.84 && Math.abs(dpitch) < halfV * 0.8;
  if (visible) {
    els.offarrow.classList.remove("show");
    return;
  }
  const angle = Math.atan2(dpitch, dyaw);
  const W = window.innerWidth;
  const H = window.innerHeight;
  const rx = Math.max(70, Math.min(W * 0.34, W / 2 - 64));
  const ry = Math.max(70, Math.min(H * 0.31, H / 2 - 82));
  const x = W / 2 + Math.cos(angle) * rx;
  const y = H / 2 - Math.sin(angle) * ry;
  els.offarrow.style.transform = `translate(${(x - 32).toFixed(1)}px, ${(y - 32).toFixed(1)}px)`;
  if (els.offarrowSvg) els.offarrowSvg.style.transform = `rotate(${(-angle * 180 / Math.PI).toFixed(1)}deg)`;
  els.offarrow.classList.add("show");
}

function updateHudLive(now = 0) {
  if (!session) return;
  if (els.hud.hidden) return;
  paintHud();
  if (radar && phase !== "paused" && now - lastRadarAt >= 28) {
    lastRadarAt = now;
    const cfg = session.config;
    const cur = session.current;
    let target = null;
    if (cur) {
      target = {
        yaw: cur.yaw,
        pitch: cur.pitch,
        remaining: cfg.lifetime > 0 ? Math.max(0, cfg.lifetime - cur.age) : null,
        lifetime: cfg.lifetime,
      };
    }
    radar.draw({
      config: cfg,
      cameraYaw: scene.viewYaw,
      cameraPitch: scene.viewPitch,
      target,
      history: session.targets,
      pulse: simT,
    });
  }
  updateOffArrow();
}

/* ═════════════════════════════════════════════════════════════
   主循环
   ═════════════════════════════════════════════════════════════ */

function frame(now) {
  requestAnimationFrame(frame);
  const rawDt = Math.min(0.25, Math.max(0.0005, (now - lastFrameMs) / 1000 || 0.016));
  lastFrameMs = now;

  if (phase === "countdown" && countdown) updateCountdown(now);
  // 训练计时按真实时间推进（避免低帧率时“慢动作”）；场景动效仍然限幅，保证大卡顿时不跳变
  updateGame(rawDt, now);

  // 3D 渲染节流：大厅 30fps、暂停 20fps、复盘背景 15fps；倒计时与训练保持满帧
  let interval = 0;
  if (phase === "lobby") interval = 31;
  else if (phase === "paused") interval = 49;
  else if (phase === "result") interval = 65;
  if (scene && (interval === 0 || now - lastSceneRenderAt >= interval)) {
    const allowAdapt = phase === "running" || phase === "countdown";
    scene.render(Math.min(rawDt, 0.05), now / 1000, rawDt, allowAdapt);
    lastSceneRenderAt = now;
  }
  if (!els.hud.hidden && session) updateHudLive(now);
}

/* ═════════════════════════════════════════════════════════════
   初始化 / 调试 API
   ═════════════════════════════════════════════════════════════ */

function onResize() {
  if (scene) scene.resize();
  if (radar) radar.resize();
}

function resetAllData() {
  clearHistory();
  history = [];
  refreshLobby();
}

function exposeApi() {
  window.__SIGHTLINE__ = {
    version: "1.1.0",
    getState() {
      return {
        phase,
        inputMode,
        forceLocked,
        debugTouch,
        config: { ...config },
        activePresetId,
        historyCount: history.length,
        lastScore: lastAnalysis ? lastAnalysis.scoreInfo.score : null,
        lastSavedOk,
        timeScale,
      };
    },
    getLive() {
      if (!session) return null;
      const cfg = session.config;
      const elapsed = session.runStartT !== null ? clamp(simT - session.runStartT, 0, cfg.duration) : 0;
      return {
        phase,
        simT,
        elapsed,
        timeLeft: Math.max(0, cfg.duration - elapsed),
        target: session.current
          ? {
              uid: session.current.uid,
              age: session.current.age,
              yaw: session.current.yaw,
              pitch: session.current.pitch,
              baseYaw: session.current.baseYaw,
              basePitch: session.current.basePitch,
              shots: session.current.shots,
              spawnT: session.current.spawnT,
            }
          : null,
        nextSpawnAt: session.nextSpawnAt,
        totalShots: session.totalShots,
        streak: session.streak,
        maxStreak: session.maxStreak,
        targets: session.targets.map((t) => ({ ...t })),
        runStartT: session.runStartT,
        config: { ...cfg },
      };
    },
    getView() {
      return scene ? { yaw: scene.viewYaw, pitch: scene.viewPitch } : null;
    },
    getPerf() {
      return scene ? scene.getPerf() : null;
    },
    getHistory() {
      return loadHistory();
    },
    getLastAnalysis() {
      return lastAnalysis;
    },
    setConfig(patch = {}) {
      if (phase !== "lobby") return null;
      applyConfigChange({ ...patch }, { sound: false });
      return { ...config };
    },
    applyPreset(id) {
      selectPreset(id, true);
      return { ...config };
    },
    start(opts = {}) {
      if (opts.forceLocked !== undefined) forceLocked = !!opts.forceLocked;
      if (opts.touch !== undefined) debugTouch = !!opts.touch;
      return startSession(opts.config || null);
    },
    aimAtTarget(offYaw = 0, offPitch = 0) {
      if (!session || !session.current || !scene) return false;
      scene.setView(session.current.yaw + offYaw, session.current.pitch + offPitch);
      return true;
    },
    setView(yaw, pitch) {
      if (!scene) return;
      scene.setView(Number(yaw) || 0, Number(pitch) || 0);
    },
    fire() {
      return attemptFire();
    },
    pause() {
      pauseGame("api");
      return phase;
    },
    resume() {
      return resumeGame();
    },
    endSession() {
      if (phase === "running" || phase === "paused") {
        els.pause.hidden = true;
        return finishSession("manual");
      }
      return false;
    },
    closeAar() {
      closeAarToLobby();
      return phase;
    },
    resetData() {
      resetAllData();
      return true;
    },
    debug: {
      setTimeScale(n) {
        const v = Number(n);
        timeScale = Number.isFinite(v) ? clamp(v, 0, 16) : 1;
        return timeScale;
      },
      setForceLocked(v) {
        forceLocked = !!v;
        return forceLocked;
      },
      setTouch(v) {
        debugTouch = !!v;
        return debugTouch;
      },
      setLowFx(v) {
        if (scene) scene.setLowFx(!!v);
        return !!v;
      },
      setAdaptive(v) {
        if (scene) scene.setAdaptive(!!v);
        return !!v;
      },
      setFastCountdown(v) {
        cdStepMs = v ? 100 : 620;
        cdGoMs = v ? 50 : 380;
        return cdStepMs;
      },
      setNoAutoSpawn(v) {
        debugNoAutoSpawn = !!v;
        return debugNoAutoSpawn;
      },
      startBot(opts) {
        return startBot(opts || {});
      },
      stopBot() {
        bot = null;
        return true;
      },
      /** 仅在 running 且当前没有靶时，立即在指定方位生成一个靶（用于命中/边界测试） */
      forceSpawn(yaw, pitch) {
        if (phase !== "running" || !session || session.current) return false;
        session.nextSpawnAt = Infinity;
        spawnTarget({ yaw: Number(yaw) || 0, pitch: Number(pitch) || 0 });
        session.nextSpawnAt = simT + session.config.delay;
        return true;
      },
      /** 直接以给定配置开始一局并跳过倒计时（仅自动化/截图使用；正常流程仍为标准入口） */
      fastStart(cfgOverride = null) {
        if (phase !== "lobby" && phase !== "result") return false;
        if (cfgOverride) config = normalizeConfig({ ...config, ...cfgOverride, sound: config.sound }, config);
        activePresetId = findMatchingPreset(config)?.id || "custom";
        prepareSession();
        setInputMode("pointerlock");
        // 跳过倒计时进入 running
        countdown = null;
        els.countdown.hidden = true;
        if (session) {
          session.runStartT = simT;
          session.nextSpawnAt = simT + session.config.delay;
        }
        phase = "running";
        return true;
      },
    },
  };
}

function init() {
  // 检查 WebGL 支持（场景构造失败时给出可理解的降级说明）
  try {
    scene = new RangeScene(els.stage);
  } catch (err) {
    console.error("SIGHTLINE WebGL init failed:", err);
    els.webglFallback.hidden = false;
    els.lobby.hidden = true;
    els.btnStart.disabled = true;
    return;
  }

  radar = new Radar(els.radarCanvas);
  audio = new RangeAudio();
  audio.setEnabled(config.sound);
  activePresetId = findMatchingPreset(config)?.id || "custom";
  history = loadHistory();

  buildTuningUi();
  bindLobbyEvents();
  bindPointerLockEvents();
  bindKeyboard();
  bindAarEvents();

  els.btnResume.addEventListener("click", resumeGame);
  els.btnPauseEnd.addEventListener("click", endFromPause);
  els.btnAbandon.addEventListener("click", abandonFromPause);

  if (detectTouch()) applyTouchCopy();
  refreshLobby();
  scene.setEnvironment(config.environment);
  scene.enterLobby();
  if (els.hud) els.hud.hidden = true;
  if (els.aar) els.aar.hidden = true;
  if (els.pause) els.pause.hidden = true;
  if (els.countdown) els.countdown.hidden = true;
  document.body.classList.add("mode-lobby");
  setInputMode("none");
  onResize();
  window.addEventListener("resize", onResize);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && (phase === "running" || phase === "countdown")) pauseGame("hidden");
  });

  exposeApi();
  lastFrameMs = performance.now();
  requestAnimationFrame(frame);
}

init();