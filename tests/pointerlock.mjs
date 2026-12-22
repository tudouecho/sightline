/**
 * pointerlock.mjs —— 真实浏览器指针锁定 / 鼠标输入验证（需要 headed Chrome 窗口）
 *
 * 无头环境不提供 Pointer Lock，所以 smoke.mjs 只能覆盖自动降级的兼容模式。
 * 本脚本用 headed Chromium 验证正常桌面路径：
 *   点击开始 → 指针锁定 → 鼠标移动转向 → 真实左键击发命中 → 失去锁定自动暂停 → 点击继续重新锁定
 *
 * 运行：node tests/pointerlock.mjs  （会短暂弹出浏览器窗口）
 */
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT || 8795);
const BASE = process.env.BASE || `http://127.0.0.1:${PORT}/index.html`;
const PW_CANDIDATES = [
  process.env.PLAYWRIGHT_PATH,
  join(ROOT, "node_modules/playwright/index.mjs"),
].filter(Boolean);

let chromium = null;
for (const c of PW_CANDIDATES) {
  if (existsSync(c)) {
    try {
      const mod = await import(pathToFileURL(c).href);
      if (mod.chromium) { chromium = mod.chromium; break; }
    } catch { /* next */ }
  }
}
if (!chromium) {
  try { chromium = (await import("playwright")).chromium; } catch { /* ignore */ }
}
if (!chromium) {
  console.error("找不到 Playwright，跳过 pointerlock 测试。");
  process.exit(2);
}

async function ping() {
  try { const r = await fetch(BASE, { signal: AbortSignal.timeout(1200) }); return r.ok; } catch { return false; }
}
let serverProc = null;
if (!(await ping())) {
  serverProc = spawn(process.execPath, ["server.mjs"], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  for (let i = 0; i < 40 && !(await ping()); i++) await new Promise((r) => setTimeout(r, 150));
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
};

let browser = null;
try {
  browser = await chromium.launch({
    headless: false,
    args: [
      "--window-size=1460,1020",
      "--window-position=60,60",
      "--enable-unsafe-swiftshader",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--ignore-gpu-blocklist",
    ],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") errs.push("console: " + m.text().slice(0, 240)); });
  await page.addInitScript(() => { try { localStorage.clear(); } catch { /* noop */ } });
  await page.goto(BASE, { waitUntil: "load" });
  await page.waitForFunction(() => !!window.__SIGHTLINE__, null, { timeout: 20000 });
  await page.bringToFront();
  await page.waitForTimeout(500);

  await page.click("#btn-start");
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "running", null, { timeout: 10000 });

  const locked = await page.evaluate(() => ({
    locked: document.pointerLockElement?.id || null,
    state: window.__SIGHTLINE__.getState(),
    lockHint: getComputedStyle(document.querySelector(".hud-lock-hint")).display,
    fallbackHint: getComputedStyle(document.querySelector(".hud-fallback-hint")).display,
    pauseBtn: getComputedStyle(document.getElementById("btn-hud-pause")).display,
    bodyCls: document.body.className,
  }));
  check("点击开始后真实获取指针锁定，HUD 为锁定模式（不显示兼容提示/暂停按钮）", locked.locked === "stage" && locked.state.inputMode === "pointerlock" && /block|inline|flex/.test(locked.lockHint) && locked.fallbackHint === "none" && locked.pauseBtn === "none", JSON.stringify({ locked: locked.locked, input: locked.state.inputMode, hint: locked.lockHint, fb: locked.fallbackHint, pause: locked.pauseBtn }));

  // 鼠标移动 → 视角转向（CDP 合成鼠标在指针锁定下的 movement 坐标并非 1:1，这里先确认真实事件能驱动视角）
  const v0 = await page.evaluate(() => window.__SIGHTLINE__.getView());
  await page.mouse.move(720, 450);
  await page.mouse.move(900, 400, { steps: 8 });
  await page.waitForTimeout(150);
  const vReal = await page.evaluate(() => window.__SIGHTLINE__.getView());
  const realChanged = Math.abs(vReal.yaw - v0.yaw) + Math.abs(vReal.pitch - v0.pitch) > 1;
  check("锁定状态下真实鼠标移动可驱动视角", realChanged, `yaw ${v0.yaw.toFixed(1)}→${vReal.yaw.toFixed(1)}, pitch ${v0.pitch.toFixed(1)}→${vReal.pitch.toFixed(1)}`);

  // 用标准 movementX / movementY 事件验证方向映射：向右 120px、向上 60px → yaw +14.04°、pitch +7.02°
  await page.evaluate(() => {
    const A = window.__SIGHTLINE__;
    A.setView(0, 0);
    const ev = new MouseEvent("mousemove", { bubbles: true });
    Object.defineProperty(ev, "movementX", { value: 120 });
    Object.defineProperty(ev, "movementY", { value: -60 });
    document.dispatchEvent(ev);
  });
  await page.waitForTimeout(80);
  const mapped = await page.evaluate(() => window.__SIGHTLINE__.getView());
  check("锁定模式 movement 映射正确：右移→右转、上移→抬高（按 0.13°/px × 灵敏度 0.9）", Math.abs(mapped.yaw - 14.04) < 0.05 && Math.abs(mapped.pitch - 7.02) < 0.05, JSON.stringify({ yaw: +mapped.yaw.toFixed(2), pitch: +mapped.pitch.toFixed(2) }));

  // 等待出靶 → API 对准 → 真实左键按下/抬起
  await page.waitForFunction(() => !!window.__SIGHTLINE__.getLive()?.target, null, { timeout: 6000 });
  await page.evaluate(() => window.__SIGHTLINE__.aimAtTarget(0, 0));
  await page.mouse.down({ button: "left" });
  await page.mouse.up({ button: "left" });
  await page.waitForTimeout(250);
  const shot = await page.evaluate(() => {
    const L = window.__SIGHTLINE__.getLive();
    return { shots: L.totalShots, targets: L.targets.map((t) => ({ status: t.status, shots: t.shots })), combo: document.getElementById("combo-num").textContent };
  });
  check("真实左键击发命中靶标并更新连击", shot.shots === 1 && shot.targets.length === 1 && shot.targets[0].status === "hit" && shot.targets[0].shots === 1 && shot.combo === "1", JSON.stringify(shot));

  // 浏览器退出指针锁定（等价于用户按 Esc）→ 自动暂停
  await page.evaluate(() => document.exitPointerLock());
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "paused", null, { timeout: 4000 });
  await page.waitForTimeout(150);
  const paused = await page.evaluate(() => ({
    phase: window.__SIGHTLINE__.getState().phase,
    pauseHidden: document.getElementById("pause").hidden,
    hits: document.getElementById("pause-hits").textContent,
    locked: document.pointerLockElement?.id || null,
    timeLeft: window.__SIGHTLINE__.getLive().timeLeft,
  }));
  await page.waitForTimeout(500);
  const pausedLater = await page.evaluate(() => window.__SIGHTLINE__.getLive().timeLeft);
  check("失去指针锁定（Esc）→ 自动暂停，计时冻结", paused.phase === "paused" && !paused.pauseHidden && paused.hits === "1" && paused.locked === null && Math.abs(paused.timeLeft - pausedLater) < 0.003, JSON.stringify(paused));

  // 点击继续 → 重新请求指针锁定 → 短倒计时 → running
  await page.click("#btn-resume");
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "running", null, { timeout: 8000 });
  const resumed = await page.evaluate(() => ({ phase: window.__SIGHTLINE__.getState().phase, locked: document.pointerLockElement?.id || null, input: window.__SIGHTLINE__.getState().inputMode }));
  await page.waitForTimeout(300);
  const movedOn = await page.evaluate(() => window.__SIGHTLINE__.getLive().timeLeft);
  check("点击「继续训练」重新获取指针锁定并恢复计时", resumed.phase === "running" && resumed.locked === "stage" && resumed.input === "pointerlock" && movedOn < pausedLater - 0.05, JSON.stringify({ ...resumed, before: pausedLater.toFixed(2), after: movedOn.toFixed(2) }));

  // 结束本轮并释放锁定
  await page.evaluate(() => window.__SIGHTLINE__.endSession());
  await page.waitForFunction(() => window.__SIGHTLINE__.getState().phase === "result", null, { timeout: 5000 });
  await page.waitForTimeout(350);
  const ended = await page.evaluate(() => ({ locked: document.pointerLockElement?.id || null, aarHidden: document.getElementById("aar").hidden, history: window.__SIGHTLINE__.getHistory().length }));
  check("结束本轮：自动释放指针锁定并生成复盘", ended.locked === null && ended.aarHidden === false && ended.history === 1, JSON.stringify(ended));
  check("无控制台/页面错误", errs.length === 0, errs.join(" ; "));
  await ctx.close();
} catch (err) {
  check("指针锁定测试未抛错（headed Chromium 是否可用？）", false, String(err.stack || err).split("\n").slice(0, 4).join(" | "));
} finally {
  if (browser) { try { await browser.close(); } catch { /* noop */ } }
  if (serverProc) { try { serverProc.kill("SIGTERM"); } catch { /* noop */ } }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - failed.length} 通过 / ${failed.length} 失败`);
process.exit(failed.length ? 1 : 0);
