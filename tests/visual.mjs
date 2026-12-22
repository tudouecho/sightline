/**
 * visual.mjs —— 生成交付用视觉截图（桌面 1440×900 / 移动 390×844@2x）
 * 覆盖：室内混凝土靶场、城镇街区靶场、人形靶、暂停、倒计时、两轮复盘与移动端。
 * 运行：node tests/visual.mjs
 */
import fs from "node:fs";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "shots");
const PORT = Number(process.env.PORT || 8795);
const BASE = process.env.BASE || `http://127.0.0.1:${PORT}/index.html`;
fs.mkdirSync(OUT, { recursive: true });

let chromium = null;
for (const c of [process.env.PLAYWRIGHT_PATH, join(ROOT, "node_modules/playwright/index.mjs")].filter(Boolean)) {
  if (existsSync(c)) {
    try { const mod = await import(pathToFileURL(c).href); if (mod.chromium) { chromium = mod.chromium; break; } } catch { /* next */ }
  }
}
if (!chromium) { try { chromium = (await import("playwright")).chromium; } catch { /* ignore */ } }
if (!chromium) { console.error("找不到 Playwright"); process.exit(2); }

async function ping() { try { const r = await fetch(BASE, { signal: AbortSignal.timeout(1200) }); return r.ok; } catch { return false; } }
let serverProc = null;
if (!(await ping())) {
  serverProc = spawn(process.execPath, ["server.mjs"], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  for (let i = 0; i < 40 && !(await ping()); i++) await new Promise((r) => setTimeout(r, 150));
}

const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });
const allErrors = [];
const CLEAR = () => { try { localStorage.clear(); } catch { /* noop */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BALANCED = { duration: 60, delay: 0.55, sizeDeg: 1.5, spreadH: 44, spreadV: 20, lifetime: 2.8, drift: 4, sensitivity: 0.9, sound: false };

async function newCtx(opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => allErrors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") allErrors.push("console: " + m.text().slice(0, 200)); });
  await page.addInitScript(CLEAR);
  await page.goto(BASE, { waitUntil: "load" });
  await page.waitForFunction(() => !!window.__SIGHTLINE__, null, { timeout: 20000 });
  await page.evaluate(() => window.__SIGHTLINE__.debug.setAdaptive(false));
  return { ctx, page };
}

/** 进入指定场景，先命中一靶，再留一靶在画面中，定格后截图（保证 HUD 与场景状态一致） */
async function capturePlay(page, environment, first, second, path) {
  const cfg = { ...BALANCED, environment };
  await page.evaluate(({ cfg, first }) => {
    const A = window.__SIGHTLINE__;
    A.debug.fastStart(cfg);
    A.debug.setNoAutoSpawn(true);
    A.debug.forceSpawn(first[0], first[1]);
  }, { cfg, first });
  await page.waitForFunction(() => {
    const L = window.__SIGHTLINE__.getLive();
    return L && L.target && L.target.age >= 0.72;
  }, null, { timeout: 30000 });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.aimAtTarget(0, 0);
    A.fire();
  });
  await page.evaluate(({ second }) => {
    window.__SIGHTLINE__.debug.forceSpawn(second[0], second[1]);
  }, { second });
  await page.waitForFunction(() => {
    const L = window.__SIGHTLINE__.getLive();
    return L && L.target && L.target.age >= 0.34;
  }, null, { timeout: 30000 });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    const t = A.getLive().target;
    A.setView(t.yaw - 5.0, t.pitch - 2.6);
    A.debug.setTimeScale(0);
  });
  await sleep(850);
  await page.screenshot({ path: join(OUT, path) });
  console.log("✓ " + path);
}

/* ───────────── 1. 桌面大厅：室内 + 城镇 ───────────── */
{
  const { ctx, page } = await newCtx({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await sleep(1300);
  await page.screenshot({ path: join(OUT, "desktop-lobby-indoor.png") });
  console.log("✓ desktop-lobby-indoor.png");
  await page.evaluate(() => window.__SIGHTLINE__.setConfig({ environment: "town" }));
  await sleep(1000);
  await page.screenshot({ path: join(OUT, "desktop-lobby-town.png") });
  console.log("✓ desktop-lobby-town.png");
  await ctx.close();
}

/* ───────────── 2. 桌面训练：室内 + 暂停 ───────────── */
{
  const { ctx, page } = await newCtx({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await capturePlay(page, "indoor", [10, 3], [12, 4], "desktop-play-indoor.png");
  await page.evaluate(() => window.__SIGHTLINE__.pause());
  await sleep(380);
  await page.screenshot({ path: join(OUT, "desktop-pause.png") });
  console.log("✓ desktop-pause.png");
  await ctx.close();
}

/* ───────────── 3. 桌面训练：城镇 ───────────── */
{
  const { ctx, page } = await newCtx({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await capturePlay(page, "town", [-9, 3], [10, 5], "desktop-play-town.png");
  await ctx.close();
}

/* ───────────── 4. 桌面倒计时 ───────────── */
{
  const { ctx, page } = await newCtx({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.setForceLocked(true);
    A.applyPreset("reflex");
    A.start();
  });
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(OUT, "desktop-countdown.png") });
  console.log("✓ desktop-countdown.png");
  await ctx.close();
}

/* ───────────── 5. 桌面复盘：两轮（先 B 级 → 再 S 级刷新个人最佳） ───────────── */
{
  const { ctx, page } = await newCtx({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 1 });
  const REFLEX = { duration: 30, delay: 0.25, sizeDeg: 1.7, spreadH: 22, spreadV: 10, lifetime: 2.0, drift: 0, environment: "indoor" };
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.setLowFx(true);
    A.debug.setForceLocked(true);
    A.debug.setFastCountdown(true);
  });
  await page.evaluate((cfg) => window.__SIGHTLINE__.start({ config: cfg }), REFLEX);
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "running", null, { timeout: 10000 });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.setTimeScale(5);
    A.debug.startBot({ reactionMs: 590, jitterMs: 55, missEvery: 4, secondDelayMs: 200 });
  });
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "result", null, { timeout: 30000 });
  await page.waitForTimeout(250);
  const score1 = await page.evaluate(() => window.__SIGHTLINE__.getLastAnalysis().scoreInfo.score);
  await page.locator('[data-aar-action="retry"]').click();
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "running", null, { timeout: 12000 });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.setTimeScale(5);
    A.debug.startBot({ reactionMs: 330, jitterMs: 30, missEvery: 0 });
  });
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "result", null, { timeout: 30000 });
  await page.waitForTimeout(350);
  const info = await page.evaluate(() => {
    const a = window.__SIGHTLINE__.getLastAnalysis();
    return { score: a.scoreInfo.score, grade: a.scoreInfo.grade, avg: Math.round(a.metrics.avgReactionMs), pb: a.comparisons.isPB };
  });
  console.log(`  AAR 数据：round1=${score1}, round2=${info.score} (${info.grade}), avg=${info.avg}ms, PB=${info.pb}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.setAdaptive(false);
    A.debug.setLowFx(false);
  });
  await page.waitForTimeout(950);
  await page.evaluate(() => { document.getElementById("aar-sheet").scrollTop = 0; });
  await page.waitForTimeout(220);
  await page.screenshot({ path: join(OUT, "desktop-aar-top.png") });
  const tops = await page.evaluate(() => {
    const sheet = document.getElementById("aar-sheet");
    return { angle: sheet.querySelector(".aar-angle").offsetTop, rx: sheet.querySelector(".aar-rx-grid").offsetTop };
  });
  await page.evaluate((top) => { document.getElementById("aar-sheet").scrollTop = Math.max(0, top - 96); }, tops.angle);
  await page.waitForTimeout(240);
  await page.screenshot({ path: join(OUT, "desktop-aar-detail.png") });
  await page.evaluate(() => { const s = document.getElementById("aar-sheet"); s.scrollTop = s.scrollHeight; });
  await page.waitForTimeout(240);
  await page.screenshot({ path: join(OUT, "desktop-aar-bottom.png") });
  console.log("✓ desktop-aar-top.png / desktop-aar-detail.png / desktop-aar-bottom.png");
  await ctx.close();
}

/* ───────────── 6. 移动端大厅 + 城镇训练 ───────────── */
{
  const { ctx, page } = await newCtx({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await sleep(1200);
  await page.screenshot({ path: join(OUT, "mobile-lobby.png") });
  await page.evaluate(() => { document.getElementById("lobby").scrollTop = Math.max(0, document.querySelector(".control-panel").offsetTop - 14); });
  await sleep(250);
  await page.screenshot({ path: join(OUT, "mobile-settings.png") });
  console.log("✓ mobile-lobby.png / mobile-settings.png");

  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.setConfig({ environment: "town" });
    A.applyPreset("reflex");
    A.debug.setFastCountdown(true);
    A.debug.setNoAutoSpawn(true);
    A.start({ touch: true });
  });
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "running", null, { timeout: 12000 });
  await page.evaluate(() => window.__SIGHTLINE__.debug.forceSpawn(11, 5));
  await page.waitForFunction(() => {
    const L = window.__SIGHTLINE__.getLive();
    return L && L.target && L.target.age >= 0.36;
  }, null, { timeout: 20000 });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    const t = A.getLive().target;
    A.setView(t.yaw - 3.2, t.pitch - 1.5);
    A.debug.setTimeScale(0);
  });
  await sleep(700);
  await page.screenshot({ path: join(OUT, "mobile-play-town.png") });
  console.log("✓ mobile-play-town.png");
  await ctx.close();
}

/* ───────────── 7. 移动端复盘（独立低画质跑一轮） ───────────── */
{
  const { ctx, page } = await newCtx({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.setLowFx(true);
    A.debug.setFastCountdown(true);
    A.applyPreset("reflex");
    A.start({ touch: true });
  });
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "running", null, { timeout: 12000 });
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.debug.setTimeScale(5);
    A.debug.startBot({ reactionMs: 540, jitterMs: 70, missEvery: 5, secondDelayMs: 190 });
  });
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "result", null, { timeout: 30000 });
  await sleep(700);
  await page.screenshot({ path: join(OUT, "mobile-aar-top.png") });
  const tops = await page.evaluate(() => {
    const s = document.getElementById("aar-sheet");
    return { angle: s.querySelector(".aar-angle").offsetTop, rx: s.querySelector(".aar-rx-grid").offsetTop };
  });
  await page.evaluate((top) => { document.getElementById("aar-sheet").scrollTop = Math.max(0, top - 84); }, tops.angle);
  await sleep(250);
  await page.screenshot({ path: join(OUT, "mobile-aar-angle.png") });
  await page.evaluate((top) => { document.getElementById("aar-sheet").scrollTop = Math.max(0, top - 92); }, tops.rx);
  await sleep(250);
  await page.screenshot({ path: join(OUT, "mobile-aar-rx.png") });
  await page.evaluate(() => { const s = document.getElementById("aar-sheet"); s.scrollTop = s.scrollHeight; });
  await sleep(250);
  await page.screenshot({ path: join(OUT, "mobile-aar-bottom.png") });
  console.log("✓ mobile-aar-top.png / mobile-aar-angle.png / mobile-aar-rx.png / mobile-aar-bottom.png");
  await ctx.close();
}

await browser.close();
if (serverProc) { try { serverProc.kill("SIGTERM"); } catch { /* noop */ } }
console.log(`\n视觉截图生成完成，共 ${fs.readdirSync(OUT).filter((f) => f.endsWith(".png")).length} 张，错误 ${allErrors.length} 条`);
if (allErrors.length) { console.log(allErrors.join("\n")); process.exit(1); }
