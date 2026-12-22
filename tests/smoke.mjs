/**
 * smoke.mjs —— 视准 SIGHTLINE 端到端冒烟 / 回归测试（Playwright）
 *
 * 覆盖：
 *   A. HTTP 启动、离线 file:// 启动、零控制台错误
 *   B. 大厅：预设切换、参数微调、声音开关、键盘方向键、偏好持久化
 *   C. 原生起局流程（无头环境自动降级为兼容模式）：HUD、真实左键击发、右键拖动转向、
 *      ESC 暂停/恢复、时间冻结、手动结束生成热身复盘
 *   D. 命中数学与边界：首发命中、1.3° 在 1.5° 角径内命中、1.8° 未命中、冷却、修正命中、
 *      空枪、屏外目标箭头、视轴雷达绘制、HUD 实时值与连击
 *   E. 完整训练（自动驾驶）：首轮复盘、同参数再练、进步对比与个人最佳、处方采纳、
 *      返回大厅统计、刷新后本地存档仍在
 *   F. 移动端 390×844 触控：文案切换、拖动转向、开火按钮、暂停/恢复、复盘无横向溢出
 *
 * 运行：node tests/smoke.mjs  （未启动服务器时会自动在 127.0.0.1:8795 启动）
 */
import fs from "node:fs";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT || 8795);
const BASE = process.env.BASE || `http://127.0.0.1:${PORT}/index.html`;
const FILE_URL = pathToFileURL(join(ROOT, "index.html")).href;
const PW_CANDIDATES = [
  process.env.PLAYWRIGHT_PATH,
  join(ROOT, "node_modules/playwright/index.mjs"),
].filter(Boolean);

let chromium = null;
let pwSource = "";
for (const c of PW_CANDIDATES) {
  if (existsSync(c)) {
    try {
      const mod = await import(pathToFileURL(c).href);
      if (mod.chromium) {
        chromium = mod.chromium;
        pwSource = c;
        break;
      }
    } catch { /* try next */ }
  }
}
if (!chromium) {
  try {
    const mod = await import("playwright");
    if (mod.chromium) { chromium = mod.chromium; pwSource = "playwright"; }
  } catch { /* ignore */ }
}
if (!chromium) {
  console.error("找不到 Playwright。请安装 playwright，或设置 PLAYWRIGHT_PATH 指向 playwright/index.mjs");
  process.exit(2);
}

/* ─────────────── 自动启动本地服务器 ─────────────── */

let serverProc = null;
async function ping() {
  try {
    const r = await fetch(BASE, { signal: AbortSignal.timeout(1200) });
    return r.ok;
  } catch {
    return false;
  }
}
async function ensureServer() {
  if (await ping()) return;
  serverProc = spawn(process.execPath, ["server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: "ignore",
  });
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (await ping()) return;
  }
  throw new Error(`本地服务器未能在 ${PORT} 端口启动`);
}

/* ─────────────── 断言收集 ─────────────── */

const results = [];
let sectionName = "";
function section(name) {
  sectionName = name;
  console.log(`\n──── ${name} ────`);
}
function check(name, ok, detail = "") {
  const okBool = !!ok;
  results.push({ section: sectionName, name, ok: okBool, detail });
  console.log(`${okBool ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
}
function eq(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}
function approx(actual, expected, eps = 0.02) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= eps;
}
async function waitPhase(page, phase, timeout = 12000) {
  await page.waitForFunction((p) => window.__SIGHTLINE__.getState().phase === p, phase, { timeout });
}
async function api(page, fn, ...args) {
  return page.evaluate(({ fn, args }) => {
    const A = window.__SIGHTLINE__;
    const parts = fn.split(".");
    let target = A;
    for (let i = 0; i < parts.length - 1; i++) target = target[parts[i]];
    return target[parts[parts.length - 1]](...args);
  }, { fn, args });
}

const CLEAR_ONCE = () => {
  try {
    if (!sessionStorage.getItem("__sl_test_boot")) {
      localStorage.clear();
      sessionStorage.setItem("__sl_test_boot", "1");
    }
  } catch { /* file:// 或受限环境 */ }
};

async function openPage(browser, { viewport = { width: 1100, height: 760 }, mobile = false, url = BASE, clear = true } = {}) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    hasTouch: mobile,
    isMobile: mobile,
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => {
    if (m.type() === "error") errs.push("console: " + m.text().slice(0, 240));
  });
  if (clear) await page.addInitScript(CLEAR_ONCE);
  else {
    await page.addInitScript(() => {
      try { sessionStorage.setItem("__sl_test_boot", "1"); } catch { /* noop */ }
    });
  }
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => !!window.__SIGHTLINE__, null, { timeout: 20000 });
  await page.waitForTimeout(320);
  return { ctx, page, errs };
}

async function waitSimAdvance(page, simT, delta = 0.12) {
  await page.waitForFunction(({ s, d }) => {
    const L = window.__SIGHTLINE__.getLive();
    return L && L.simT >= s + d;
  }, { s: simT, d: delta }, { timeout: 8000 });
}

async function setRange(page, key, value) {
  await page.locator(`#slider-${key}`).evaluate((el, v) => {
    el.value = String(v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

const REFLEX = { duration: 30, delay: 0.25, sizeDeg: 1.7, spreadH: 22, spreadV: 10, lifetime: 2.0, drift: 0, sensitivity: 0.9, sound: true, environment: "indoor" };
const REFLEX_KEYS = { duration: 30, delay: 0.25, sizeDeg: 1.7, spreadH: 22, spreadV: 10, lifetime: 2.0, drift: 0 };

await ensureServer();
const browser = await chromium.launch({
  headless: true,
  args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
});

/* ═══════════════ A. 启动与离线 ═══════════════ */

section("A · 启动与离线运行");
try {
  const { ctx, page, errs } = await openPage(browser, { viewport: { width: 1280, height: 800 } });
  const boot = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    const s = A.getState();
    const c = document.getElementById("stage");
    return {
      state: s,
      presets: document.querySelectorAll(".preset-card").length,
      selectedPreset: document.querySelector(".preset-card[aria-checked='true']")?.dataset.preset || null,
      badges: Array.from(document.querySelectorAll(".preset-best")).map((e) => e.textContent),
      lobbyHidden: document.getElementById("lobby").hidden,
      hudHidden: document.getElementById("hud").hidden,
      aarHidden: document.getElementById("aar").hidden,
      canvas: [c.width, c.height],
      sliderCount: document.querySelectorAll("#slider-grid input[type=range]").length,
      durationChips: document.querySelectorAll("#duration-row .chip").length,
      lifetimeChips: document.querySelectorAll("#lifetime-row .chip").length,
      startDisabled: document.getElementById("btn-start").disabled,
      badge: document.getElementById("active-mode-badge").textContent,
      statCount: document.getElementById("stat-count").textContent,
      envBtns: document.querySelectorAll(".env-btn").length,
      envActive: document.querySelector(".env-btn.active")?.dataset.env || null,
      perf: A.getPerf(),
    };
  });
  check("HTTP 启动：进入大厅、默认选中「综合实战」", boot.state.phase === "lobby" && boot.state.activePresetId === "balanced" && boot.selectedPreset === "balanced", `preset=${boot.selectedPreset}`);
  check("大厅元素完整：5 个预设 / 6 个滑杆 / 4 个时长 / 5 个存续档", boot.presets === 5 && boot.sliderCount === 6 && boot.durationChips === 4 && boot.lifetimeChips === 5);
  check("默认配置与「综合实战」一致", eq(boot.state.config, { duration: 60, delay: 0.55, sizeDeg: 1.5, spreadH: 44, spreadV: 20, lifetime: 2.8, drift: 4, sensitivity: 0.9, sound: true, environment: "indoor" }));
  check("初始遮罩状态正确，画布已按视口尺寸初始化", !boot.lobbyHidden && boot.hudHidden && boot.aarHidden && boot.canvas[0] > 100 && boot.canvas[1] > 100, `canvas=${boot.canvas.join("×")}`);
  check("初始训练次数为 0、开始按钮可用", boot.statCount === "0" && boot.startDisabled === false && boot.badge === "综合实战");
  check("场景开关：两个场景按钮，默认选中室内混凝土靶场", boot.envBtns === 2 && boot.envActive === "indoor", `buttons=${boot.envBtns}, active=${boot.envActive}`);
  check("大厅渲染轻量：默认场景 draw calls 控制在 160 以内", boot.perf && boot.perf.calls > 0 && boot.perf.calls < 160 && boot.perf.env === "indoor", `calls=${boot.perf?.calls}, triangles=${boot.perf?.triangles}`);
  check("HTTP 启动无控制台错误", errs.length === 0, errs.join(" ; "));
  await ctx.close();
} catch (err) {
  check("A-Http 启动测试未抛错", false, String(err.stack || err).split("\n").slice(0, 3).join(" | "));
}

try {
  const { ctx, page, errs } = await openPage(browser, { viewport: { width: 1000, height: 680 }, url: FILE_URL });
  const st = await api(page, "getState");
  const cards = await page.locator(".preset-card").count();
  const localOk = await page.evaluate(() => {
    try { localStorage.setItem("__sightline_file_test", "1"); localStorage.removeItem("__sightline_file_test"); return true; } catch { return false; }
  });
  check("离线 file:// 直接打开可用（无需服务器/网络）", st.phase === "lobby" && cards === 5, `phase=${st.phase}, cards=${cards}`);
  check("file:// 下本机存档可写、无控制台错误", localOk && errs.length === 0, errs.join(" ; "));
  await ctx.close();
} catch (err) {
  check("A-file 离线测试未抛错", false, String(err.stack || err).split("\n").slice(0, 3).join(" | "));
}

/* ═══════════════ B. 大厅交互 ═══════════════ */

section("B · 大厅：预设 / 微调 / 声音 / 键盘 / 偏好持久化");
try {
  const { ctx, page, errs } = await openPage(browser, { viewport: { width: 1280, height: 820 } });
  await api(page, "debug.setLowFx", true);
  await api(page, "debug.setFastCountdown", true);

  await page.locator('[data-preset="calibration"]').click();
  await page.waitForTimeout(80);
  let s = await api(page, "getState");
  check("点击预设「基础校准」：7 个难度字段同步", s.activePresetId === "calibration" && s.config.duration === 45 && s.config.delay === 0.85 && s.config.sizeDeg === 1.9 && s.config.spreadH === 26 && s.config.spreadV === 12 && s.config.lifetime === 4.5 && s.config.drift === 0, JSON.stringify(s.config));
  let ui = await page.evaluate(() => ({
    badge: document.getElementById("active-mode-badge").textContent,
    mark: document.getElementById("custom-mark").textContent,
    durActive: document.querySelector('#duration-row .chip.active')?.dataset.duration,
    lifeActive: document.querySelector('#lifetime-row .chip.active')?.dataset.lifetime,
    h: document.getElementById("slider-spreadH").value,
    checked: document.querySelectorAll('.preset-card[aria-checked="true"]').length,
  }));
  check("预设选择同步到标签、按钮、滑杆与单选状态", ui.badge === "基础校准" && ui.mark === "预设" && ui.durActive === "45" && ui.lifeActive === "4.5" && ui.h === "26" && ui.checked === 1, JSON.stringify(ui));

  // 微调：滑杆 / 时长 / 存续 / 灵敏度
  await setRange(page, "spreadH", 58);
  await setRange(page, "sizeDeg", 2.0);
  await setRange(page, "sensitivity", 1.5);
  await page.locator('#duration-row [data-duration="90"]').click();
  await page.locator('#lifetime-row [data-lifetime="0"]').click();
  await page.waitForTimeout(60);
  s = await api(page, "getState");
  ui = await page.evaluate(() => ({
    badge: document.getElementById("active-mode-badge").textContent,
    mark: document.getElementById("custom-mark").textContent,
    markCls: document.getElementById("custom-mark").className,
    checked: document.querySelectorAll('.preset-card[aria-checked="true"]').length,
    outH: document.getElementById("out-spreadH").textContent,
    outLife: document.getElementById("out-lifetime")?.textContent,
    outSize: document.getElementById("out-sizeDeg").textContent,
    fill: document.getElementById("slider-spreadH").style.getPropertyValue("--fill"),
    lifeActive: document.querySelector('#lifetime-row .chip.active')?.dataset.lifetime,
    durActive: document.querySelector('#duration-row .chip.active')?.dataset.duration,
  }));
  check("修改任意参数 → 自动变为自定义", s.activePresetId === "custom" && s.config.spreadH === 58 && s.config.sizeDeg === 2.0 && s.config.sensitivity === 1.5 && s.config.duration === 90 && s.config.lifetime === 0, JSON.stringify({ spreadH: s.config.spreadH, size: s.config.sizeDeg, sens: s.config.sensitivity, duration: s.config.duration, life: s.config.lifetime }));
  check("自定义状态与输出文案同步", ui.badge === "自定义训练" && ui.mark === "自定义" && ui.markCls.includes("custom") && ui.checked === 0 && ui.outH === "±58°" && ui.outSize === "2.0°" && ui.lifeActive === "0" && ui.durActive === "90" && parseFloat(ui.fill) > 70, JSON.stringify(ui));

  // 切换射击场景：只换环境，不改变预设 / 难度 / 分数口径
  await page.locator('[data-env="town"]').click();
  await page.waitForTimeout(260);
  s = await api(page, "getState");
  const envUi = await page.evaluate(() => ({
    active: document.querySelector(".env-btn.active")?.dataset.env || null,
    townPressed: document.querySelector('[data-env="town"]').getAttribute("aria-pressed"),
    perfEnv: window.__SIGHTLINE__.getPerf()?.env,
    badge: document.getElementById("active-mode-badge").textContent,
    selected: document.querySelectorAll('.preset-card[aria-checked="true"]').length,
  }));
  check("点击「城镇街区靶场」：场景切换，自定义参数与预设识别不受影响", s.config.environment === "town" && s.activePresetId === "custom" && s.config.spreadH === 58 && envUi.active === "town" && envUi.townPressed === "true" && envUi.perfEnv === "town" && envUi.badge === "自定义训练" && envUi.selected === 0, JSON.stringify({ env: s.config.environment, active: envUi.active, perf: envUi.perfEnv, badge: envUi.badge }));

  // 声音开关
  await page.locator("#btn-sound").click();
  await page.waitForTimeout(50);
  let sound = await page.evaluate(() => ({ pressed: document.getElementById("btn-sound").getAttribute("aria-pressed"), label: document.getElementById("sound-label").textContent, on: window.__SIGHTLINE__.getState().config.sound }));
  check("声音开关：关闭后状态、文案、aria 同步", sound.pressed === "false" && sound.label === "声音 关" && sound.on === false, JSON.stringify(sound));
  await page.locator("#btn-sound").click();
  await page.waitForTimeout(50);

  // 选预设保留灵敏度与声音
  await page.locator('[data-preset="flick"]').click();
  await page.waitForTimeout(80);
  s = await api(page, "getState");
  check("选择「甩枪视野」：套用预设但保留灵敏度 1.5、声音偏好与城镇场景", s.activePresetId === "flick" && s.config.spreadH === 65 && s.config.sizeDeg === 1.5 && s.config.duration === 45 && s.config.sensitivity === 1.5 && s.config.sound === true && s.config.environment === "town", JSON.stringify({ h: s.config.spreadH, size: s.config.sizeDeg, sens: s.config.sensitivity, env: s.config.environment }));

  // 键盘方向键切换预设
  await page.locator('[data-preset="flick"]').focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(60);
  const afterDown = await api(page, "getState");
  const focusDown = await page.evaluate(() => document.activeElement?.dataset?.preset || null);
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(60);
  const afterUp = await api(page, "getState");
  check("键盘 ↑↓ 在预设间移动并立即生效（roving tabindex）", afterDown.activePresetId === "balanced" && focusDown === "balanced" && afterUp.activePresetId === "flick", `down=${afterDown.activePresetId}/${focusDown}, up=${afterUp.activePresetId}`);

  // 偏好持久化：刷新后不清空 localStorage（addInitScript 通过 sessionStorage 只清一次）
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => !!window.__SIGHTLINE__, null, { timeout: 20000 });
  await page.waitForTimeout(250);
  s = await api(page, "getState");
  check("刷新后：上次预设、灵敏度、声音与城镇场景偏好保留", s.activePresetId === "flick" && s.config.spreadH === 65 && s.config.sensitivity === 1.5 && s.config.sound === true && s.config.environment === "town" && s.historyCount === 0, JSON.stringify({ preset: s.activePresetId, sens: s.config.sensitivity, sound: s.config.sound, env: s.config.environment }));
  check("B 段无控制台错误", errs.length === 0, errs.join(" ; "));
  await ctx.close();
} catch (err) {
  check("B 段测试未抛错", false, String(err.stack || err).split("\n").slice(0, 4).join(" | "));
}

/* ═══════════════ C. 原生起局 + 兼容模式 + 暂停/恢复/结束 ═══════════════ */

section("C · 原生起局（兼容模式）· 真实鼠标 · 暂停与热身复盘");
try {
  const { ctx, page, errs } = await openPage(browser, { viewport: { width: 1024, height: 640 } });
  await api(page, "debug.setLowFx", true);
  await api(page, "debug.setFastCountdown", true);
  await page.locator("#btn-start").click();
  await page.waitForFunction(() => {
    const s = window.__SIGHTLINE__.getState();
    return s.inputMode === "fallback" && (s.phase === "countdown" || s.phase === "running");
  }, null, { timeout: 5000 });
  await waitPhase(page, "running", 6000);

  const inGame = await page.evaluate(() => ({
    state: window.__SIGHTLINE__.getState(),
    lobbyHidden: document.getElementById("lobby").hidden,
    hudHidden: document.getElementById("hud").hidden,
    bodyCls: document.body.className,
    pauseDisp: getComputedStyle(document.getElementById("btn-hud-pause")).display,
    hintDisp: getComputedStyle(document.querySelector(".hud-fallback-hint")).display,
    lockHintDisp: getComputedStyle(document.querySelector(".hud-lock-hint")).display,
    presetText: document.getElementById("hud-preset").textContent,
    toast: document.getElementById("toast").textContent,
    ariaCd: document.getElementById("countdown").hidden,
  }));
  check("点击开始：无头环境无法锁定鼠标 → 自动进入兼容模式", inGame.state.phase === "running" && inGame.state.inputMode === "fallback" && inGame.bodyCls.includes("mode-fallback"), `input=${inGame.state.inputMode}`);
  check("进入训练后大厅隐藏、HUD 显示、预设名称正确", inGame.lobbyHidden && !inGame.hudHidden && inGame.ariaCd && inGame.presetText === "综合实战");
  check("兼容模式提示与暂停按钮出现（锁定提示隐藏）", /block|inline|flex/.test(inGame.hintDisp) && inGame.lockHintDisp === "none" && /flex/.test(inGame.pauseDisp) && inGame.toast.includes("兼容模式"), `pauseDisp=${inGame.pauseDisp}`);

  // 等第一个靶标
  await page.waitForFunction(() => !!window.__SIGHTLINE__.getLive()?.target, null, { timeout: 4000 });
  await page.waitForTimeout(220);
  const hudBefore = await page.evaluate(() => ({
    status: document.getElementById("hud-status").textContent,
    acc: document.getElementById("hud-acc").textContent,
    targets: document.getElementById("hud-target-count").textContent,
    radarPixels: (() => {
      const c = document.getElementById("radar-canvas");
      const ctx2 = c.getContext("2d");
      const d = ctx2.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 12) n++;
      return n;
    })(),
    radarSize: [document.getElementById("radar-canvas").width, document.getElementById("radar-canvas").height],
    offarrowShown: document.getElementById("offarrow").classList.contains("show"),
  }));
  check("HUD 状态显示靶标存续，视轴雷达已绘制", /靶标存续|常驻靶/.test(hudBefore.status) && hudBefore.radarPixels > 300 && hudBefore.radarSize[0] > 100, `status=${hudBefore.status}, radarPx=${hudBefore.radarPixels}`);
  check("初始尚未命中（未开火）", hudBefore.acc === "—" && hudBefore.targets === "已命中 0");

  // API 对准，再用真实左键点击画布击发
  await api(page, "aimAtTarget", 0, 0);
  await page.mouse.click(512, 320);
  await page.waitForTimeout(60);
  let live = await api(page, "getLive");
  const domAfterClick = await page.evaluate(() => ({
    hitmarker: document.getElementById("hitmarker").className,
    popCount: document.querySelectorAll("#pop-layer .hitpop").length,
    combo: document.getElementById("combo-num").textContent,
  }));
  check("真实左键 mousedown 触发击发并命中", live.totalShots === 1 && live.targets.length === 1 && live.targets[0].status === "hit" && live.targets[0].shots === 1 && live.streak === 1, JSON.stringify({ shots: live.totalShots, targets: live.targets.length, streak: live.streak }));
  check("命中反馈：命中标记、飘字与连击 DOM 更新", domAfterClick.hitmarker.includes("show") && domAfterClick.hitmarker.includes("first") && domAfterClick.popCount >= 1 && domAfterClick.combo === "1", JSON.stringify(domAfterClick));
  await page.waitForFunction(() => document.getElementById("hud-acc").textContent === "100%", null, { timeout: 5000 });
  check("HUD 命中率与已命中数刷新", (await page.locator("#hud-acc").textContent()) === "100%" && (await page.locator("#hud-target-count").textContent()) === "已命中 1");

  // 兼容模式：右键拖动转向
  const viewBefore = await api(page, "getView");
  await page.mouse.move(512, 320);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(642, 282, { steps: 5 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(80);
  const viewAfter = await api(page, "getView");
  check("兼容模式右键拖动可转向（yaw 增大、pitch 抬高）", viewAfter.yaw - viewBefore.yaw > 3 && viewAfter.pitch - viewBefore.pitch > 1.5, `yaw ${viewBefore.yaw.toFixed(2)}→${viewAfter.yaw.toFixed(2)}, pitch ${viewBefore.pitch.toFixed(2)}→${viewAfter.pitch.toFixed(2)}`);
  const viewAfter2 = await api(page, "getView");
  await page.mouse.move(512, 320); // 左键不应因单纯移动而击发
  await page.waitForTimeout(80);
  check("未按键的鼠标移动不产生空枪", (await api(page, "getLive")).totalShots === 1 && eq(viewAfter2, viewAfter));

  // ESC 暂停 → 时间冻结
  await page.keyboard.press("Escape");
  await waitPhase(page, "paused", 3000);
  await page.waitForTimeout(120);
  const pauseUi = await page.evaluate(() => ({
    hidden: document.getElementById("pause").hidden,
    hits: document.getElementById("pause-hits").textContent,
    acc: document.getElementById("pause-acc").textContent,
    streak: document.getElementById("pause-streak").textContent,
    elapsed: document.getElementById("pause-elapsed").textContent,
    hudHidden: document.getElementById("hud").hidden,
  }));
  const leftPaused1 = (await api(page, "getLive")).timeLeft;
  await page.waitForTimeout(550);
  const leftPaused2 = (await api(page, "getLive")).timeLeft;
  check("ESC 暂停：遮罩出现、统计快照正确", !pauseUi.hidden && pauseUi.hits === "1" && pauseUi.acc === "100%" && pauseUi.streak === "×1" && /^\d+s$/.test(pauseUi.elapsed) && pauseUi.hudHidden === false, JSON.stringify(pauseUi));
  check("暂停期间计时冻结（剩余时间不变）", approx(leftPaused1, leftPaused2, 0.002), `${leftPaused1.toFixed(3)} → ${leftPaused2.toFixed(3)}`);

  // 继续训练 → 倒计时 → running → 时间重新流动
  await page.locator("#btn-resume").click();
  await waitPhase(page, "running", 5000);
  await page.waitForTimeout(400);
  const leftResumed = (await api(page, "getLive")).timeLeft;
  check("点击继续：经过短倒计时恢复，计时重新流动", leftResumed < leftPaused2 - 0.08, `${leftPaused2.toFixed(2)} → ${leftResumed.toFixed(2)}`);

  // 再次暂停 → 结束并生成复盘（样本不足 → 热身轮）
  await page.keyboard.press("Escape");
  await waitPhase(page, "paused", 3000);
  await page.locator("#btn-pause-end").click();
  await waitPhase(page, "result", 5000);
  await page.waitForTimeout(450);
  const heat = await page.evaluate(() => ({
    aarHidden: document.getElementById("aar").hidden,
    hudHidden: document.getElementById("hud").hidden,
    title: document.getElementById("aar-title")?.textContent || "",
    stamp: document.querySelector(".aar-stamp")?.textContent || "",
    stampCls: document.querySelector(".aar-stamp")?.className || "",
    badge: document.querySelector(".pb-tag")?.textContent || "",
    headline: document.querySelector(".aar-headline")?.textContent || "",
    lockDelta: document.querySelector(".ledger-delta .delta-text")?.textContent || "",
    chips: document.getElementById("aar-sheet").textContent.includes("样本不足"),
    rx: document.querySelectorAll(".rx-card").length,
    footer: document.querySelector(".aar-foot-note")?.textContent || "",
  }));
  const hist = await api(page, "getHistory");
  check("暂停中结束本轮 → 立即生成复盘并写入历史", !heat.aarHidden && heat.hudHidden && heat.title.includes("第 1 轮") && heat.title.includes("综合实战") && hist.length === 1 && hist[0].qualified === false, `hist=${hist.length}, title=${heat.title.trim()}`);
  check("热身轮（样本不足）不误标 S 级：评级为「待定」并标注不计排名", hist[0].targets.length === 1 && hist[0].totalShots === 1 && heat.stamp.includes("–") && heat.stampCls.includes("grade-provisional") && heat.badge.includes("热身轮") && heat.headline.includes("样本还不够"), `${heat.stamp.replace(/\s+/g, "")} / ${heat.badge}`);
  check("热身轮仍给出指标、处方与本地存档说明", heat.lockDelta.includes("首轮") && heat.rx === 3 && heat.chips && heat.footer.includes("已有 1 轮"), `rx=${heat.rx}`);
  check("C 段无控制台错误", errs.length === 0, errs.join(" ; "));
  await ctx.close();
} catch (err) {
  check("C 段测试未抛错", false, String(err.stack || err).split("\n").slice(0, 5).join(" | "));
}

/* ═══════════════ D. 命中数学 / 边界 / 箭头 / 雷达 ═══════════════ */

section("D · 命中判定、冷却、修正命中、空枪、屏外箭头与 HUD");
try {
  const { ctx, page, errs } = await openPage(browser, { viewport: { width: 1000, height: 640 } });
  const cfgD = { duration: 30, delay: 1.5, sizeDeg: 1.5, spreadH: 60, spreadV: 25, lifetime: 0, drift: 0, sensitivity: 0.9, sound: false };
  const started = await page.evaluate((cfg) => {
    const A = window.__SIGHTLINE__;
    A.debug.setLowFx(true);
    A.debug.setNoAutoSpawn(true);
    A.debug.fastStart(cfg);
    const s = A.getState();
    const spawned = A.debug.forceSpawn(10, 0);
    return { phase: s.phase, spawned };
  }, cfgD);
  check("测试起点：快速进入 running，并强制生成 (10°, 0°) 靶", started.phase === "running" && started.spawned === true);
  await page.waitForTimeout(140);

  // 1) 角径 1.5°，偏 1.3° → 应命中（首发）
  const t1 = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.setView(11.3, 0);
    const r = A.fire();
    const L = A.getLive();
    return {
      r, targets: L.targets.map((t) => ({ status: t.status, shots: t.shots, firstShotHit: t.firstShotHit, ttkMs: t.ttkMs, yaw: t.yaw, pitch: t.pitch })),
      totalShots: L.totalShots, streak: L.streak, target: L.target, simT: L.simT,
      hitmarkerCls: document.getElementById("hitmarker").className,
      popFirst: !!document.querySelector("#pop-layer .hitpop.first"),
      reticleCls: document.getElementById("reticle").className,
    };
  });
  check("角径 1.5°：偏离 1.3° 擦边仍算首发命中", t1.r.fired && t1.r.hit && t1.r.first && t1.targets.length === 1 && t1.targets[0].status === "hit" && t1.targets[0].shots === 1 && t1.targets[0].firstShotHit === true && t1.targets[0].ttkMs >= 1, JSON.stringify(t1.r));
  check("命中 DOM 反馈：金色命中标记 / 首发飘字 / 准星后坐 / 连击 1", t1.hitmarkerCls.includes("show") && t1.hitmarkerCls.includes("first") && t1.popFirst && t1.reticleCls.includes("firing") && t1.streak === 1 && t1.target === null, JSON.stringify({ hm: t1.hitmarkerCls, pop: t1.popFirst }));

  // 2) 新靶 (0°, 8°)，偏 1.8° → 未命中；同一帧第二枪被冷却拦截
  await waitSimAdvance(page, t1.simT, 0.12);
  const t2 = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    const spawned = A.debug.forceSpawn(0, 8);
    A.setView(1.8, 8);
    const r1 = A.fire();
    const r2 = A.fire();
    const L = A.getLive();
    return {
      spawned, r1, r2, totalShots: L.totalShots, streak: L.streak, simT: L.simT,
      target: L.target && { yaw: L.target.yaw, pitch: L.target.pitch, shots: L.target.shots },
      missPop: !!document.querySelector("#pop-layer .hitpop.miss"), reticleCls: document.getElementById("reticle").className,
    };
  });
  check("角径 1.5°：偏离 1.8° 判未命中，靶标保留并记 1 发", t2.spawned && t2.r1.fired && t2.r1.hit === false && t2.r1.first === false && t2.r1.targetShots === 1 && t2.target && t2.target.shots === 1 && t2.totalShots === 2 && t2.streak === 0, JSON.stringify(t2.r1));
  check("连续开火冷却：同一模拟时刻第二枪被忽略且不计入射数", t2.r2.fired === false && t2.r2.reason === "cooldown" && t2.totalShots === 2, JSON.stringify(t2.r2));
  check("未命中反馈：MISS 飘字 + 准星 miss 状态", t2.missPop && t2.reticleCls.includes("miss") && !t2.reticleCls.includes("firing"), t2.reticleCls);

  // 3) 等冷却后修正命中（第 2 发）→ 首发命中率受影响、连击重置为 1
  await waitSimAdvance(page, t2.simT, 0.12);
  const t3 = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.setView(0, 8);
    const r = A.fire();
    const L = A.getLive();
    return { r, totalShots: L.totalShots, streak: L.streak, simT: L.simT, targets: L.targets.map((t) => ({ shots: t.shots, firstShotHit: t.firstShotHit, status: t.status })) };
  });
  check("第二发命中：记为修正命中（首发未中），连击从 1 重新开始", t3.r.fired && t3.r.hit && t3.r.first === false && t3.r.targetShots === 2 && t3.targets.length === 2 && t3.targets[1].shots === 2 && t3.targets[1].firstShotHit === false && t3.totalShots === 3 && t3.streak === 1, JSON.stringify(t3.r));
  await page.waitForFunction(() => document.getElementById("hud-acc").textContent === "67%" && document.getElementById("hud-first").textContent === "50%", null, { timeout: 5000 });
  const hud3 = await page.evaluate(() => ({ acc: document.getElementById("hud-acc").textContent, first: document.getElementById("hud-first").textContent, combo: document.getElementById("combo-num").textContent }));
  check("HUD 实时统计：2/3 命中率 67%，首发 1/2 = 50%，连击 1", hud3.acc === "67%" && hud3.first === "50%" && hud3.combo === "1", JSON.stringify(hud3));

  // 4) 屏外箭头 + 雷达 + 大角度首发
  await waitSimAdvance(page, t3.simT, 0.12);
  const spawned4 = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    const ok = A.debug.forceSpawn(48, 18);
    A.setView(0, 0);
    return { ok };
  });
  await page.waitForTimeout(180);
  const arrow = await page.evaluate(() => {
    const el = document.getElementById("offarrow");
    const c = document.getElementById("radar-canvas");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let px = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 12) px++;
    return { shown: el.classList.contains("show"), transform: el.style.transform, rot: el.querySelector("svg").style.transform, radarPx: px, target: window.__SIGHTLINE__.getLive()?.target };
  });
  check("靶标 (48°, +18°) 落在视野外 → 屏外方向箭头出现并旋转", spawned4.ok && arrow.shown && arrow.transform.includes("translate") && /rotate\(/.test(arrow.rot), `${arrow.transform} / ${arrow.rot}`);
  check("视轴雷达持续绘制", arrow.radarPx > 300, `px=${arrow.radarPx}`);
  await page.evaluate(() => window.__SIGHTLINE__.setView(48, 18));
  await page.waitForTimeout(180);
  const arrowHidden = await page.evaluate(() => document.getElementById("offarrow").classList.contains("show"));
  check("视角转向目标后，屏外箭头消失", arrowHidden === false);
  const t4 = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    const r = A.fire();
    const L = A.getLive();
    return { r, totalShots: L.totalShots, streak: L.streak, simT: L.simT, targets: L.targets.map((t) => ({ shots: t.shots, firstShotHit: t.firstShotHit, yaw: t.yaw, pitch: t.pitch, status: t.status })) };
  });
  check("大角度靶 (48°, +18°) 对准后首发命中", t4.r.fired && t4.r.hit && t4.r.first && t4.r.targetShots === 1 && t4.targets.length === 3 && t4.targets[2].yaw === 48 && t4.targets[2].pitch === 18 && t4.totalShots === 4 && t4.streak === 2, JSON.stringify(t4.r));

  // 5) 空枪：无靶时击发计入命中率分母、连击清零、提示「空枪」
  await waitSimAdvance(page, t4.simT, 0.12);
  const t5 = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    const before = A.getLive();
    const r = A.fire();
    const L = A.getLive();
    return { hadTarget: !!before.target, r, totalShots: L.totalShots, streak: L.streak, targets: L.targets.length, drySmall: Array.from(document.querySelectorAll("#pop-layer .hitpop.miss small")).pop()?.textContent || "" };
  });
  check("无靶时击发：计为 1 发射击（空枪），不增加靶数，连击清零", t5.hadTarget === false && t5.r.fired && t5.r.hit === false && t5.totalShots === 5 && t5.streak === 0 && t5.targets === 3 && t5.drySmall === "空枪", JSON.stringify(t5.r));
  await page.waitForFunction(() => document.getElementById("hud-acc").textContent === "60%" && document.getElementById("hud-first").textContent === "67%" && document.getElementById("hud-target-count").textContent === "已命中 3", null, { timeout: 5000 });
  const hud5 = await page.evaluate(() => ({ acc: document.getElementById("hud-acc").textContent, first: document.getElementById("hud-first").textContent, combo: document.getElementById("combo-num").textContent, tempo: document.getElementById("hud-tempo").textContent, react: document.getElementById("hud-react").textContent }));
  check("空枪后 HUD：命中率 3/5 = 60%，首发 2/3 = 67%，连击 0", hud5.acc === "60%" && hud5.first === "67%" && hud5.combo === "0" && /^\d+\.\d$/.test(hud5.tempo), JSON.stringify(hud5));

  // 结束并保存，检查存储成绩
  const ended = await api(page, "endSession");
  await waitPhase(page, "result", 5000);
  await page.waitForTimeout(350);
  const hist = await api(page, "getHistory");
  const saved = hist[0];
  check("结束时丢弃在途靶，已完成的 3 靶 / 5 发 / 3 命中完整写入存档", ended === true && hist.length === 1 && saved.targets.length === 3 && saved.totalShots === 5 && saved.metrics.hits === 3 && approx(saved.metrics.accuracy, 0.6, 0.001), JSON.stringify({ t: saved?.targets?.length, shots: saved?.totalShots, hits: saved?.metrics?.hits }));
  const aarD = await page.evaluate(() => ({
    cells: document.querySelectorAll(".heat-cell").length,
    bars: document.querySelectorAll(".chart-figure:nth-child(1) svg rect").length,
    rx: document.querySelectorAll(".rx-card").length,
    chips: Array.from(document.querySelectorAll(".compare-chip")).map((e) => e.textContent),
  }));
  check("复盘：9 个热区格、逐靶柱、3 条处方正常生成", aarD.cells === 9 && aarD.bars >= 4 && aarD.rx === 3 && aarD.chips.some((t) => t.includes("样本不足")), JSON.stringify({ cells: aarD.cells, bars: aarD.bars, rx: aarD.rx }));
  check("D 段无控制台错误", errs.length === 0, errs.join(" ; "));
  await ctx.close();
} catch (err) {
  check("D 段测试未抛错", false, String(err.stack || err).split("\n").slice(0, 5).join(" | "));
}

/* ═══════════════ D2. 人形轮廓命中分区 ═══════════════ */

section("D2 · 人形靶命中：躯干 / 头部 / 腿部 / 轮廓外");
try {
  const { ctx, page, errs } = await openPage(browser, { viewport: { width: 960, height: 640 } });
  const cfgT = { duration: 30, delay: 1.5, sizeDeg: 1.5, spreadH: 60, spreadV: 25, lifetime: 0, drift: 0, sensitivity: 0.9, sound: false };
  const startInfo = await page.evaluate((cfg) => {
    const A = window.__SIGHTLINE__;
    A.debug.setLowFx(true);
    A.debug.setNoAutoSpawn(true);
    A.debug.fastStart(cfg);
    A.debug.forceSpawn(0, 0);
    A.setView(0, 0);
    const r = A.fire();
    const L = A.getLive();
    return { r, targets: L.targets.map((t) => ({ zone: t.hitZone, shots: t.shots })), simT: L.simT };
  }, cfgT);
  check("胸口中心命中：判定为躯干且为首发", startInfo.r.hit && startInfo.r.first && startInfo.r.zone === "torso" && startInfo.targets.length === 1 && startInfo.targets[0].zone === "torso", JSON.stringify(startInfo.r));

  await waitSimAdvance(page, startInfo.simT, 0.12);
  const headInfo = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.forceSpawn(0, 0);
    A.setView(0, 0.9 * 1.5 * 1.25);
    const r = A.fire();
    const L = A.getLive();
    const pops = Array.from(document.querySelectorAll("#pop-layer .hitpop small")).map((e) => e.textContent);
    return { r, targets: L.targets.map((t) => ({ zone: t.hitZone, shots: t.shots, first: t.firstShotHit })), simT: L.simT, pop: pops[pops.length - 1] || "", totalShots: L.totalShots };
  });
  check("瞄准头部：判定为 head，并记录到该靶命中分区", headInfo.r.hit && headInfo.r.first && headInfo.r.zone === "head" && headInfo.targets.length === 2 && headInfo.targets[1].zone === "head" && headInfo.totalShots === 2, JSON.stringify(headInfo.r));
  check("头部命中飘字带「头部」提示", headInfo.pop.includes("头部"), headInfo.pop);

  await waitSimAdvance(page, headInfo.simT, 0.12);
  const legInfo = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.forceSpawn(0, 0);
    A.setView(0.45, -2.2);
    const r = A.fire();
    const L = A.getLive();
    return { r, targets: L.targets.map((t) => ({ zone: t.hitZone, shots: t.shots })), simT: L.simT, totalShots: L.totalShots };
  });
  check("右腿位置命中：判定为肢体", legInfo.r.hit && legInfo.r.first && legInfo.r.zone === "limb" && legInfo.targets.length === 3 && legInfo.targets[2].zone === "limb" && legInfo.totalShots === 3, JSON.stringify(legInfo.r));

  await waitSimAdvance(page, legInfo.simT, 0.12);
  const gapInfo = await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.forceSpawn(0, 0);
    A.setView(0, -2.0);
    const r = A.fire();
    const L = A.getLive();
    return { r, targets: L.targets.length, totalShots: L.totalShots, streak: L.streak, curShots: L.target?.shots ?? null, simT: L.simT };
  });
  check("两腿之间的空隙与轮廓外判未命中（不再是圆盘判定），靶标保留", gapInfo.r.fired && gapInfo.r.hit === false && gapInfo.targets === 3 && gapInfo.totalShots === 4 && gapInfo.curShots === 1 && gapInfo.streak === 0, JSON.stringify(gapInfo.r));
  check("D2 段无控制台错误", errs.length === 0, errs.join(" ; "));
  await ctx.close();
} catch (err) {
  check("D2 段测试未抛错", false, String(err.stack || err).split("\n").slice(0, 5).join(" | "));
}

/* ═══════════════ E. 完整训练 ×2 + 对比 + 处方 + 存档 ═══════════════ */

section("E · 完整训练、上轮对比、个人最佳、处方采纳与本地存档");
try {
  const { ctx, page, errs } = await openPage(browser, { viewport: { width: 960, height: 640 } });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.setLowFx(true);
    A.debug.setForceLocked(true);
    A.debug.setFastCountdown(true);
  });
  // 第 1 轮：反应稍慢，每 5 靶有一次先失手再修正
  await api(page, "start", { config: REFLEX });
  await waitPhase(page, "running", 7000);
  await api(page, "debug.setTimeScale", 5);
  await api(page, "debug.startBot", { reactionMs: 540, jitterMs: 40, missEvery: 5 });
  await waitPhase(page, "result", 30000);
  await page.waitForTimeout(450);
  const a1 = await api(page, "getLastAnalysis");
  const h1 = await api(page, "getHistory");
  const dom1 = await page.evaluate(() => ({
    title: document.getElementById("aar-title")?.textContent || "",
    pb: document.querySelector(".pb-tag")?.textContent || "",
    flatDeltas: Array.from(document.querySelectorAll(".ledger-delta.flat .delta-text")).map((e) => e.textContent),
    note: document.querySelector(".aar-compare-note")?.textContent || "",
    chips: Array.from(document.querySelectorAll(".compare-chip")).map((e) => e.textContent),
    rx: document.querySelectorAll(".rx-card").length,
    rhythmBars: document.querySelectorAll(".aar-charts .chart-figure:nth-child(1) svg rect").length,
    trendSvg: !!document.querySelector(".aar-charts .chart-figure:nth-child(2) svg"),
    trendPoints: document.querySelectorAll(".aar-charts .chart-figure:nth-child(2) svg g").length,
    cells: document.querySelectorAll(".heat-cell").length,
    facts: document.querySelectorAll(".angle-facts li").length,
    saved: document.querySelector(".aar-saved")?.textContent || "",
    suggestions: Array.from(document.querySelectorAll(".rx-card")).map((e) => ({ title: e.querySelector(".rx-title").textContent, btn: e.querySelector(".rx-btn").textContent })),
  }));
  check("第 1 轮完成：完整训练轮次（≥5 靶）进入排名", a1.qualified === true && a1.comparisons.isFirst === true && a1.comparisons.isPB === false && a1.metrics.resolved >= 5 && h1.length === 1 && h1[0].qualified === true, `targets=${a1.metrics.resolved}, score=${a1.scoreInfo.score}, grade=${a1.scoreInfo.grade}`);
  const meta1 = await page.evaluate(() => document.querySelector(".aar-meta")?.textContent || "");
  check("首轮复盘：第 1 轮标题、室内场景元信息、基线标签、四项「首轮·建立基线」、3 条处方", dom1.title.includes("第 1 轮") && dom1.title.includes("反应冲刺") && meta1.includes("室内混凝土靶场") && dom1.pb.includes("FIRST RUN") && dom1.flatDeltas.length === 4 && dom1.flatDeltas.every((t) => t.includes("首轮")) && dom1.rx === 3 && dom1.note.includes("第一轮训练"), JSON.stringify({ title: dom1.title.trim(), meta: meta1.slice(0, 14), flat: dom1.flatDeltas, rx: dom1.rx }));
  check("首轮复盘：逐靶柱、单点趋势、9 格热区、≥3 条方位诊断、存档状态", dom1.rhythmBars >= 6 && dom1.trendSvg && dom1.trendPoints === 1 && dom1.cells === 9 && dom1.facts >= 3 && dom1.saved.includes("已存入本机"), JSON.stringify({ bars: dom1.rhythmBars, points: dom1.trendPoints, facts: dom1.facts }));
  check("首轮建议卡片都带有可执行按钮", dom1.suggestions.every((s) => s.title && s.btn && s.btn.trim().length >= 4), JSON.stringify(dom1.suggestions.map((s) => s.btn)));

  // 同参数再练：第 2 轮更快、零失误
  await page.locator('[data-aar-action="retry"]').click();
  await page.waitForFunction(() => {
    const s = window.__SIGHTLINE__.getState();
    return s.phase === "running" || s.phase === "countdown";
  }, null, { timeout: 5000 });
  await waitPhase(page, "running", 6000);
  const resetLive = await api(page, "getLive");
  check("点击「同参数再练一次」：新一轮清零，参数保持反应冲刺", resetLive.totalShots === 0 && resetLive.targets.length === 0 && eq(resetLive.config, REFLEX), JSON.stringify({ shots: resetLive.totalShots, h: resetLive.config.spreadH, delay: resetLive.config.delay }));
  await api(page, "debug.setTimeScale", 5);
  await api(page, "debug.startBot", { reactionMs: 310, jitterMs: 25, missEvery: 0 });
  await waitPhase(page, "result", 30000);
  await page.waitForTimeout(500);
  const a2 = await api(page, "getLastAnalysis");
  const h2 = await api(page, "getHistory");
  const dom2 = await page.evaluate(() => ({
    title: document.getElementById("aar-title")?.textContent || "",
    pb: document.querySelector(".pb-tag")?.textContent || "",
    goodDeltas: document.querySelectorAll(".ledger-delta.good").length,
    badDeltas: document.querySelectorAll(".ledger-delta.bad").length,
    note: document.querySelector(".aar-compare-note")?.textContent || "",
    chips: Array.from(document.querySelectorAll(".compare-chip")).map((e) => e.textContent),
    quote: document.querySelector(".aar-headline")?.textContent || "",
    trendPoints: document.querySelectorAll(".aar-charts .chart-figure:nth-child(2) svg g").length,
    legendNote: document.querySelector(".aar-charts .chart-figure:nth-child(2) .chart-caption")?.textContent || "",
    savedRows: document.querySelectorAll(".aar-foot-note").length,
  }));
  check("第 2 轮完成：分数提升、反应更快、刷新个人最佳", h2.length === 2 && a2.comparisons.isFirst === false && a2.comparisons.isPB === true && a2.comparisons.prev.sameConfig === true && a2.scoreInfo.score > a1.scoreInfo.score && a2.comparisons.deltaPrev.score > 0 && a2.comparisons.deltaPrev.reactionMs !== null && a2.comparisons.deltaPrev.reactionMs < 0, `score ${a1.scoreInfo.score}→${a2.scoreInfo.score}, Δms=${a2.comparisons.deltaPrev?.reactionMs?.toFixed(0)}, avg=${Math.round(a1.metrics.avgReactionMs)}→${Math.round(a2.metrics.avgReactionMs)}`);
  check("第 2 轮复盘：NEW BEST 标签、与上轮对比正向 delta、结语与趋势 2 点", dom2.title.includes("第 2 轮") && dom2.pb.includes("NEW BEST") && dom2.goodDeltas >= 2 && dom2.note.includes("上一轮「反应冲刺」") && dom2.note.includes("参数相同") && dom2.trendPoints === 2 && dom2.quote.length > 5, JSON.stringify({ good: dom2.goodDeltas, bad: dom2.badDeltas, points: dom2.trendPoints, quote: dom2.quote }));
  check("第 2 轮复盘：同参数最佳 / 个人最佳徽章", dom2.chips.some((t) => t.includes("NEW BEST")) && dom2.chips.some((t) => t.includes("同参数最佳")), dom2.chips.join(" | "));

  // 采纳第 1 条带参数的处方
  const idx = a2.suggestions.findIndex((s) => s.patch);
  const sug = idx >= 0 ? a2.suggestions[idx] : null;
  check("第 2 轮处方至少有一条带参数补丁", idx >= 0 && sug.patch && sug.patchText, sug ? `${sug.title} → ${sug.patchText}` : "none");
  const expectCfg = sug ? { ...REFLEX, ...sug.patch, sound: true } : null;
  await page.locator(`[data-aar-action="adopt"][data-index="${idx}"]`).click();
  await page.waitForFunction(() => {
    const s = window.__SIGHTLINE__.getState();
    return s.phase === "running" || s.phase === "countdown";
  }, null, { timeout: 5000 });
  await waitPhase(page, "running", 6000);
  const adopted = await api(page, "getState");
  const adoptedLive = await api(page, "getLive");
  const patchOk = expectCfg && ["duration", "delay", "sizeDeg", "spreadH", "spreadV", "lifetime", "drift", "sensitivity", "sound"].every((k) => adopted.config[k] === expectCfg[k]);
  check("点击处方卡按钮：按补丁开新一轮，AAR 关闭、回合清零", patchOk && adoptedLive.totalShots === 0 && adoptedLive.targets.length === 0 && (await page.evaluate(() => document.getElementById("aar").hidden)), JSON.stringify({ config: adopted.config, patch: sug?.patch }));
  // 立即结束这一轮（无靶）→ 热身轮/未评级复盘
  await api(page, "endSession");
  await waitPhase(page, "result", 5000);
  await page.waitForTimeout(400);
  const dom3 = await page.evaluate(() => ({
    title: document.getElementById("aar-title")?.textContent || "",
    stamp: document.querySelector(".aar-stamp")?.textContent || "",
    stampCls: document.querySelector(".aar-stamp")?.className || "",
    badge: document.querySelector(".pb-tag")?.textContent || "",
    headline: document.querySelector(".aar-headline")?.textContent || "",
    chips: Array.from(document.querySelectorAll(".compare-chip")).map((e) => e.textContent),
  }));
  const h3 = await api(page, "getHistory");
  check("零靶提前结束：不崩溃、不评级、不计入最佳，但仍保存为第 3 轮", h3.length === 3 && h3[2].qualified === false && h3[2].targets.length === 0 && dom3.title.includes("第 3 轮") && dom3.stamp.includes("–") && dom3.stampCls.includes("grade-provisional") && dom3.badge.includes("热身轮") && dom3.headline.includes("还没有形成有效命中") && dom3.chips.some((t) => t.includes("样本不足")), JSON.stringify({ stamp: dom3.stamp.replace(/\s+/g, ""), badge: dom3.badge }));

  // 返回大厅：统计只把完整轮次计入最佳与最近评分
  await page.locator('[data-aar-action="lobby"]').first().click();
  await page.waitForTimeout(250);
  const lobby = await page.evaluate(() => ({
    hidden: document.getElementById("lobby").hidden,
    count: document.getElementById("stat-count").textContent,
    best: document.getElementById("stat-best").textContent,
    last: document.getElementById("stat-last").textContent,
    reflexBest: document.querySelector('[data-preset="reflex"] .preset-best')?.textContent || "",
    aarHidden: document.getElementById("aar").hidden,
    hudHidden: document.getElementById("hud").hidden,
    selected: document.querySelector(".preset-card[aria-checked='true']")?.dataset.preset || null,
  }));
  const expectedBest = Math.max(a2.scoreInfo.score, a1.scoreInfo.score);
  check("返回大厅：3 轮已记录，最佳与最近评分取完整轮次（忽略热身轮）", !lobby.hidden && lobby.aarHidden && lobby.hudHidden && lobby.count === "3" && lobby.best === String(expectedBest) && lobby.last === String(a2.scoreInfo.score) && lobby.reflexBest === `最佳 ${expectedBest}`, JSON.stringify(lobby));
  check("返回大厅后配置保留处方参数（自动识别为预设或自定义）", (await api(page, "getState")).config.delay === expectCfg.delay && (await api(page, "getState")).config.spreadH === expectCfg.spreadH);

  // 刷新页面：存档与偏好保留（addInitScript 只清一次）
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => !!window.__SIGHTLINE__, null, { timeout: 20000 });
  await page.waitForTimeout(300);
  const afterReload = await page.evaluate(() => ({
    state: window.__SIGHTLINE__.getState(),
    history: window.__SIGHTLINE__.getHistory().length,
    count: document.getElementById("stat-count").textContent,
    best: document.getElementById("stat-best").textContent,
    reflexBest: document.querySelector('[data-preset="reflex"] .preset-best')?.textContent || "",
    startHidden: document.getElementById("btn-start").disabled,
  }));
  check("刷新页面后：3 轮历史、最佳成绩、处方参数偏好仍在（localStorage）", afterReload.state.historyCount === 3 && afterReload.history === 3 && afterReload.count === "3" && afterReload.best === String(expectedBest) && afterReload.reflexBest === `最佳 ${expectedBest}` && afterReload.state.config.spreadH === expectCfg.spreadH && afterReload.state.config.delay === expectCfg.delay, JSON.stringify({ count: afterReload.count, best: afterReload.best, h: afterReload.state.config.spreadH, delay: afterReload.state.config.delay }));
  check("E 段无控制台错误", errs.length === 0, errs.join(" ; "));
  await ctx.close();
} catch (err) {
  check("E 段测试未抛错", false, String(err.stack || err).split("\n").slice(0, 6).join(" | "));
}

/* ═══════════════ F. 移动端触控 ═══════════════ */

section("F · 移动端 390×844 触控模式");
try {
  const { ctx, page, errs } = await openPage(browser, { viewport: { width: 390, height: 844 }, mobile: true });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.setLowFx(true);
    A.debug.setFastCountdown(true);
  });
  const lobby = await page.evaluate(() => ({
    coarse: matchMedia("(pointer: coarse)").matches,
    lede: document.querySelector(".hero-lede").textContent,
    step1: document.querySelector(".hero-guide .guide-step b").textContent,
    hint: document.querySelector(".start-hint").textContent,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    touchDisp: getComputedStyle(document.getElementById("touch-controls")).display,
    lobbyScrollable: document.getElementById("lobby").scrollHeight > document.getElementById("lobby").clientHeight,
  }));
  check("触屏设备：文案切换为拖动/开火键，无横向溢出", lobby.coarse && lobby.lede.includes("在画面上拖动转向") && lobby.lede.includes("点按右下角开火键") && lobby.step1.includes("点击开始，进入训练场") && lobby.hint.includes("拖动画面") && lobby.overflow <= 1, JSON.stringify(lobby));
  check("大厅内的触控按钮在未开局时隐藏、内容可纵向滚动", lobby.touchDisp === "none" && lobby.lobbyScrollable);

  await page.locator('[data-preset="reflex"]').tap();
  await page.waitForTimeout(80);
  await page.locator("#btn-start").tap();
  await waitPhase(page, "running", 8000);

  const inGame = await page.evaluate(() => ({
    state: window.__SIGHTLINE__.getState(),
    fireDisp: getComputedStyle(document.getElementById("touch-controls")).display,
    pauseDisp: getComputedStyle(document.getElementById("btn-hud-pause")).display,
    bodyCls: document.body.className,
    fireRect: (() => { const r = document.getElementById("btn-touch-fire").getBoundingClientRect(); return { w: r.width, h: r.height, bottomGap: window.innerHeight - r.bottom }; })(),
    metricsRect: (() => { const r = document.querySelector(".hud-metrics").getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })(),
  }));
  check("触屏点击开始：直接进入倒计时，无需指针锁定，inputMode=touch", inGame.state.phase === "running" && inGame.state.inputMode === "touch" && inGame.bodyCls.includes("mode-touch"), JSON.stringify({ input: inGame.state.inputMode, phase: inGame.state.phase }));
  check("触控 HUD：开火按钮与暂停按钮显示，开火键不遮挡指标面板", /flex/.test(inGame.fireDisp) && /flex/.test(inGame.pauseDisp) && inGame.fireRect.w >= 70 && inGame.fireRect.bottomGap >= 100, JSON.stringify(inGame.fireRect));

  await page.waitForFunction(() => !!window.__SIGHTLINE__.getLive()?.target, null, { timeout: 5000 });
  // 在画布上模拟触摸拖动转向
  const v0 = await api(page, "getView");
  await page.evaluate(() => {
    const c = document.getElementById("stage");
    const mk = (type, x, y) => new PointerEvent(type, { pointerType: "touch", pointerId: 7, clientX: x, clientY: y, bubbles: true, cancelable: true, isPrimary: true });
    c.dispatchEvent(mk("pointerdown", 100, 300));
    c.dispatchEvent(mk("pointermove", 180, 280));
    c.dispatchEvent(mk("pointerup", 180, 280));
  });
  await page.waitForTimeout(80);
  const v1 = await api(page, "getView");
  check("单指在画面上拖动可旋转视角", v1.yaw - v0.yaw > 8 && v1.pitch - v0.pitch > 1, `yaw ${v0.yaw.toFixed(1)}→${v1.yaw.toFixed(1)}, pitch ${v0.pitch.toFixed(1)}→${v1.pitch.toFixed(1)}`);

  // 对准并点击触控开火键
  await api(page, "aimAtTarget", 0, 0);
  await page.waitForTimeout(80);
  const box = await page.locator("#btn-touch-fire").boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(220);
  const tapLive = await api(page, "getLive");
  check("点按触控开火键：首发射击命中并计分", tapLive.totalShots === 1 && tapLive.targets.length === 1 && tapLive.targets[0].status === "hit" && tapLive.targets[0].shots === 1, JSON.stringify({ shots: tapLive.totalShots, targets: tapLive.targets.length }));
  await page.waitForFunction(() => document.getElementById("hud-acc").textContent === "100%", null, { timeout: 5000 });

  // 暂停 → 继续 → 暂停 → 结束
  await page.locator("#btn-hud-pause").tap();
  await waitPhase(page, "paused", 3000);
  const pauseInfo = await page.evaluate(() => ({ hidden: document.getElementById("pause").hidden, hits: document.getElementById("pause-hits").textContent }));
  await page.locator("#btn-resume").tap();
  await waitPhase(page, "running", 5000);
  await page.locator("#btn-hud-pause").tap();
  await waitPhase(page, "paused", 3000);
  await page.locator("#btn-pause-end").tap();
  await waitPhase(page, "result", 6000);
  await page.waitForTimeout(450);
  const aar = await page.evaluate(() => {
    const sheet = document.getElementById("aar-sheet");
    const foot = document.querySelector(".aar-foot")?.getBoundingClientRect();
    const note = document.querySelector(".aar-foot-note")?.getBoundingClientRect();
    return {
      visible: !document.getElementById("aar").hidden,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      sheetOverflow: sheet.scrollWidth - sheet.clientWidth,
      footH: Math.round(foot?.height || 0),
      noteH: Math.round(note?.height || 0),
      chartScrolls: document.querySelectorAll(".chart-scroll").length,
      cells: document.querySelectorAll(".heat-cell").length,
      rx: document.querySelectorAll(".rx-card").length,
      title: document.getElementById("aar-title")?.textContent || "",
      canScroll: sheet.scrollHeight > sheet.clientHeight,
    };
  });
  const histF = await api(page, "getHistory");
  check("移动端暂停→继续→结束：复盘出现并写入 1 轮", pauseInfo.hidden === false && pauseInfo.hits === "1" && histF.length === 1 && aar.visible && aar.title.includes("第 1 轮"), `pauseHits=${pauseInfo.hits}, hist=${histF.length}`);
  check("移动端复盘无横向溢出、页脚不被 flex 拉高、图表可横滑", aar.docOverflow <= 1 && aar.sheetOverflow <= 1 && aar.footH < 320 && aar.noteH < 90 && aar.chartScrolls === 2 && aar.cells === 9 && aar.rx === 3 && aar.canScroll, JSON.stringify(aar));
  check("F 段无控制台错误", errs.length === 0, errs.join(" ; "));
  await ctx.close();
} catch (err) {
  check("F 段测试未抛错", false, String(err.stack || err).split("\n").slice(0, 6).join(" | "));
}

/* ═══════════════ 收尾 ═══════════════ */

await browser.close();
if (serverProc) {
  try { serverProc.kill("SIGTERM"); } catch { /* noop */ }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n════════ 结果：${results.length - failed.length} 通过 / ${failed.length} 失败（共 ${results.length} 项，Playwright 来源：${pwSource}）════════`);
if (failed.length) {
  console.log("\n失败项：");
  for (const f of failed) console.log(`  ✗ [${f.section}] ${f.name}${f.detail ? " — " + f.detail : ""}`);
  process.exit(1);
}
process.exit(0);
