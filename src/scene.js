/**
 * SIGHTLINE · 视准 — 场景控制器
 * 负责：两个场景的切换与灯光、共享人形轮廓靶、几何合并枪模、命中特效与第一人称相机。
 * 性能策略：绘制调用合并、阴影只作用于靶标（1024 / PCF）、DPR 上限与自适应分辨率、
 * 低画质调试开关；所有贴图在运行时由 Canvas 生成，无外部图片 / 字体 / 网络请求。
 */
import * as THREE from "../vendor/three.module.js";
import { clamp, degToRad } from "./config.js";
import { buildRangeTextures, buildIndoorRange, buildTownRange } from "./ranges.js";
import { createHumanoidGeometry, targetPlacement, TARGET_BASE_DISTANCE, HUMANOID_SCALE } from "./targets.js";

export { hitTestHumanoid, zoneLabel, targetPlacement, HUMANOID_OUTLINE } from "./targets.js";
export const TARGET_DISTANCE = TARGET_BASE_DISTANCE;
const DEG = Math.PI / 180;

const C = {
  pulse: 0x74dfe4,
  signal: 0xff6a3d,
  amber: 0xffc45c,
  bone: 0xf2ecdf,
};

export function dirFromAngles(yawDeg, pitchDeg, out = new THREE.Vector3()) {
  const y = yawDeg * DEG;
  const p = pitchDeg * DEG;
  const cp = Math.cos(p);
  return out.set(Math.sin(y) * cp, Math.sin(p), -Math.cos(y) * cp);
}

function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/* ───────────────────────── 特效用的程序化贴图 ───────────────────────── */

function makeGlowTexture(size = 128) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.18, "rgba(255,255,255,0.9)");
  g.addColorStop(0.45, "rgba(255,255,255,0.3)");
  g.addColorStop(0.78, "rgba(255,255,255,0.06)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeMuzzleTexture() {
  const size = 128;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  ctx.translate(size / 2, size / 2);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 0.42);
  g.addColorStop(0, "rgba(255,250,232,1)");
  g.addColorStop(0.22, "rgba(255,208,130,0.92)");
  g.addColorStop(0.55, "rgba(255,120,52,0.4)");
  g.addColorStop(1, "rgba(255,80,20,0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.44, 0, Math.PI * 2);
  ctx.fill();
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + (i % 2) * 0.2;
    const len = i % 2 === 0 ? size * 0.48 : size * 0.3;
    ctx.save();
    ctx.rotate(a);
    const lg = ctx.createLinearGradient(0, 0, len, 0);
    lg.addColorStop(0, "rgba(255,244,214,0.95)");
    lg.addColorStop(0.5, "rgba(255,165,86,0.52)");
    lg.addColorStop(1, "rgba(255,110,40,0)");
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.036);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, size * 0.036);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ───────────────────────── 场景类 ───────────────────────── */

export class RangeScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.mode = "lobby";
    this.clockT = 0;
    this.viewYaw = 0;
    this.viewPitch = 0;
    this.playConfig = null;
    this.weaponVisible = false;
    this.liveTarget = null;
    this.dying = [];
    this.rings = [];
    this.bursts = [];
    this.idle = [];
    this.idleVisible = true;
    this.lookDX = 0;
    this.lookDY = 0;
    this.recoil = 0;
    this.swayX = 0;
    this.swayY = 0;
    this.flashT = 0;
    this.tracerT = 0;
    this.environments = {};
    this.envId = null;
    this.activeEnv = null;
    this.sun = null;
    this.dust = null;
    this.mobile = false;
    try {
      this.mobile = window.matchMedia("(pointer: coarse)").matches;
    } catch { /* noop */ }

    this.weaponBase = new THREE.Vector3(0.365, -0.325, -0.62);
    this.weaponBaseRot = new THREE.Euler(0.035, -0.07, 0.03);
    this.weaponBaseNarrow = new THREE.Vector3(0.128, -0.265, -0.7);
    this.weaponRotNarrow = new THREE.Euler(0.035, -0.055, 0.026);
    this.weaponNarrow = false;

    // 画质与自适应
    this.maxDpr = this.mobile ? 1.25 : 1.5;
    this.resScale = 1;
    this.lowFx = false;
    this._autoShadowOff = false;
    this.adaptive = true;
    this._perf = { acc: 0, frames: 0, fps: 60, lowStreak: 0, highStreak: 0, warmup: 2.2 };

    this._tmpV = new THREE.Vector3();
    this._tmpDir = new THREE.Vector3();
    this._weaponMuzzle = new THREE.Vector3();

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !this.mobile,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x3f4548, 0.006);
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.04, 240);
    this.camera.rotation.order = "YXZ";
    this.camera.position.set(0, 1.9, 2.5);
    this.scene.add(this.camera);

    this.tex = {
      halo: makeGlowTexture(128),
      point: makeGlowTexture(64),
      muzzle: makeMuzzleTexture(),
    };
    this.rangeTextures = buildRangeTextures(this.renderer, this.tex.halo);

    // 共享的人形靶几何体与材质
    this._humanoidGeo = createHumanoidGeometry(THREE);
    this._liveMats = this._makeTargetMats(false);
    this._ghostMats = this._makeTargetMats(true);
    this._supportGeo = {
      pole: new THREE.CylinderGeometry(0.035, 0.05, 1, 6),
      base: new THREE.CylinderGeometry(0.24, 0.32, 0.058, 12),
      ring: new THREE.TorusGeometry(0.34, 0.022, 6, 24),
    };
    this._supportMats = {
      pole: new THREE.MeshLambertMaterial({ color: 0x2c3336 }),
      base: new THREE.MeshLambertMaterial({ color: 0x3a4246 }),
      ring: new THREE.MeshBasicMaterial({ color: 0xff6a3d, transparent: true, opacity: 0.75, toneMapped: false }),
    };

    this._buildWeapon();
    this._buildEffects();
    this._buildIdleTargets();
    this.setEnvironment("indoor");
    this.resize();
    this.enterLobby();
  }

  /* ─────────────── 环境切换与灯光 ─────────────── */

  setEnvironment(id) {
    const envId = id === "town" ? "town" : "indoor";
    if (this.envId === envId && this.environments[envId]) return envId;
    for (const k of Object.keys(this.environments)) {
      if (k !== envId) this.environments[k].group.visible = false;
    }
    if (!this.environments[envId]) {
      const env = envId === "town" ? buildTownRange(this.rangeTextures) : buildIndoorRange(this.rangeTextures);
      env.group.visible = false;
      this.scene.add(env.group);
      this.environments[envId] = env;
    }
    const env = this.environments[envId];
    env.group.visible = true;
    this.envId = envId;
    this.activeEnv = env;
    this.sun = env.sun;
    this.dust = env.dust;
    this.scene.background = env.background;
    this.scene.fog.color.setHex(env.fog.color);
    this.scene.fog.density = env.fog.density;
    this._applyFxToSun();
    this._perf.warmup = 2.0;
    return envId;
  }

  _applyFxToSun() {
    if (!this.sun) return;
    const on = !this.lowFx && !this._autoShadowOff;
    this.sun.castShadow = on;
    this.renderer.shadowMap.enabled = on;
    if (!on && this.sun.shadow && this.sun.shadow.map) {
      this.sun.shadow.map.dispose();
      this.sun.shadow.map = null;
    }
  }

  /** 低画质：关阴影并把 DPR 压到 0.7，仅调试 / 自动化 / 极弱设备用 */
  setLowFx(enabled) {
    this.lowFx = !!enabled;
    this._applyFxToSun();
    if (!this.lowFx && this.sun && this.mode === "play") this.renderer.shadowMap.needsUpdate = true;
    this.resize();
  }

  setAdaptive(enabled) {
    this.adaptive = !!enabled;
    this._perf.lowStreak = 0;
    this._perf.highStreak = 0;
    return this.adaptive;
  }

  _trackPerf(rawDt, allowAdapt) {
    const p = this._perf;
    const dt = clamp(rawDt, 0.001, 0.3);
    p.acc += dt;
    p.frames += 1;
    if (p.acc < 1.0) return;
    const fps = p.frames / p.acc;
    p.fps = Math.round(fps * 10) / 10;
    p.acc = 0;
    p.frames = 0;
    if (p.warmup > 0) {
      p.warmup -= 1;
      return;
    }
    if (!allowAdapt || this.lowFx || !this.adaptive) {
      p.lowStreak = 0;
      p.highStreak = 0;
      return;
    }
    if (fps < 48) {
      p.highStreak = 0;
      p.lowStreak += 1;
      if (p.lowStreak >= 2) {
        p.lowStreak = 0;
        if (this.resScale > 0.62) {
          this.resScale = Math.max(0.62, +(this.resScale - 0.12).toFixed(2));
          this._applySize();
        } else if (!this._autoShadowOff) {
          // 分辨率已降到底仍不够流畅：自动关闭靶标阴影（只保留真实几何与贴图），保住帧率
          this._autoShadowOff = true;
          this._applyFxToSun();
        }
      }
    } else if (fps > 57) {
      p.lowStreak = 0;
      p.highStreak += 1;
      if (p.highStreak >= 4) {
        p.highStreak = 0;
        if (this._autoShadowOff) {
          this._autoShadowOff = false;
          this._applyFxToSun();
          if (this.mode === "play") this.renderer.shadowMap.needsUpdate = true;
        } else if (this.resScale < 1) {
          this.resScale = Math.min(1, +(this.resScale + 0.08).toFixed(2));
          this._applySize();
        }
      }
    } else {
      p.lowStreak = 0;
      p.highStreak = 0;
    }
  }

  getPerf() {
    const info = this.renderer.info.render;
    return {
      fps: this._perf.fps,
      resScale: this.resScale,
      pixelRatio: Math.round(this.renderer.getPixelRatio() * 100) / 100,
      calls: info.calls,
      triangles: info.triangles,
      points: info.points,
      env: this.envId,
      mode: this.mode,
      shadows: this.renderer.shadowMap.enabled,
      lowFx: this.lowFx,
    };
  }

  /* ─────────────── 枪械视模（按材质合并：约 50 个零件压到 7 个网格） ─────────────── */

  _buildWeapon() {
    const gun = new THREE.Group();
    const M = {
      body: new THREE.MeshStandardMaterial({ color: 0x1e3138, metalness: 0.8, roughness: 0.34, emissive: 0x08161b, emissiveIntensity: 0.45 }),
      bodyLight: new THREE.MeshStandardMaterial({ color: 0x314b53, metalness: 0.68, roughness: 0.38, emissive: 0x0a1b20, emissiveIntensity: 0.35 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x0c161a, metalness: 0.58, roughness: 0.5 }),
      rubber: new THREE.MeshStandardMaterial({ color: 0x131c20, metalness: 0.08, roughness: 0.86 }),
      bone: new THREE.MeshStandardMaterial({ color: 0xcfc1a8, metalness: 0.06, roughness: 0.64 }),
      accent: new THREE.MeshBasicMaterial({ color: 0xff6a3d, toneMapped: false }),
      cyan: new THREE.MeshBasicMaterial({ color: 0x76e4e4, toneMapped: false }),
    };
    const parts = [];
    const tmpM = new THREE.Matrix4();
    const tmpQ = new THREE.Quaternion();
    const tmpE = new THREE.Euler();
    const tmpP = new THREE.Vector3();
    const ONES = new THREE.Vector3(1, 1, 1);
    const addPart = (geo, matKey, x, y, z, rx = 0, ry = 0, rz = 0) => {
      tmpP.set(x, y, z);
      tmpE.set(rx, ry, rz);
      tmpQ.setFromEuler(tmpE);
      tmpM.compose(tmpP, tmpQ, ONES);
      parts.push({ geo, mat: M[matKey], matrix: tmpM.clone() });
    };
    const box = (w, h, d, matKey, x, y, z, rx = 0, ry = 0, rz = 0) => addPart(new THREE.BoxGeometry(w, h, d), matKey, x, y, z, rx, ry, rz);
    const cyl = (rTop, rBot, len, matKey, x, y, z, rx = Math.PI / 2, seg = 14, rz = 0) => addPart(new THREE.CylinderGeometry(rTop, rBot, len, seg), matKey, x, y, z, rx, 0, rz);

    box(0.155, 0.13, 0.4, "body", 0, 0, -0.06);
    box(0.13, 0.068, 0.43, "body", 0, 0.085, -0.125);
    box(0.12, 0.07, 0.25, "bodyLight", 0, -0.055, -0.3);
    box(0.016, 0.085, 0.23, "bodyLight", 0.083, -0.004, -0.2);
    box(0.016, 0.085, 0.23, "bodyLight", -0.083, -0.004, -0.2);
    box(0.009, 0.017, 0.165, "accent", 0.092, 0.015, -0.2);
    box(0.009, 0.017, 0.165, "accent", -0.092, 0.015, -0.2);
    box(0.01, 0.026, 0.06, "cyan", 0.092, -0.028, -0.11);
    box(0.008, 0.03, 0.08, "dark", 0.081, 0.048, -0.015);
    box(0.082, 0.028, 0.45, "dark", 0, 0.132, -0.12);
    for (let i = 0; i < 6; i++) box(0.094, 0.014, 0.026, "bodyLight", 0, 0.151, -0.3 + i * 0.06);
    cyl(0.026, 0.03, 0.4, "dark", 0, 0.03, -0.54, Math.PI / 2, 16);
    cyl(0.052, 0.056, 0.225, "body", 0, 0.03, -0.385, Math.PI / 2, 8, Math.PI / 8);
    cyl(0.058, 0.058, 0.018, "dark", 0, 0.03, -0.275, Math.PI / 2, 16);
    cyl(0.05, 0.043, 0.085, "dark", 0, 0.03, -0.735, Math.PI / 2, 16);
    cyl(0.058, 0.058, 0.016, "body", 0, 0.03, -0.7, Math.PI / 2, 16);
    cyl(0.056, 0.056, 0.016, "body", 0, 0.03, -0.765, Math.PI / 2, 16);
    addPart(new THREE.TorusGeometry(0.044, 0.008, 6, 22), "accent", 0, 0.03, -0.786);
    // 握把 / 弹匣 / 前握把 / 枪托
    box(0.086, 0.215, 0.104, "rubber", 0, -0.16, 0.06, -0.28);
    box(0.011, 0.15, 0.068, "bone", 0.048, -0.163, 0.064, -0.28);
    box(0.011, 0.15, 0.068, "bone", -0.048, -0.163, 0.064, -0.28);
    box(0.071, 0.2, 0.088, "body", 0, -0.16, -0.115, 0.16);
    box(0.079, 0.024, 0.098, "dark", 0, -0.262, -0.13, 0.16);
    box(0.076, 0.016, 0.014, "accent", 0, -0.13, -0.166, 0.16);
    box(0.03, 0.011, 0.095, "dark", 0, -0.088, 0.014);
    box(0.017, 0.066, 0.024, "dark", 0, -0.063, 0.02, 0.24);
    box(0.058, 0.12, 0.058, "rubber", 0, -0.13, -0.305, 0.2);
    box(0.064, 0.02, 0.064, "bodyLight", 0, -0.19, -0.31, 0.2);
    box(0.104, 0.105, 0.16, "body", 0, -0.005, 0.19);
    box(0.112, 0.025, 0.05, "rubber", 0, -0.052, 0.19);
    // 全息瞄具
    box(0.07, 0.028, 0.04, "dark", 0, 0.155, -0.035);
    box(0.014, 0.08, 0.028, "bodyLight", 0.043, 0.195, -0.03);
    box(0.014, 0.08, 0.028, "bodyLight", -0.043, 0.195, -0.03);
    box(0.1, 0.016, 0.03, "body", 0, 0.236, -0.03);
    addPart(new THREE.TorusGeometry(0.042, 0.007, 6, 22), "bodyLight", 0, 0.196, -0.02);
    addPart(new THREE.SphereGeometry(0.0065, 8, 6), "accent", 0, 0.196, -0.012);
    box(0.04, 0.022, 0.05, "bodyLight", 0.092, 0.072, 0.045);
    box(0.004, 0.012, 0.07, "accent", 0.0765, -0.026, 0.07);
    // 握枪的手与前臂（暗色橡胶块，压住画面右下角）
    box(0.125, 0.11, 0.42, "rubber", 0.03, -0.305, 0.3, -0.33, -0.12);
    box(0.062, 0.075, 0.075, "rubber", -0.045, -0.12, 0.04, -0.2, 0, 0.1);
    box(0.062, 0.062, 0.062, "rubber", 0.048, -0.105, -0.08, -0.15, 0, -0.2);

    // 按材质合并为单一网格
    const byMat = new Map();
    for (const p of parts) {
      const base = p.geo.index ? p.geo.toNonIndexed() : p.geo.clone();
      base.applyMatrix4(p.matrix);
      if (!byMat.has(p.mat)) byMat.set(p.mat, []);
      byMat.get(p.mat).push(base);
      p.geo.dispose();
    }
    for (const [mat, geos] of byMat) {
      let total = 0;
      for (const g of geos) total += g.attributes.position.count;
      const pos = new Float32Array(total * 3);
      const nor = new Float32Array(total * 3);
      const uv = new Float32Array(total * 2);
      let off = 0;
      for (const g of geos) {
        const n = g.attributes.position.count;
        pos.set(g.attributes.position.array, off * 3);
        nor.set(g.attributes.normal.array, off * 3);
        if (g.attributes.uv) uv.set(g.attributes.uv.array, off * 2);
        off += n;
        g.dispose();
      }
      const merged = new THREE.BufferGeometry();
      merged.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      merged.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      merged.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      const mesh = new THREE.Mesh(merged, mat);
      mesh.frustumCulled = false;
      gun.add(mesh);
    }

    // 枪口内膛：击发时提亮，单独保留
    const bore = new THREE.Mesh(new THREE.CircleGeometry(0.033, 18), new THREE.MeshBasicMaterial({ color: 0xd06a38, toneMapped: false }));
    bore.position.set(0, 0.03, -0.7865);
    bore.frustumCulled = false;
    gun.add(bore);
    this.bore = bore;

    gun.position.copy(this.weaponBase);
    gun.rotation.copy(this.weaponBaseRot);
    gun.visible = false;
    this.camera.add(gun);
    this.weapon = gun;

    const flashMat = new THREE.SpriteMaterial({
      map: this.tex.muzzle, color: 0xffffff, transparent: true, opacity: 1,
      blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, toneMapped: false,
    });
    const flash = new THREE.Sprite(flashMat);
    flash.position.set(0, 0.03, -0.9);
    flash.scale.set(0.42, 0.42, 1);
    flash.visible = false;
    flash.renderOrder = 50;
    gun.add(flash);
    this.flash = flash;
  }

  /* ─────────────── 特效池 ─────────────── */

  _buildEffects() {
    // 冲击波环 × 5
    const ringGeo = new THREE.TorusGeometry(1, 0.03, 6, 36);
    for (let i = 0; i < 5; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffa35c, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
        depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 12;
      this.scene.add(mesh);
      this.rings.push({ mesh, active: false, t: 0, dur: 0.4, s0: 0.3, s1: 1.2, o0: 0.8 });
    }
    // 粒子爆裂 × 4（每池 36 个粒子）
    const COUNT = 36;
    for (let i = 0; i < 4; i++) {
      const positions = new Float32Array(COUNT * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.PointsMaterial({
        size: 0.125, map: this.tex.point, color: 0xffa35c, transparent: true, opacity: 1,
        depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true, toneMapped: false,
      });
      const points = new THREE.Points(geo, mat);
      points.visible = false;
      points.frustumCulled = false;
      points.renderOrder = 14;
      this.scene.add(points);
      this.bursts.push({ points, geo, active: false, t: 0, dur: 0.52, vel: new Float32Array(COUNT * 3), count: COUNT, gravity: 5.6, drag: 1.9 });
    }
    // 曳光
    const tracerGeo = new THREE.BufferGeometry();
    tracerGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3));
    const tracerMat = new THREE.LineBasicMaterial({
      color: 0xffd08a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    this.tracer = new THREE.Line(tracerGeo, tracerMat);
    this.tracer.frustumCulled = false;
    this.tracer.visible = false;
    this.tracer.renderOrder = 20;
    this.scene.add(this.tracer);
  }

  /* ─────────────── 人形靶视觉与支撑杆 ─────────────── */

  _makeTargetMats(ghost) {
    return {
      body: new THREE.MeshLambertMaterial({
        color: 0xeadfc7, emissive: 0x3a2d1c, emissiveIntensity: ghost ? 0.22 : 0.38,
      }),
      outline: new THREE.MeshBasicMaterial({
        color: C.signal, transparent: true, opacity: ghost ? 0.5 : 0.95, toneMapped: false, depthWrite: false,
      }),
      ringOuter: new THREE.MeshBasicMaterial({
        color: 0x15252b, transparent: true, opacity: ghost ? 0.5 : 0.94, toneMapped: false, depthWrite: false,
      }),
      ringInner: new THREE.MeshBasicMaterial({ color: C.signal, toneMapped: false }),
      core: new THREE.MeshBasicMaterial({ color: 0xfff3d4, toneMapped: false }),
      halo: new THREE.SpriteMaterial({
        map: this.tex.halo, color: 0xff7a4a, transparent: true, opacity: ghost ? 0.12 : 0.24,
        blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true, toneMapped: false,
      }),
      coreGlow: new THREE.SpriteMaterial({
        map: this.tex.halo, color: 0xffc27a, transparent: true, opacity: ghost ? 0.24 : 0.5,
        blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true, toneMapped: false,
      }),
    };
  }

  /** 生成一个共享几何体 / 共享材质的靶标视觉（不再为每个靶分配几何与材质） */
  _makeTargetVisual(ghost = false) {
    const g = new THREE.Group();
    const mats = ghost ? this._ghostMats : this._liveMats;
    const geo = this._humanoidGeo;

    const halo = new THREE.Sprite(mats.halo);
    halo.scale.set(3.7, 4.0, 1);
    halo.position.set(0, -0.12, -0.18);
    halo.renderOrder = 2;
    g.add(halo);

    const outline = new THREE.Mesh(geo.outline, mats.outline);
    outline.renderOrder = 3;
    g.add(outline);

    const body = new THREE.Mesh(geo.body, mats.body);
    body.castShadow = !ghost;
    body.receiveShadow = false;
    body.renderOrder = 4;
    g.add(body);

    const ringOuter = new THREE.Mesh(geo.ringOuter, mats.ringOuter);
    ringOuter.renderOrder = 5;
    g.add(ringOuter);

    const ringInner = new THREE.Mesh(geo.ringInner, mats.ringInner);
    ringInner.renderOrder = 6;
    g.add(ringInner);

    const core = new THREE.Mesh(geo.core, mats.core);
    core.renderOrder = 7;
    g.add(core);

    const coreGlow = new THREE.Sprite(mats.coreGlow);
    coreGlow.position.set(0, 0.08, 0.14);
    coreGlow.scale.set(1.05, 1.05, 1);
    coreGlow.renderOrder = 8;
    g.add(coreGlow);

    g.scale.setScalar(0.001);
    return {
      group: g, body, outline, ringOuter, ringInner, core, coreGlow, halo, mats, ghost,
      haloBase: ghost ? 0.12 : 0.24,
      glowBase: ghost ? 0.24 : 0.5,
      warning: false, support: null,
    };
  }

  _makeSupport() {
    const pole = new THREE.Mesh(this._supportGeo.pole, this._supportMats.pole);
    const base = new THREE.Mesh(this._supportGeo.base, this._supportMats.base);
    const ring = new THREE.Mesh(this._supportGeo.ring, this._supportMats.ring);
    pole.frustumCulled = false;
    base.frustumCulled = false;
    ring.frustumCulled = false;
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.065;
    pole.castShadow = false;
    base.castShadow = false;
    ring.castShadow = false;
    this.scene.add(pole, base, ring);
    return { pole, base, ring, visible: true };
  }

  _placeSupport(support, x, z, topY) {
    if (!support) return;
    const h = Math.max(0.12, topY);
    support.pole.scale.set(1, h, 1);
    support.pole.position.set(x, h / 2, z);
    support.base.position.set(x, 0.035, z);
    support.ring.position.set(x, 0.07, z);
  }

  _removeSupport(support) {
    if (!support) return;
    this.scene.remove(support.pole, support.base, support.ring);
  }

  _setSupportVisible(support, visible) {
    if (!support) return;
    support.pole.visible = visible;
    support.base.visible = visible;
    support.ring.visible = visible;
  }

  _resetLiveMats() {
    const m = this._liveMats;
    m.outline.color.setHex(C.signal);
    m.ringInner.color.setHex(C.signal);
    m.halo.color.setHex(0xff7a4a);
    m.coreGlow.color.setHex(0xffc27a);
    m.outline.opacity = 0.95;
    m.halo.opacity = 0.24;
    m.coreGlow.opacity = 0.5;
    m.ringOuter.opacity = 0.94;
  }

  _buildIdleTargets() {
    const specs = [
      { yaw: -33, pitch: 8.0, dist: 17.5, sizeDeg: 1.35, amp: 2.2, phase: 0.6, speed: 0.17 },
      { yaw: 1.6, pitch: 4.4, dist: 14.8, sizeDeg: 1.65, amp: 3.2, phase: 0.0, speed: 0.21 },
      { yaw: 35, pitch: 2.4, dist: 18.5, sizeDeg: 1.25, amp: 2.4, phase: 2.3, speed: 0.14 },
    ];
    for (const s of specs) {
      const vis = this._makeTargetVisual(true);
      vis.group.visible = false;
      this.scene.add(vis.group);
      const support = this._makeSupport();
      this._setSupportVisible(support, false);
      this.idle.push({ ...s, vis, support });
    }
    this._setIdleVisible(false);
  }

  _setIdleVisible(visible) {
    this.idleVisible = visible;
    for (const it of this.idle) {
      it.vis.group.visible = visible;
      this._setSupportVisible(it.support, visible);
    }
  }

  _renderIdle(now) {
    if (!this.idleVisible) return;
    const gm = this._ghostMats;
    const breathe = 0.5 + 0.5 * Math.sin(now * 1.6);
    gm.halo.opacity = 0.12 * (0.82 + 0.18 * breathe);
    gm.coreGlow.opacity = 0.24 * (0.75 + 0.25 * breathe);
    for (const it of this.idle) {
      const yaw = it.yaw + Math.sin(now * it.speed + it.phase) * it.amp;
      const pitch = it.pitch + Math.sin(now * it.speed * 0.8 + it.phase + 1.1) * 0.9;
      dirFromAngles(yaw, pitch, this._tmpDir);
      const pos = it.vis.group.position.copy(this.camera.position).addScaledVector(this._tmpDir, it.dist);
      it.vis.group.quaternion.copy(this.camera.quaternion);
      const worldR = it.dist * Math.tan(it.sizeDeg * HUMANOID_SCALE * DEG);
      const sc = 1 + Math.sin(now * 0.8 + it.phase) * 0.016;
      it.vis.group.scale.setScalar(worldR * sc);
      const footY = pos.y - 1.58 * worldR * Math.cos(pitch * DEG);
      this._placeSupport(it.support, pos.x, pos.z, Math.max(0.1, footY));
    }
  }

  /* ─────────────── 模式切换 ─────────────── */

  _clearLive() {
    if (this.liveTarget && this.liveTarget.vis) {
      if (this.liveTarget.vis.support) this._removeSupport(this.liveTarget.vis.support);
      this.scene.remove(this.liveTarget.vis.group);
      this.liveTarget.vis = null;
    }
    this.liveTarget = null;
    for (const d of this.dying) {
      if (d.support) this._removeSupport(d.support);
      this.scene.remove(d.vis.group);
    }
    this.dying.length = 0;
    for (const r of this.rings) { r.active = false; r.mesh.visible = false; }
    for (const b of this.bursts) { b.active = false; b.points.visible = false; }
    this.tracer.visible = false;
    this.tracerT = 0;
    this.flash.visible = false;
    this.flashT = 0;
  }

  enterPlay(config) {
    this.setEnvironment(config?.environment || "indoor");
    this.mode = "play";
    this.playConfig = config;
    this._clearLive();
    this._resetLiveMats();
    this._setIdleVisible(false);
    this.weaponVisible = true;
    this.weapon.visible = true;
    this.setView(0, 0);
    this.recoil = 0;
    this.flash.visible = false;
    this.renderer.shadowMap.autoUpdate = true;
    this.renderer.shadowMap.needsUpdate = true;
    this._perf.warmup = 2.2;
    this._perf.acc = 0;
    this._perf.frames = 0;
    this._perf.lowStreak = 0;
    this._perf.highStreak = 0;
  }

  enterLobby() {
    this.mode = "lobby";
    this.weaponVisible = false;
    this.weapon.visible = false;
    this._clearLive();
    this.renderer.shadowMap.autoUpdate = false;
    this._setIdleVisible(true);
    const lv = this.activeEnv?.lobby || { y: 1.9, z: 2.5 };
    this.camera.position.set(0, lv.y, lv.z);
    this._perf.acc = 0;
    this._perf.frames = 0;
  }

  setView(yawDeg, pitchDeg) {
    this.viewYaw = clamp(yawDeg, -84, 84);
    this.viewPitch = clamp(pitchDeg, -50, 50);
    this.camera.position.set(0, 1.72, 0);
    this.camera.rotation.set(this.viewPitch * DEG, -this.viewYaw * DEG, 0, "YXZ");
    this.camera.updateMatrixWorld(true);
  }

  nudgeLook(dx, dy) {
    this.lookDX += dx;
    this.lookDY += dy;
  }

  getViewDirection(out = new THREE.Vector3()) {
    return this.camera.getWorldDirection(out);
  }

  /* ─────────────── 靶标生命周期 ─────────────── */

  spawnTarget(target) {
    const sizeDeg = this.playConfig?.sizeDeg || 1.5;
    const place = targetPlacement(target.pitch, sizeDeg);
    const vis = this._makeTargetVisual(false);
    vis.warning = false;
    vis.support = this._makeSupport();
    target.vis = vis;
    target.radiusMeters = place.radius;
    target.visualDistance = place.distance;
    this._resetLiveMats();
    this.liveTarget = target;
    this.scene.add(vis.group);
    dirFromAngles(target.yaw, target.pitch, this._tmpDir);
    vis.group.position.copy(this.camera.position).addScaledVector(this._tmpDir, place.distance);
    vis.group.quaternion.copy(this.camera.quaternion);
    vis.group.scale.setScalar(0.001);
    // 地面支撑杆：脚底落到地面
    this._placeSupport(vis.support, vis.group.position.x, vis.group.position.z, this._footY(vis.group.position, place.radius, target.pitch));
    this.spawnShock(vis.group.position, place.radius, place.radius * 1.5, place.radius * 4.2, 0.36, C.pulse, 0.62);
  }

  _footY(centerPos, worldR, pitchDeg) {
    return centerPos.y - 1.58 * worldR * Math.cos(pitchDeg * DEG);
  }

  _renderLiveTarget(dt, t) {
    const target = this.liveTarget;
    if (!target || !target.vis) return;
    const vis = target.vis;
    const worldR = target.radiusMeters || 0.35;
    const dist = target.visualDistance || TARGET_DISTANCE;
    dirFromAngles(target.yaw, target.pitch, this._tmpDir);
    vis.group.position.copy(this.camera.position).addScaledVector(this._tmpDir, dist);
    vis.group.quaternion.copy(this.camera.quaternion);
    this._placeSupport(vis.support, vis.group.position.x, vis.group.position.z, this._footY(vis.group.position, worldR, target.pitch));

    const age = Math.max(0, target.age || 0);
    const p = clamp(age / 0.22, 0, 1);
    const ease = 1 - Math.pow(1 - p, 3);
    const overshoot = p < 1 ? 1 + 0.12 * Math.sin(p * Math.PI) : 1;
    vis.group.scale.setScalar(Math.max(0.001, worldR * (0.42 + 0.58 * ease) * overshoot));

    const pulse = 0.5 + 0.5 * Math.sin(t * 5.0 + target.uid * 1.71);
    const life = this.playConfig?.lifetime || 0;
    const remaining = life > 0 ? life - age : Infinity;
    const warning = remaining < 0.6 && remaining > 0;
    const m = vis.mats;
    if (warning !== vis.warning) {
      vis.warning = warning;
      m.outline.color.setHex(warning ? C.amber : C.signal);
      m.ringInner.color.setHex(warning ? C.amber : C.signal);
      m.halo.color.setHex(warning ? 0xffb45c : 0xff7a4a);
      m.coreGlow.color.setHex(warning ? 0xffd27a : 0xffc27a);
    }
    const warnPulse = warning ? 0.62 + 0.38 * Math.sin(t * 23 + target.uid) : 1;
    m.coreGlow.opacity = vis.glowBase * (0.72 + 0.28 * pulse) * warnPulse;
    m.halo.opacity = vis.haloBase * (0.86 + 0.14 * Math.sin(t * 2.0 + target.uid)) * (warning ? 0.9 : 1);
    vis.core.scale.setScalar(1 + 0.08 * pulse);
    vis.coreGlow.scale.setScalar(1.05 + 0.08 * pulse);
  }

  _retireLive(kind) {
    const target = this.liveTarget;
    if (!target || !target.vis) return null;
    const vis = target.vis;
    const pos = vis.group.position.clone();
    const R = target.radiusMeters || 0.35;
    if (vis.support) {
      this._removeSupport(vis.support);
      vis.support = null;
    }
    target.vis = null;
    this.liveTarget = null;
    this.dying.push({
      vis, kind, t: 0, dur: kind === "hit" ? 0.3 : 0.25,
      baseScale: Math.max(0.05, vis.group.scale.x), R, uid: target.uid,
    });
    return { pos, R };
  }

  onHitTarget(target) {
    if (target && target.vis) {
      const dist = target.visualDistance || TARGET_DISTANCE;
      dirFromAngles(target.yaw, target.pitch, this._tmpDir);
      const pos = this.camera.position.clone().addScaledVector(this._tmpDir, dist);
      const R = target.radiusMeters || 0.35;
      this._retireLive("hit");
      this.spawnShock(pos, R, R * 1.7, R * 5.6, 0.42, 0xffb066, 0.9);
      this.spawnShock(pos, R, R * 1.2, R * 3.4, 0.3, C.pulse, 0.5);
      this.spawnBurst(pos, 0xffb86e, 36, 3.8);
    }
  }

  onExpireTarget(target) {
    if (target && target.vis) {
      const dist = target.visualDistance || TARGET_DISTANCE;
      dirFromAngles(target.yaw, target.pitch, this._tmpDir);
      const pos = this.camera.position.clone().addScaledVector(this._tmpDir, dist);
      const R = target.radiusMeters || 0.35;
      this._retireLive("expire");
      this.spawnShock(pos, R, R * 1.5, R * 0.6, 0.28, C.amber, 0.5);
    }
  }

  _updateDying(dt) {
    for (let i = this.dying.length - 1; i >= 0; i--) {
      const d = this.dying[i];
      d.t += dt;
      const p = clamp(d.t / d.dur, 0, 1);
      const vis = d.vis;
      vis.group.quaternion.copy(this.camera.quaternion);
      if (d.kind === "hit") {
        const grow = 1 + 0.34 * (1 - Math.pow(1 - p, 2));
        const shrink = 1 - smoothstep(0.32, 1, p);
        vis.group.scale.setScalar(Math.max(0.001, d.baseScale * grow * shrink));
      } else {
        const shrink = 1 - smoothstep(0, 1, p);
        vis.group.scale.setScalar(Math.max(0.001, d.baseScale * (0.5 + 0.5 * shrink) * shrink));
      }
      if (p >= 1) {
        this.scene.remove(vis.group);
        this.dying.splice(i, 1);
      }
    }
  }

  /* ─────────────── 冲击波 / 粒子 / 枪火 ─────────────── */

  spawnShock(position, _baseR, startScale, endScale, dur, color = 0xffa35c, opacity = 0.8) {
    let slot = this.rings.find((r) => !r.active);
    if (!slot) slot = this.rings[0];
    slot.active = true;
    slot.t = 0;
    slot.dur = dur;
    slot.s0 = startScale;
    slot.s1 = endScale;
    slot.o0 = opacity;
    slot.mesh.position.copy(position);
    slot.mesh.quaternion.copy(this.camera.quaternion);
    slot.mesh.scale.setScalar(Math.max(0.001, startScale));
    slot.mesh.material.color.setHex(color);
    slot.mesh.material.opacity = opacity;
    slot.mesh.visible = true;
  }

  spawnBurst(position, color = 0xffa35c, count = 36, speed = 3.8) {
    let slot = this.bursts.find((b) => !b.active);
    if (!slot) slot = this.bursts[0];
    const n = Math.min(count, slot.count);
    slot.active = true;
    slot.t = 0;
    slot.points.position.copy(position);
    slot.points.material.color.setHex(color);
    slot.points.material.size = 0.1 + Math.random() * 0.03;
    slot.points.material.opacity = 1;
    const pos = slot.geo.attributes.position.array;
    for (let i = 0; i < slot.count; i++) {
      if (i >= n) {
        pos[i * 3] = 0; pos[i * 3 + 1] = 0; pos[i * 3 + 2] = 0;
        slot.vel[i * 3] = 0; slot.vel[i * 3 + 1] = 0; slot.vel[i * 3 + 2] = 0;
        continue;
      }
      const u = Math.random() * 2 - 1;
      const a = Math.random() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const sp = speed * (0.28 + Math.pow(Math.random(), 0.55));
      slot.vel[i * 3] = s * Math.cos(a) * sp;
      slot.vel[i * 3 + 1] = u * sp + 0.9;
      slot.vel[i * 3 + 2] = s * Math.sin(a) * sp - 0.6;
      pos[i * 3] = (Math.random() - 0.5) * 0.05;
      pos[i * 3 + 1] = (Math.random() - 0.5) * 0.05;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 0.05;
    }
    slot.geo.attributes.position.needsUpdate = true;
    slot.points.visible = true;
  }

  _updateEffects(dt) {
    for (const r of this.rings) {
      if (!r.active) continue;
      r.t += dt;
      const p = clamp(r.t / r.dur, 0, 1);
      const e = 1 - Math.pow(1 - p, 3);
      r.mesh.scale.setScalar(Math.max(0.001, r.s0 + (r.s1 - r.s0) * e));
      r.mesh.material.opacity = r.o0 * Math.pow(1 - p, 1.5);
      r.mesh.quaternion.copy(this.camera.quaternion);
      if (p >= 1) { r.active = false; r.mesh.visible = false; }
    }
    for (const b of this.bursts) {
      if (!b.active) continue;
      b.t += dt;
      const p = clamp(b.t / b.dur, 0, 1);
      const arr = b.geo.attributes.position.array;
      const damp = Math.exp(-b.drag * dt);
      for (let i = 0; i < b.count; i++) {
        const ix = i * 3;
        arr[ix] += b.vel[ix] * dt;
        arr[ix + 1] += b.vel[ix + 1] * dt;
        arr[ix + 2] += b.vel[ix + 2] * dt;
        b.vel[ix] *= damp;
        b.vel[ix + 1] = b.vel[ix + 1] * damp - b.gravity * dt;
        b.vel[ix + 2] *= damp;
      }
      b.geo.attributes.position.needsUpdate = true;
      b.points.material.opacity = Math.pow(1 - p, 1.2) * 0.95;
      if (p >= 1) { b.active = false; b.points.visible = false; }
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.flash.visible = false;
    }
    if (this.tracerT > 0) {
      this.tracerT -= dt;
      this.tracer.material.opacity = clamp(this.tracerT / 0.065, 0, 1) * 0.8;
      if (this.tracerT <= 0) {
        this.tracer.visible = false;
        this.tracer.material.opacity = 0;
      }
    }
    if (this.dust) this.dust.position.y = Math.sin(this.clockT * 0.18) * 0.2;
  }

  /** 击发反馈：后坐、枪口焰、曳光。endPoint 为命中点或未命中的远端落点 */
  triggerFire(endPoint = null) {
    this.recoil = Math.min(1.35, this.recoil + 0.95);
    this.flashT = 0.06;
    this.flash.visible = true;
    this.flash.material.rotation = Math.random() * Math.PI * 2;
    const sc = 0.34 + Math.random() * 0.14;
    this.flash.scale.set(sc, sc, 1);
    if (endPoint) {
      this.weapon.updateWorldMatrix(true, false);
      const muzzle = this._weaponMuzzle.set(0, 0.03, -0.86).applyMatrix4(this.weapon.matrixWorld);
      const arr = this.tracer.geometry.attributes.position.array;
      arr[0] = muzzle.x; arr[1] = muzzle.y; arr[2] = muzzle.z;
      arr[3] = endPoint.x; arr[4] = endPoint.y; arr[5] = endPoint.z;
      this.tracer.geometry.attributes.position.needsUpdate = true;
      this.tracer.visible = true;
      this.tracer.material.opacity = 0.8;
      this.tracerT = 0.065;
    }
  }

  _updateWeapon(dt, t) {
    const w = this.weapon;
    if (!w.visible) return;
    this.recoil *= Math.exp(-11.5 * dt);
    const targetSwayX = clamp(-this.lookDX * 0.00045, -0.035, 0.035);
    const targetSwayY = clamp(this.lookDY * 0.00035, -0.028, 0.028);
    const k = 1 - Math.exp(-10 * dt);
    this.swayX += (targetSwayX - this.swayX) * k;
    this.swayY += (targetSwayY - this.swayY) * k;
    this.lookDX *= Math.exp(-13 * dt);
    this.lookDY *= Math.exp(-13 * dt);

    const breatheX = Math.sin(t * 1.15) * 0.0022;
    const breatheY = Math.sin(t * 2.05 + 0.7) * 0.0028;
    const rec = this.recoil;
    const base = this.weaponNarrow ? this.weaponBaseNarrow : this.weaponBase;
    const baseRot = this.weaponNarrow ? this.weaponRotNarrow : this.weaponBaseRot;
    w.position.set(
      base.x + this.swayX + breatheX,
      base.y + this.swayY + breatheY + rec * 0.014,
      base.z + rec * 0.082
    );
    w.rotation.set(
      baseRot.x + this.swayY * 0.9 + rec * 0.105,
      baseRot.y + this.swayX * 0.9 + rec * 0.012,
      baseRot.z + this.swayX * 0.7
    );
    if (this.bore) this.bore.material.color.setHex(rec > 0.35 || this.flashT > 0 ? 0xfff1c8 : 0xd06a38);
  }

  /* ─────────────── 尺寸与帧渲染 ─────────────── */

  _applySize() {
    const base = this.lowFx ? 0.7 : Math.min(window.devicePixelRatio || 1, this.maxDpr);
    const pr = Math.max(0.42, base * this.resScale);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.width, this.height, false);
  }

  resize() {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.width = w;
    this.height = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._applySize();
    const narrow = w / h < 0.78;
    if (narrow !== this.weaponNarrow) {
      this.weaponNarrow = narrow;
      if (this.weapon) this.weapon.scale.setScalar(narrow ? 0.84 : 1);
    }
  }

  /**
   * 渲染一帧。
   * @param dt 动画帧时间（已限幅，避免卡顿跳变）
   * @param t 绝对时间（秒）
   * @param rawDt 未限幅的真实帧间隔，用于帧率估计与自适应分辨率
   * @param allowAdapt 是否允许自适应降/升分辨率（仅 running / countdown 时开启）
   */
  render(dt, t, rawDt = dt, allowAdapt = false) {
    if (rawDt && rawDt > 0) this._trackPerf(rawDt, allowAdapt);
    const d = Math.min(dt, 0.05);
    this.clockT += d;
    const now = t ?? this.clockT;

    if (this.mode === "lobby") {
      const lv = this.activeEnv?.lobby || { y: 1.9, z: 2.5, pitch: 2.5, yawAmp: 3.4 };
      this.camera.position.set(0, lv.y + Math.sin(now * 0.11) * 0.045, lv.z);
      this.camera.rotation.set((lv.pitch + Math.sin(now * 0.09 + 1.1) * 0.8) * DEG, -(Math.sin(now * 0.12) * lv.yawAmp) * DEG, 0, "YXZ");
      this.camera.updateMatrixWorld();
      this._renderIdle(now);
      this.weapon.visible = false;
    } else {
      this.camera.position.set(0, 1.72, 0);
      this.weapon.visible = this.weaponVisible;
      this._renderLiveTarget(d, now);
      this._updateWeapon(d, now);
    }
    this._updateDying(d);
    this._updateEffects(d);
    this.renderer.render(this.scene, this.camera);
  }
}