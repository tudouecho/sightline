/**
 * SIGHTLINE · 视准 — 两套射击场景（程序化贴图 + 低绘制调用）
 *  · indoor：大型灰色混凝土室内靶场，荧光灯带、挡弹墙、射击台
 *  · town ：阴天小镇街区靶场，沿街店面、路灯、电线杆、水塔与钟楼（没有太阳）
 * 每个场景自带灯光组，切换时整组显隐；所有贴图在运行时由 Canvas 绘制，无外部素材。
 */
import * as THREE from "../vendor/three.module.js";

const DEG = Math.PI / 180;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function canvasOf(w, h, draw) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  draw(g, w, h);
  return c;
}

function texFromCanvas(canvas, renderer, { repeat = false, aniso = 4 } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  }
  t.anisotropy = Math.min(aniso, renderer.capabilities.getMaxAnisotropy());
  t.needsUpdate = true;
  return t;
}

function addInstanced(parent, geometry, material, items, { castShadow = false, receiveShadow = false, colors = false } = {}) {
  if (!items.length) return null;
  const mesh = new THREE.InstancedMesh(geometry, material, items.length);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  items.forEach((it, i) => {
    dummy.position.set(it.x || 0, it.y || 0, it.z || 0);
    dummy.rotation.set(it.rx || 0, it.ry || 0, it.rz || 0);
    dummy.scale.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (colors) mesh.setColorAt(i, color.set(it.color ?? 0xffffff));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (colors && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  mesh.frustumCulled = false;
  parent.add(mesh);
  return mesh;
}

/* ═════════════════════════════════════════════════════════════
   程序化贴图
   ═════════════════════════════════════════════════════════════ */

function makeIndoorFloor(renderer, aniso) {
  const S = 1024;
  const x0 = -16;
  const zFar = -38;
  const W = 32;
  const L = 42;
  const c = canvasOf(S, S, (g) => {
    const px = (x) => ((x - x0) / W) * S;
    const pz = (z) => ((z - zFar) / L) * S;
    const rnd = rng(20261222);
    g.fillStyle = "#7d8182";
    g.fillRect(0, 0, S, S);
    // 大块深浅变化与水渍
    for (let i = 0; i < 34; i++) {
      const cx = rnd() * S;
      const cy = rnd() * S;
      const r = 70 + rnd() * 190;
      const rg = g.createRadialGradient(cx, cy, 0, cx, cy, r);
      const light = rnd() > 0.5;
      rg.addColorStop(0, light ? "rgba(255,255,255,0.055)" : "rgba(18,22,24,0.09)");
      rg.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = rg;
      g.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
    // 混凝土颗粒
    for (let i = 0; i < 9000; i++) {
      const light = rnd() > 0.52;
      g.fillStyle = light ? `rgba(235,240,240,${(0.03 + rnd() * 0.06).toFixed(3)})` : `rgba(15,18,20,${(0.04 + rnd() * 0.1).toFixed(3)})`;
      g.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2.4, 1 + rnd() * 2.4);
    }
    // 中央主靶道略有区分
    g.fillStyle = "rgba(255,255,255,0.025)";
    g.fillRect(px(-3.25), 0, px(3.25) - px(-3.25), S);
    // 伸缩缝（横纵）
    g.lineWidth = 3;
    for (const x of [-13, -9.75, -6.5, -3.25, 0, 3.25, 6.5, 9.75, 13]) {
      g.strokeStyle = "rgba(26,29,31,0.4)";
      g.beginPath(); g.moveTo(px(x), 0); g.lineTo(px(x), S); g.stroke();
      g.strokeStyle = "rgba(255,255,255,0.09)";
      g.beginPath(); g.moveTo(px(x) + 2.5, 0); g.lineTo(px(x) + 2.5, S); g.stroke();
    }
    for (let z = -36; z <= 2; z += 4) {
      g.strokeStyle = z === 0 ? "rgba(20,22,24,0.55)" : "rgba(26,29,31,0.34)";
      g.beginPath(); g.moveTo(0, pz(z)); g.lineTo(S, pz(z)); g.stroke();
      g.strokeStyle = "rgba(255,255,255,0.07)";
      g.beginPath(); g.moveTo(0, pz(z) + 2.2); g.lineTo(S, pz(z) + 2.2); g.stroke();
    }
    // 车道边线（安全黄）
    const yellow = "#d5ad47";
    for (const x of [-3.25, 3.25]) {
      g.fillStyle = yellow;
      g.globalAlpha = 0.86;
      g.fillRect(px(x) - 2.5, pz(-35.5), 5, pz(2.6) - pz(-35.5));
      g.globalAlpha = 1;
    }
    for (const x of [-13, -9.75, -6.5, 6.5, 9.75, 13]) {
      g.fillStyle = "rgba(213,173,71,0.45)";
      g.fillRect(px(x) - 1.5, pz(-35), 3, pz(2) - pz(-35));
    }
    // 侧道编号
    g.save();
    g.font = '700 30px "DIN Condensed","Arial Narrow",sans-serif';
    g.fillStyle = "rgba(236,224,190,0.34)";
    g.textAlign = "center";
    g.fillText("02", px(-4.9), pz(-3.6));
    g.fillText("03", px(4.9), pz(-3.6));
    g.fillText("04", px(-8.1), pz(-5.8));
    g.fillText("05", px(8.1), pz(-5.8));
    g.restore();

    // 击发线：黄黑警戒带
    g.save();
    const yF = pz(-0.2);
    const bandH = 13;
    g.beginPath();
    g.rect(px(-3.1), yF - bandH / 2, px(3.1) - px(-3.1), bandH);
    g.clip();
    g.fillStyle = "#d7ae45";
    g.fillRect(px(-3.1), yF - bandH / 2, px(3.1) - px(-3.1), bandH);
    g.strokeStyle = "rgba(24,26,28,0.85)";
    g.lineWidth = 8;
    for (let x = -760; x < S; x += 44) {
      g.beginPath(); g.moveTo(x, yF + 14); g.lineTo(x + 24, yF - 14); g.stroke();
    }
    g.restore();

    // 距离标尺与读数
    g.save();
    g.textAlign = "left";
    g.textBaseline = "middle";
    for (const d of [5, 10, 15, 20, 25, 30]) {
      const z = -d;
      g.strokeStyle = "rgba(226,197,120,0.72)";
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(px(-2.35), pz(z)); g.lineTo(px(2.35), pz(z));
      g.moveTo(px(-2.35), pz(z) - 7); g.lineTo(px(-2.35), pz(z) + 7);
      g.moveTo(px(2.35), pz(z) - 7); g.lineTo(px(2.35), pz(z) + 7);
      g.stroke();
      g.font = '700 19px "DIN Condensed","Arial Narrow",sans-serif';
      g.fillStyle = "rgba(238,222,176,0.7)";
      g.fillText(`${d}M`, px(1.72), pz(z) - 15);
    }
    g.restore();

    // 角度刻度（站在原点看：±15° 到 ±75°）
    const ox = px(0);
    const oz = pz(0);
    g.save();
    g.lineCap = "round";
    for (const a of [-75, -60, -45, -30, -15, 15, 30, 45, 60, 75]) {
      const rad = a * DEG;
      const r1 = 2.55;
      const r2 = 5.3;
      const x1 = px(Math.sin(rad) * r1);
      const z1 = pz(-Math.cos(rad) * r1);
      const x2 = px(Math.sin(rad) * r2);
      const z2 = pz(-Math.cos(rad) * r2);
      g.strokeStyle = "rgba(224,190,100,0.44)";
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(x1, z1); g.lineTo(x2, z2); g.stroke();
      // 外端短横刻度
      const tx = Math.cos(rad) * 12;
      const tz = Math.sin(rad) * 12 * (L / W);
      g.beginPath(); g.moveTo(x2 - tx, z2 - tz); g.lineTo(x2 + tx, z2 + tz); g.stroke();
      g.font = '700 18px "DIN Condensed","Arial Narrow",sans-serif';
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillStyle = "rgba(236,218,164,0.64)";
      g.fillText(`${a > 0 ? "+" : "−"}${Math.abs(a)}°`, px(Math.sin(rad) * 5.92), pz(-Math.cos(rad) * 5.92) + 1);
    }
    g.strokeStyle = "rgba(224,190,100,0.22)";
    g.lineWidth = 2;
    g.beginPath();
    for (let a = -75; a <= 75; a += 5) {
      const rad = a * DEG;
      const x = px(Math.sin(rad) * 5.45);
      const z = pz(-Math.cos(rad) * 5.45);
      if (a === -75) g.moveTo(x, z); else g.lineTo(x, z);
    }
    g.stroke();
    g.restore();

    // 擦痕、橡胶印、零星污渍
    for (let i = 0; i < 46; i++) {
      g.save();
      g.translate(rnd() * S, rnd() * S);
      g.rotate(rnd() * Math.PI);
      g.strokeStyle = `rgba(20,22,24,${(0.08 + rnd() * 0.16).toFixed(3)})`;
      g.lineWidth = 1 + rnd() * 3;
      g.beginPath();
      g.moveTo(-18 - rnd() * 30, 0);
      g.lineTo(18 + rnd() * 30, 0);
      g.stroke();
      g.restore();
    }
    g.fillStyle = "rgba(12,14,16,0.28)";
    for (let i = 0; i < 10; i++) {
      g.beginPath();
      g.ellipse(ox + (rnd() - 0.5) * 160, oz + 30 + (rnd() - 0.5) * 90, 10 + rnd() * 24, 4 + rnd() * 9, rnd() * 3, 0, Math.PI * 2);
      g.fill();
    }
    // 近端暗角
    const vg = g.createLinearGradient(0, S * 0.82, 0, S);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, "rgba(10,12,14,0.16)");
    g.fillStyle = vg;
    g.fillRect(0, S * 0.8, S, S * 0.2);
  });
  return texFromCanvas(c, renderer, { aniso });
}

function makeConcreteWall(renderer, aniso) {
  const S = 512;
  const c = canvasOf(S, S, (g) => {
    const rnd = rng(77123);
    g.fillStyle = "#989c9c";
    g.fillRect(0, 0, S, S);
    for (let i = 0; i < 20; i++) {
      const x = rnd() * S, y = rnd() * S, r = 40 + rnd() * 120;
      const rg = g.createRadialGradient(x, y, 0, x, y, r);
      rg.addColorStop(0, rnd() > 0.5 ? "rgba(255,255,255,0.07)" : "rgba(30,34,36,0.09)");
      rg.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = rg;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // 抹灰颗粒
    for (let i = 0; i < 5200; i++) {
      g.fillStyle = rnd() > 0.5 ? `rgba(250,250,248,${(0.035 + rnd() * 0.06).toFixed(3)})` : `rgba(25,28,30,${(0.04 + rnd() * 0.1).toFixed(3)})`;
      g.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2.2, 1 + rnd() * 2.2);
    }
    // 模板拼缝
    for (const y of [0, 170, 341, 512]) {
      g.fillStyle = "rgba(40,44,46,0.32)";
      g.fillRect(0, y - 2, S, 3);
      g.fillStyle = "rgba(255,255,255,0.08)";
      g.fillRect(0, y + 1, S, 1.5);
    }
    // 对拉螺栓孔
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 4; col++) {
        const x = 52 + col * 136 + (row % 2) * 22;
        const y = 60 + row * 170;
        g.fillStyle = "rgba(28,31,33,0.5)";
        g.beginPath(); g.arc(x, y, 4.2, 0, Math.PI * 2); g.fill();
        g.fillStyle = "rgba(255,255,255,0.14)";
        g.beginPath(); g.arc(x - 1, y - 1, 2, 0, Math.PI * 2); g.fill();
      }
    }
    // 垂直水渍
    for (let i = 0; i < 7; i++) {
      const x = rnd() * S;
      const w = 8 + rnd() * 26;
      const grd = g.createLinearGradient(0, 0, 0, S);
      grd.addColorStop(0, "rgba(25,28,30,0.2)");
      grd.addColorStop(0.7, "rgba(25,28,30,0.04)");
      grd.addColorStop(1, "rgba(25,28,30,0)");
      g.fillStyle = grd;
      g.fillRect(x, 0, w, S * (0.4 + rnd() * 0.5));
    }
    // 竖向施工缝
    g.fillStyle = "rgba(30,33,35,0.35)";
    g.fillRect(0, 0, 3, S);
  });
  return texFromCanvas(c, renderer, { repeat: true, aniso });
}

function makeBackstop(renderer, aniso) {
  const W = 512;
  const H = 256;
  const c = canvasOf(W, H, (g) => {
    const rnd = rng(9091);
    g.fillStyle = "#282d30";
    g.fillRect(0, 0, W, H);
    // 橡胶挡弹层：横向条带
    for (let y = 4; y < H - 26; y += 18) {
      g.fillStyle = "rgba(255,255,255,0.055)";
      g.fillRect(0, y, W, 3);
      g.fillStyle = "rgba(0,0,0,0.34)";
      g.fillRect(0, y + 10, W, 4);
    }
    for (let i = 0; i < 500; i++) {
      g.fillStyle = rnd() > 0.55 ? "rgba(190,195,195,0.08)" : "rgba(0,0,0,0.2)";
      g.fillRect(rnd() * W, rnd() * (H - 30), 1 + rnd() * 3, 1 + rnd() * 2);
    }
    for (let x = 18; x < W; x += 48) {
      g.fillStyle = "rgba(12,14,15,0.65)";
      g.beginPath(); g.arc(x, 14, 3, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(x, H - 34, 3, 0, Math.PI * 2); g.fill();
    }
    // 底部黄黑警示带
    g.save();
    g.beginPath();
    g.rect(0, H - 26, W, 26);
    g.clip();
    g.fillStyle = "#d3aa3f";
    g.fillRect(0, H - 26, W, 26);
    g.strokeStyle = "#1e2224";
    g.lineWidth = 12;
    for (let x = -40; x < W + 40; x += 36) {
      g.beginPath(); g.moveTo(x, H); g.lineTo(x + 28, H - 26); g.stroke();
    }
    g.restore();
  });
  return texFromCanvas(c, renderer, { aniso });
}

function makeIndoorSign(renderer, aniso) {
  const W = 1024;
  const H = 300;
  const c = canvasOf(W, H, (g) => {
    g.fillStyle = "#1b292e";
    g.fillRect(0, 0, W, H);
    g.strokeStyle = "#d6b25c";
    g.lineWidth = 8;
    g.strokeRect(18, 18, W - 36, H - 36);
    g.strokeStyle = "rgba(214,178,92,0.32)";
    g.lineWidth = 2;
    g.strokeRect(34, 34, W - 68, H - 68);
    g.fillStyle = "#e9e2d0";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = '700 112px "DIN Condensed","Avenir Next Condensed","Arial Narrow",sans-serif';
    g.fillText("SIGHTLINE  RANGE  07", W / 2, 122);
    g.fillStyle = "#d6b25c";
    g.font = '600 44px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif';
    g.fillText("视准 · 室内混凝土靶场", W / 2, 208);
    g.fillStyle = "rgba(233,226,208,0.55)";
    g.font = '600 26px "DIN Condensed","Arial Narrow",sans-serif';
    g.fillText("INDOOR TRAINING FACILITY  ·  25 M", W / 2, 256);
  });
  return texFromCanvas(c, renderer, { aniso });
}

function makeLaneSign(renderer, aniso) {
  const W = 512;
  const H = 128;
  const c = canvasOf(W, H, (g) => {
    g.fillStyle = "#d6b047";
    g.fillRect(0, 0, W, H);
    g.strokeStyle = "#1c2224";
    g.lineWidth = 10;
    g.strokeRect(8, 8, W - 16, H - 16);
    g.fillStyle = "#1c2224";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = '700 76px "DIN Condensed","Arial Narrow",sans-serif';
    g.fillText("LANE 01  ·  25 M", W / 2, H / 2 + 4);
  });
  return texFromCanvas(c, renderer, { aniso });
}

function makeTownGround(renderer, aniso) {
  const S = 1024;
  const x0 = -28;
  const zFar = -64;
  const W = 56;
  const L = 74;
  const c = canvasOf(S, S, (g) => {
    const px = (x) => ((x - x0) / W) * S;
    const pz = (z) => ((z - zFar) / L) * S;
    const rnd = rng(314159);
    g.fillStyle = "#585d5e";
    g.fillRect(0, 0, S, S);
    // 沥青颗粒
    for (let i = 0; i < 9500; i++) {
      const light = rnd() > 0.5;
      g.fillStyle = light ? `rgba(230,232,228,${(0.025 + rnd() * 0.05).toFixed(3)})` : `rgba(10,12,14,${(0.04 + rnd() * 0.09).toFixed(3)})`;
      g.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2, 1 + rnd() * 2);
    }
    // 人行道 / 广场：两侧浅色混凝土板
    for (const [xa, xb] of [[5.35, 28], [-28, -5.35]]) {
      g.fillStyle = "#8e9291";
      g.fillRect(px(xa), 0, px(xb) - px(xa), S);
      // 地砖分缝
      g.strokeStyle = "rgba(40,44,45,0.24)";
      g.lineWidth = 1.5;
      for (let x = xa; x <= xb; x += 1.35) {
        g.beginPath(); g.moveTo(px(x), 0); g.lineTo(px(x), S); g.stroke();
      }
      for (let z = zFar; z <= 10; z += 1.35) {
        g.beginPath(); g.moveTo(px(xa), pz(z)); g.lineTo(px(xb), pz(z)); g.stroke();
      }
      // 靠近店面处的轻微积灰
      g.fillStyle = "rgba(30,32,33,0.12)";
      g.fillRect(px(xa), 0, px(xb) - px(xa), S);
    }
    // 路缘石
    for (const x of [-5.25, 5.25]) {
      g.fillStyle = "#bcbdb6";
      g.fillRect(px(x) - 3, 0, 6, S);
      g.fillStyle = "rgba(20,22,24,0.42)";
      g.fillRect(px(x) + (x > 0 ? -3 : 3), 0, 5, S);
    }
    // 主街沥青
    g.fillStyle = "#4b5052";
    g.fillRect(px(-5.15), 0, px(5.15) - px(-5.15), S);
    for (let i = 0; i < 3400; i++) {
      const x = px(-5.15) + rnd() * (px(5.15) - px(-5.15));
      const y = rnd() * S;
      g.fillStyle = rnd() > 0.5 ? `rgba(220,222,218,${(0.03 + rnd() * 0.05).toFixed(3)})` : `rgba(8,10,12,${(0.05 + rnd() * 0.1).toFixed(3)})`;
      g.fillRect(x, y, 1 + rnd() * 2.2, 1 + rnd() * 2.2);
    }
    // 道路中央虚线
    g.fillStyle = "rgba(220,211,176,0.82)";
    for (let z = -62; z < 9; z += 4.2) {
      g.fillRect(px(-0.09), pz(z), px(0.09) - px(-0.09), pz(z + 2.0) - pz(z));
    }
    // 道路边线
    for (const x of [-4.85, 4.85]) {
      g.fillStyle = "rgba(220,217,200,0.38)";
      g.fillRect(px(x) - 1.5, 0, 3, S);
    }
    // 斑马线（玩家前方）
    g.fillStyle = "rgba(222,220,208,0.78)";
    for (let i = 0; i < 7; i++) {
      const x = -4.25 + i * 1.25;
      g.fillRect(px(x), pz(-2.75), px(x + 0.58) - px(x), pz(-0.95) - pz(-2.75));
    }
    // 城镇靶场击发线
    g.save();
    const fy = pz(-0.15);
    g.beginPath();
    g.rect(px(-3.4), fy - 7, px(3.4) - px(-3.4), 14);
    g.clip();
    g.fillStyle = "#d5ae46";
    g.fillRect(px(-3.4), fy - 7, px(3.4) - px(-3.4), 14);
    g.strokeStyle = "rgba(24,26,28,0.85)";
    g.lineWidth = 8;
    for (let x = px(-3.4) - 30; x < px(3.4) + 30; x += 44) {
      g.beginPath(); g.moveTo(x, fy + 12); g.lineTo(x + 24, fy - 12); g.stroke();
    }
    g.restore();
    // 停车位线（远端两侧）
    g.strokeStyle = "rgba(225,220,200,0.5)";
    g.lineWidth = 2.5;
    for (const side of [-1, 1]) {
      for (let z = -39; z <= -23; z += 4.2) {
        g.beginPath();
        g.moveTo(px(side * 3.2), pz(z));
        g.lineTo(px(side * 5.0), pz(z));
        g.stroke();
      }
    }
    // 井盖
    for (const [mx, mz] of [[2.3, -18], [-3.2, -27], [1.2, -36]]) {
      g.fillStyle = "#3f4546";
      g.beginPath(); g.arc(px(mx), pz(mz), 9.5, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "rgba(190,196,194,0.45)";
      g.lineWidth = 2;
      g.beginPath(); g.arc(px(mx), pz(mz), 7, 0, Math.PI * 2); g.stroke();
    }
    // 修补块与油渍
    for (let i = 0; i < 7; i++) {
      const x = px(-4.4 + rnd() * 8.8);
      const y = pz(-58 + rnd() * 55);
      const w = 20 + rnd() * 50;
      const h = 14 + rnd() * 34;
      g.fillStyle = "rgba(16,18,20,0.18)";
      g.fillRect(x, y, w, h);
    }
    // 裂纹
    for (let i = 0; i < 9; i++) {
      g.strokeStyle = "rgba(18,20,22,0.4)";
      g.lineWidth = 1.2 + rnd() * 1.4;
      let x = px(-5 + rnd() * 10);
      let y = pz(-60 + rnd() * 66);
      g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 5; k++) {
        x += (rnd() - 0.5) * 26;
        y += 6 + rnd() * 18;
        g.lineTo(x, y);
      }
      g.stroke();
    }
  });
  return texFromCanvas(c, renderer, { aniso });
}

const FACADE_STYLES = [
  { wall: "#7d5b4e", trim: "#d8ccb4", dark: "#2c3a3d", glass: "#ffd28c", awning: "#3d6a61", brick: true },
  { wall: "#b4aa97", trim: "#59625f", dark: "#2b3638", glass: "#ffd490", awning: "#8e4c40", brick: false },
  { wall: "#586f6f", trim: "#d1c8b6", dark: "#202c2f", glass: "#ffd08a", awning: "#b58845", brick: false },
  { wall: "#a18e70", trim: "#554a40", dark: "#2a3234", glass: "#ffd48f", awning: "#3f5c6e", brick: true },
  { wall: "#5c6468", trim: "#cec5b4", dark: "#222c30", glass: "#ffcf87", awning: "#944b3f", brick: false },
];

function makeFacade(renderer, styleIdx, seed, aniso) {
  const W = 384;
  const H = 512;
  const st = FACADE_STYLES[styleIdx % FACADE_STYLES.length];
  const c = canvasOf(W, H, (g) => {
    const rnd = rng(seed);
    g.fillStyle = st.wall;
    g.fillRect(0, 0, W, H);
    // 墙面材质颗粒
    for (let i = 0; i < 1800; i++) {
      g.fillStyle = rnd() > 0.5 ? `rgba(255,255,255,${(0.03 + rnd() * 0.06).toFixed(3)})` : `rgba(10,12,14,${(0.04 + rnd() * 0.08).toFixed(3)})`;
      g.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 5, 2 + rnd() * 5);
    }
    if (st.brick) {
      for (let y = 10; y < H; y += 10) {
        g.fillStyle = "rgba(20,18,16,0.17)";
        g.fillRect(0, y, W, 1.2);
        for (let x = (Math.floor(y / 10) % 2) * 16; x < W; x += 32) {
          g.fillRect(x, y, 1.2, 10);
        }
      }
    } else {
      // 灰泥雨痕
      for (let i = 0; i < 8; i++) {
        const x = rnd() * W;
        const grd = g.createLinearGradient(0, 0, 0, H);
        grd.addColorStop(0, "rgba(20,22,22,0.2)");
        grd.addColorStop(1, "rgba(20,22,22,0)");
        g.fillStyle = grd;
        g.fillRect(x, 0, 3 + rnd() * 9, 120 + rnd() * 220);
      }
    }
    // 顶部女儿墙压顶
    g.fillStyle = st.trim;
    g.fillRect(0, 0, W, 14);
    g.fillStyle = "rgba(0,0,0,0.22)";
    g.fillRect(0, 14, W, 3);
    // 楼层窗
    const gY = Math.floor(H * 0.66);
    const floors = 3;
    for (let f = 0; f < floors; f++) {
      const y = gY - (f + 1) * 122 + 22;
      for (let col = 0; col < 3; col++) {
        const x = 28 + col * 114;
        const w = 78;
        const h = 82;
        // 窗框与过梁
        g.fillStyle = "rgba(15,17,18,0.28)";
        g.fillRect(x - 4, y - 3, w + 8, h + 9);
        g.fillStyle = st.trim;
        g.fillRect(x - 3, y - 3, w + 6, 6);
        g.fillRect(x - 5, y + h - 2, w + 10, 7);
        const lit = rnd() < 0.46;
        const gg = g.createLinearGradient(0, y, 0, y + h);
        if (lit) {
          gg.addColorStop(0, "#ffe2a6");
          gg.addColorStop(0.55, st.glass);
          gg.addColorStop(1, "#b07e42");
        } else {
          gg.addColorStop(0, "#4d5d62");
          gg.addColorStop(0.55, "#344347");
          gg.addColorStop(1, "#253135");
        }
        g.fillStyle = gg;
        g.fillRect(x, y, w, h);
        // 窗帘 / 室内剪影
        if (lit) {
          g.fillStyle = "rgba(80,55,35,0.32)";
          g.fillRect(x + 4, y + 4, 14, h - 8);
          g.fillRect(x + w - 20, y + 4, 16, h - 8);
        }
        // 窗棂
        g.fillStyle = st.dark;
        g.fillRect(x + w / 2 - 2, y, 4, h);
        g.fillRect(x, y + h / 2 - 2, w, 4);
        g.fillRect(x - 1, y - 1, 2, h + 2);
        g.fillRect(x + w - 1, y - 1, 2, h + 2);
      }
      // 腰线
      g.fillStyle = "rgba(0,0,0,0.15)";
      g.fillRect(0, gY - f * 122 - 1, W, 3);
    }
    // 底层店面
    g.fillStyle = "rgba(12,15,16,0.26)";
    g.fillRect(0, gY, W, H - gY);
    g.fillStyle = st.trim;
    g.fillRect(0, gY, W, 5);
    // 大橱窗
    const wx = 22;
    const wy = gY + 36;
    const ww = 224;
    const wh = H - wy - 26;
    g.fillStyle = st.dark;
    g.fillRect(wx - 6, wy - 6, ww + 12, wh + 12);
    const wg = g.createLinearGradient(0, wy, 0, wy + wh);
    wg.addColorStop(0, "rgba(255,216,150,0.92)");
    wg.addColorStop(0.55, "rgba(203,150,90,0.82)");
    wg.addColorStop(1, "rgba(73,64,54,0.92)");
    g.fillStyle = wg;
    g.fillRect(wx, wy, ww, wh);
    // 橱窗里的货架剪影
    g.fillStyle = "rgba(46,38,30,0.45)";
    for (let s = 0; s < 3; s++) g.fillRect(wx + 14, wy + 28 + s * 34, ww - 28, 5);
    for (let s = 0; s < 9; s++) g.fillRect(wx + 22 + s * 22, wy + 16 + (s % 3) * 34, 9, 12);
    g.fillStyle = st.dark;
    g.fillRect(wx + ww / 2 - 2, wy, 4, wh);
    // 门
    const dx = 268;
    const dw = 66;
    g.fillStyle = st.dark;
    g.fillRect(dx - 5, gY + 34, dw + 10, H - gY - 34);
    const dg = g.createLinearGradient(0, gY + 40, 0, H);
    dg.addColorStop(0, "rgba(255,215,150,0.72)");
    dg.addColorStop(1, "rgba(74,62,50,0.92)");
    g.fillStyle = dg;
    g.fillRect(dx, gY + 40, dw, H - gY - 50);
    g.fillStyle = st.dark;
    g.fillRect(dx + dw / 2 - 2, gY + 40, 4, H - gY - 50);
    g.fillStyle = "#d8b26a";
    g.beginPath(); g.arc(dx + dw - 12, gY + 150, 3, 0, Math.PI * 2); g.fill();
    // 雨棚条带
    g.fillStyle = st.awning;
    g.fillRect(12, gY + 10, W - 24, 20);
    g.fillStyle = "rgba(255,255,255,0.16)";
    for (let x = 12; x < W - 24; x += 34) g.fillRect(x, gY + 10, 17, 20);
    g.fillStyle = "rgba(0,0,0,0.28)";
    g.fillRect(12, gY + 29, W - 24, 3);
    // 墙根污渍
    const bg = g.createLinearGradient(0, H - 40, 0, H);
    bg.addColorStop(0, "rgba(15,15,14,0)");
    bg.addColorStop(1, "rgba(15,15,14,0.34)");
    g.fillStyle = bg;
    g.fillRect(0, H - 40, W, 40);
  });
  return texFromCanvas(c, renderer, { aniso });
}

const SIGN_SPECS = {
  DINER: ["#7c3a2e", "#f4e6c6", "#e3b86d"],
  MARKET: ["#28483f", "#f0e8d0", "#e4bd6d"],
  HARDWARE: ["#2f4a5c", "#f3ead4", "#e4c175"],
  HOTEL: ["#5d3a36", "#f5e7ca", "#e7bf7d"],
  CAFE: ["#4b3b2d", "#f4e7cf", "#e4b66d"],
  GARAGE: ["#384247", "#f3e8cb", "#d6ad59"],
  BOOKS: ["#4f4037", "#f4e6c9", "#dfb36d"],
  INN: ["#31484d", "#f2e7ce", "#ddb46e"],
  "TOWN HALL": ["#3a494c", "#f4ead2", "#ddb16a"],
};

function makeSign(renderer, text, aniso) {
  const spec = SIGN_SPECS[text] || ["#3b4446", "#f3ead2", "#dfb36a"];
  const [bg, fg, border] = spec;
  const W = 384;
  const H = 96;
  const c = canvasOf(W, H, (g) => {
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = border;
    g.lineWidth = 5;
    g.strokeRect(6, 6, W - 12, H - 12);
    g.fillStyle = "rgba(0,0,0,0.18)";
    for (let i = 0; i < 220; i++) g.fillRect(Math.random() * W, Math.random() * H, 2, 2);
    g.fillStyle = fg;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const size = text.length > 8 ? 42 : 50;
    g.font = `700 ${size}px "DIN Condensed","Avenir Next Condensed","Arial Narrow",sans-serif`;
    g.fillText(text, W / 2, H / 2 + 4);
  });
  return texFromCanvas(c, renderer, { aniso });
}

function makeClock(renderer, aniso) {
  const S = 256;
  const c = canvasOf(S, S, (g) => {
    g.clearRect(0, 0, S, S);
    g.fillStyle = "#2f3a3d";
    g.beginPath(); g.arc(S / 2, S / 2, 122, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#e8dfc7";
    g.beginPath(); g.arc(S / 2, S / 2, 108, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "#394446";
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const r1 = i % 3 === 0 ? 84 : 92;
      g.lineWidth = i % 3 === 0 ? 5 : 2.5;
      g.beginPath();
      g.moveTo(S / 2 + Math.cos(a) * r1, S / 2 + Math.sin(a) * r1);
      g.lineTo(S / 2 + Math.cos(a) * 98, S / 2 + Math.sin(a) * 98);
      g.stroke();
    }
    // 10:10
    g.strokeStyle = "#263134";
    g.lineCap = "round";
    g.lineWidth = 8;
    g.beginPath(); g.moveTo(S / 2, S / 2); g.lineTo(S / 2 - 46, S / 2 - 26); g.stroke();
    g.lineWidth = 5;
    g.beginPath(); g.moveTo(S / 2, S / 2); g.lineTo(S / 2 + 62, S / 2 - 34); g.stroke();
    g.fillStyle = "#263134";
    g.beginPath(); g.arc(S / 2, S / 2, 8, 0, Math.PI * 2); g.fill();
  });
  return texFromCanvas(c, renderer, { aniso });
}

function makeTownSky() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 top = vec3(0.150, 0.205, 0.240);
        vec3 mid = vec3(0.385, 0.445, 0.468);
        vec3 horizon = vec3(0.690, 0.712, 0.684);
        vec3 col = mix(horizon, mid, smoothstep(0.0, 0.20, h));
        col = mix(col, top, smoothstep(0.16, 0.82, h));
        // 柔和云带（无太阳、无高亮光斑）
        float cloud = sin(d.x * 7.0 + d.z * 4.0 + sin(d.z * 9.0) * 0.7) * 0.5 + 0.5;
        cloud *= smoothstep(0.06, 0.22, h) * (1.0 - smoothstep(0.45, 0.8, h));
        col += vec3(0.075, 0.08, 0.078) * cloud;
        float cloud2 = sin(d.x * 15.0 - d.z * 9.0 + 1.3) * 0.5 + 0.5;
        cloud2 *= smoothstep(0.22, 0.4, h) * (1.0 - smoothstep(0.62, 0.9, h));
        col -= vec3(0.035, 0.035, 0.03) * cloud2;
        col = mix(col, vec3(0.26, 0.30, 0.30), smoothstep(0.0, -0.22, h));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/** 生成两套场景共用的所有程序化贴图 */
export function buildRangeTextures(renderer, glowTex) {
  const aniso = 4;
  const facadeSeeds = [101, 223, 367, 419, 571];
  const facades = FACADE_STYLES.map((_, i) => makeFacade(renderer, i, facadeSeeds[i], aniso));
  const signs = {};
  for (const k of Object.keys(SIGN_SPECS)) signs[k] = makeSign(renderer, k, aniso);
  return {
    indoorFloor: makeIndoorFloor(renderer, aniso),
    indoorWall: makeConcreteWall(renderer, aniso),
    indoorBackstop: makeBackstop(renderer, aniso),
    indoorSign: makeIndoorSign(renderer, aniso),
    indoorLaneSign: makeLaneSign(renderer, aniso),
    townGround: makeTownGround(renderer, aniso),
    townFacades: facades,
    townSigns: signs,
    townClock: makeClock(renderer, aniso),
    glowTex,
  };
}

/* ═════════════════════════════════════════════════════════════
   室内混凝土靶场
   ═════════════════════════════════════════════════════════════ */

function configureShadow(sun, { size = 1024, left = -13, right = 13, top = 12, bottom = -9, near = 1, far = 46 } = {}) {
  sun.castShadow = true;
  sun.shadow.mapSize.set(size, size);
  sun.shadow.camera.left = left;
  sun.shadow.camera.right = right;
  sun.shadow.camera.top = top;
  sun.shadow.camera.bottom = bottom;
  sun.shadow.camera.near = near;
  sun.shadow.camera.far = far;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.035;
}

function cloneTex(tex, rx, ry) {
  const t = tex.clone();
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.needsUpdate = true;
  return t;
}

export function buildIndoorRange(textures) {
  const group = new THREE.Group();
  const add = (m) => { group.add(m); return m; };
  const lam = (opts) => new THREE.MeshLambertMaterial(opts);

  // 光照：无太阳，仅室内均匀顶光 + 一盏从前上方打来的主光（只让靶标投影）
  const hemi = new THREE.HemisphereLight(0xf0f4f6, 0x757b7d, 1.28);
  add(hemi);
  const key = new THREE.DirectionalLight(0xf7f8f4, 2.15);
  key.position.set(5, 16, 7);
  key.target.position.set(0, 1.2, -10);
  configureShadow(key, { left: -15, right: 15, top: 17, bottom: -11, near: 1, far: 52 });
  add(key);
  add(key.target);

  // 地面（整张靶道贴图：距离线、角度刻度、击发线、车道号）
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(32, 42), lam({ map: textures.indoorFloor }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0, -17);
  floor.receiveShadow = true;
  add(floor);

  // 高大顶棚（11.4m，保证 ±28° 高仰角靶也在室内）
  const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(32, 42), new THREE.MeshBasicMaterial({ map: cloneTex(textures.indoorWall, 4, 10.5), color: 0xb9bfc1 }));
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.set(0, 11.4, -17);
  add(ceiling);

  // 三面墙
  const wallMatLong = lam({ map: cloneTex(textures.indoorWall, 5.2, 1.9) });
  const left = new THREE.Mesh(new THREE.PlaneGeometry(42, 11.4), wallMatLong);
  left.rotation.y = Math.PI / 2;
  left.position.set(-16, 5.7, -17);
  add(left);
  const right = new THREE.Mesh(new THREE.PlaneGeometry(42, 11.4), wallMatLong);
  right.rotation.y = -Math.PI / 2;
  right.position.set(16, 5.7, -17);
  add(right);
  const backWall = new THREE.Mesh(new THREE.PlaneGeometry(32, 11.4), lam({ map: cloneTex(textures.indoorWall, 4, 1.9), color: 0xdadada }));
  backWall.position.set(0, 5.7, -38);
  add(backWall);

  // 墙裙与黄色腰线
  const dadoMat = lam({ color: 0x5b6162 });
  const lineMat = lam({ color: 0xc8a442 });
  for (const s of [-1, 1]) {
    const dado = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.1, 42), dadoMat);
    dado.position.set(s * 15.9, 0.55, -17);
    add(dado);
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.075, 42), lineMat);
    line.position.set(s * 15.8, 1.16, -17);
    add(line);
  }

  // 后墙挡弹结构 + 标识牌
  const backstop = new THREE.Mesh(new THREE.BoxGeometry(22, 4.7, 0.55), lam({ map: textures.indoorBackstop, color: 0xffffff }));
  backstop.rotation.x = -0.08;
  backstop.position.set(0, 2.3, -33.9);
  add(backstop);
  const steel = lam({ color: 0x363c3f });
  const topCap = new THREE.Mesh(new THREE.BoxGeometry(22.5, 0.2, 0.6), steel);
  topCap.position.set(0, 4.72, -33.62);
  add(topCap);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 2.52), new THREE.MeshBasicMaterial({ map: textures.indoorSign, toneMapped: false }));
  sign.position.set(0, 7.2, -37.94);
  add(sign);
  // 靶道上方两条滑轨
  const railMat = lam({ color: 0x3d4346 });
  for (const x of [-5.4, 5.4]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.12, 34), railMat);
    rail.position.set(x, 10.2, -19.5);
    add(rail);
  }

  // 顶棚梁与灯带（实例化，极大减少绘制调用）
  const beamItems = [];
  for (const z of [-4, -8, -12, -16, -20, -24, -28, -32]) beamItems.push({ x: 0, y: 10.78, z, sx: 32, sy: 0.3, sz: 0.26 });
  for (const x of [-8, 0, 8]) beamItems.push({ x, y: 10.88, z: -17, sx: 0.24, sy: 0.28, sz: 42 });
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), lam({ color: 0x4a5255 }), beamItems);

  const lightItems = [];
  const housingItems = [];
  for (const x of [-9.5, -3.2, 3.2, 9.5]) {
    for (const z of [-6, -15, -24, -33]) {
      lightItems.push({ x, y: 10.42, z, sx: 0.24, sy: 0.06, sz: 3.4 });
      housingItems.push({ x, y: 10.52, z, sx: 0.42, sy: 0.12, sz: 3.65 });
    }
  }
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xeef3f2, toneMapped: false }), lightItems);
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), lam({ color: 0x2e3336 }), housingItems);

  // 左侧射击台 + 弹药箱（只占左下角，不挡中心视野）
  const benchTop = new THREE.Mesh(new THREE.BoxGeometry(1.46, 0.08, 0.68), lam({ color: 0x5d6669 }));
  benchTop.position.set(-4.3, 0.9, -1.65);
  add(benchTop);
  const benchBody = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.84, 0.54), lam({ color: 0x3d4447 }));
  benchBody.position.set(-4.3, 0.42, -1.65);
  add(benchBody);
  const benchStripe = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.012, 0.055), new THREE.MeshBasicMaterial({ color: 0xd6ae47, toneMapped: false }));
  benchStripe.position.set(-4.3, 0.946, -1.36);
  add(benchStripe);
  const ammoBox = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.23, 0.28), lam({ color: 0x4e5741 }));
  ammoBox.position.set(-4.76, 1.055, -1.66);
  add(ammoBox);
  const ammoLid = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.03, 0.3), lam({ color: 0x3d4534 }));
  ammoLid.position.set(-4.76, 1.18, -1.66);
  add(ammoLid);

  // 悬挂车道牌
  const laneSign = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 0.8), new THREE.MeshBasicMaterial({ map: textures.indoorLaneSign, toneMapped: false }));
  laneSign.position.set(-5.2, 6.2, -10.5);
  add(laneSign);
  for (const dx of [-1.25, 1.25]) {
    const rod = new THREE.Mesh(new THREE.BoxGeometry(0.035, 4.2, 0.035), steel);
    rod.position.set(-5.2 + dx, 8.3, -10.52);
    add(rod);
  }

  // 除尘浮粒（少量，一个 Points 绘制）
  const dustGeo = new THREE.BufferGeometry();
  const count = 90;
  const pos = new Float32Array(count * 3);
  const rd = rng(4242);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (rd() * 2 - 1) * 12;
    pos[i * 3 + 1] = 0.8 + rd() * 8.0;
    pos[i * 3 + 2] = -(2 + rd() * 32);
  }
  dustGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    size: 0.055, map: textures.glowTex, color: 0xf0f3f2, transparent: true, opacity: 0.3,
    depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true, toneMapped: false,
  }));
  dust.frustumCulled = false;
  add(dust);

  return {
    id: "indoor",
    group,
    sun: key,
    background: new THREE.Color(0x24292c),
    fog: { color: 0x3f4548, density: 0.0062 },
    dust,
    lobby: { y: 1.95, z: 2.7, pitch: 2.8, yawAmp: 3.4 },
  };
}

/* ═════════════════════════════════════════════════════════════
   城镇街区靶场（阴天，无太阳）
   ═════════════════════════════════════════════════════════════ */

export function buildTownRange(textures) {
  const group = new THREE.Group();
  const add = (m) => { group.add(m); return m; };
  const lam = (opts) => new THREE.MeshLambertMaterial(opts);
  const rnd = rng(8802);

  // 阴天天空：只有渐变与柔和云带
  const sky = new THREE.Mesh(new THREE.SphereGeometry(150, 32, 18), makeTownSky());
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  add(sky);

  // 光照：阴天漫射为主，一盏很软的主光用于靶标投影
  const hemi = new THREE.HemisphereLight(0xe3ebee, 0x46443e, 1.26);
  add(hemi);
  const key = new THREE.DirectionalLight(0xe7edf0, 1.45);
  key.position.set(-6, 15, 7);
  key.target.position.set(0, 1.3, -11);
  configureShadow(key, { left: -13, right: 13, top: 13, bottom: -8, near: 1, far: 48 });
  add(key);
  add(key.target);

  // 地面
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(56, 74), lam({ map: textures.townGround }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, 0, -27);
  ground.receiveShadow = true;
  add(ground);

  // 两侧人行道 / 广场与路缘
  const sideTex = cloneTex(textures.indoorWall, 1.6, 6.2);
  const sidewalkMat = lam({ map: sideTex, color: 0xc9ccc7 });
  for (const s of [-1, 1]) {
    const sw = new THREE.Mesh(new THREE.BoxGeometry(10.2, 0.16, 74), sidewalkMat);
    sw.position.set(s * 10.4, 0.08, -27);
    add(sw);
    const curb = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.24, 74), lam({ color: 0xb7b9b2 }));
    curb.position.set(s * 5.22, 0.12, -27);
    add(curb);
  }

  // 沿街建筑（左右各 4 栋）
  const rows = [
    { side: 1, z: -7.0, w: 9.4, h: 9.2, style: 0, sign: "DINER" },
    { side: 1, z: -16.6, w: 8.6, h: 11.0, style: 1, sign: "MARKET" },
    { side: 1, z: -25.7, w: 8.4, h: 7.8, style: 2, sign: "HARDWARE" },
    { side: 1, z: -34.5, w: 8.2, h: 9.6, style: 3, sign: "HOTEL" },
    { side: -1, z: -6.6, w: 9.2, h: 8.0, style: 4, sign: "CAFE" },
    { side: -1, z: -16.1, w: 8.8, h: 10.4, style: 2, sign: "GARAGE" },
    { side: -1, z: -25.2, w: 8.6, h: 7.6, style: 0, sign: "BOOKS" },
    { side: -1, z: -34.0, w: 8.2, h: 10.0, style: 1, sign: "INN" },
  ];
  const frontX = 15.6;
  const depth = 8.0;
  const bodyShades = [0x4d4039, 0x6e675d, 0x3b4a4a, 0x615746, 0x3f4649];
  const parapetItems = [];
  const awningItems = [];
  const bodyItems = [];
  for (let i = 0; i < rows.length; i++) {
    const b = rows[i];
    const side = b.side;
    // 建筑体块（侧墙/屋面）统一进一个实例化网格
    bodyItems.push({ x: side * (frontX + depth / 2), y: 0.16 + b.h / 2, z: b.z, sx: depth, sy: b.h, sz: b.w, color: bodyShades[b.style] });
    // 面向街道的立面
    const face = new THREE.Mesh(new THREE.PlaneGeometry(b.w, b.h), lam({ map: textures.townFacades[b.style], emissive: 0x24231f, emissiveIntensity: 0.35 }));
    face.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    face.position.set(side * (frontX - 0.04), 0.16 + b.h / 2, b.z);
    add(face);
    // 屋顶女儿墙
    parapetItems.push({ x: side * (frontX + depth / 2), y: 0.16 + b.h + 0.16, z: b.z, sx: depth + 0.35, sy: 0.32, sz: b.w + 0.35, color: i % 2 ? 0x5d5750 : 0x4b5354 });
    // 店招
    const signMat = new THREE.MeshBasicMaterial({ map: textures.townSigns[b.sign], toneMapped: false });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(3.6, b.w * 0.62), 0.82), signMat);
    sign.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    sign.position.set(side * (frontX - 0.12), 0.16 + 3.52, b.z);
    add(sign);
    // 一部分店铺加雨棚
    if (i % 2 === 0) {
      awningItems.push({ x: side * (frontX - 0.52), y: 0.16 + 3.05, z: b.z, sx: 0.95, sy: 0.1, sz: b.w * 0.58, rz: side * 0.16, color: [0x8a473d, 0x3f665d, 0x9a783e, 0x3f5b6d][(i / 2) % 4] });
    }
  }
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), lam({ color: 0xffffff }), bodyItems, { colors: true });
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), lam({ color: 0xffffff }), parapetItems, { colors: true });
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), lam({ color: 0xffffff }), awningItems, { colors: true });

  // 街道尽头：镇公所 + 钟楼 + 水塔
  const hallW = 21;
  const hallH = 8.4;
  const hall = new THREE.Mesh(new THREE.BoxGeometry(hallW, hallH, 7), lam({ color: 0x665f53 }));
  hall.position.set(0, 0.16 + hallH / 2, -47.2);
  add(hall);
  const hallFace = new THREE.Mesh(new THREE.PlaneGeometry(hallW, hallH), lam({ map: textures.townFacades[3], emissive: 0x25241f, emissiveIntensity: 0.35 }));
  hallFace.position.set(0, 0.16 + hallH / 2, -43.66);
  add(hallFace);
  const hallSign = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 0.8), new THREE.MeshBasicMaterial({ map: textures.townSigns["TOWN HALL"], toneMapped: false }));
  hallSign.position.set(0, 6.7, -43.6);
  add(hallSign);
  const hallRoof = new THREE.Mesh(new THREE.BoxGeometry(hallW + 0.6, 0.36, 7.4), lam({ color: 0x3d4749 }));
  hallRoof.position.set(0, 0.16 + hallH + 0.18, -47.2);
  add(hallRoof);
  // 钟楼
  const towerMat = lam({ color: 0x8e8676 });
  const tower = new THREE.Mesh(new THREE.BoxGeometry(4.4, 8.2, 4.4), towerMat);
  tower.position.set(0, 0.16 + hallH + 4.1, -45.3);
  add(tower);
  const towerTrim = new THREE.Mesh(new THREE.BoxGeometry(4.9, 0.34, 4.9), lam({ color: 0x4a5252 }));
  towerTrim.position.set(0, 0.16 + hallH + 8.3, -45.3);
  add(towerTrim);
  const towerRoof = new THREE.Mesh(new THREE.ConeGeometry(3.35, 3.3, 4), lam({ color: 0x384448 }));
  towerRoof.rotation.y = Math.PI / 4;
  towerRoof.position.set(0, 0.16 + hallH + 8.3 + 1.95, -45.3);
  add(towerRoof);
  const clock = new THREE.Mesh(new THREE.PlaneGeometry(2.85, 2.85), new THREE.MeshBasicMaterial({ map: textures.townClock, transparent: true, toneMapped: false }));
  clock.position.set(0, 0.16 + hallH + 5.2, -43.08);
  add(clock);
  // 台阶
  for (let i = 0; i < 3; i++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(15 - i * 1.2, 0.16, 0.7), lam({ color: 0x9b9b93 }));
    step.position.set(0, 0.08 + (2 - i) * 0.16, -42.7 + i * 0.55);
    add(step);
  }

  // 水塔（小镇天际线）
  const towerG = new THREE.Group();
  towerG.position.set(9.6, 0, -47.5);
  const legMat = lam({ color: 0x353c3e });
  for (const [lx, lz] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 6.6, 6), legMat);
    leg.position.set(lx, 3.3, lz);
    towerG.add(leg);
  }
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(2.25, 2.25, 3.0, 16), lam({ color: 0x989180 }));
  tank.position.y = 8.0;
  towerG.add(tank);
  const tankBand = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.3, 0.22, 16), lam({ color: 0x54524c }));
  tankBand.position.y = 8.1;
  towerG.add(tankBand);
  const tankRoof = new THREE.Mesh(new THREE.ConeGeometry(2.65, 1.45, 16), lam({ color: 0x51483f }));
  tankRoof.position.y = 10.22;
  towerG.add(tankRoof);
  add(towerG);

  // 远处的低山剪影
  const hillMat = lam({ color: 0x5e6a67 });
  const hillGeo = new THREE.SphereGeometry(1, 10, 5);
  for (const [hx, hz, sx, sy] of [[-28, -72, 30, 9], [10, -78, 34, 11], [38, -70, 26, 8]]) {
    const hill = new THREE.Mesh(hillGeo, hillMat);
    hill.scale.set(sx, sy, 10);
    hill.position.set(hx, -1.5, hz);
    add(hill);
  }

  // 路灯（实例化灯杆、灯头 + 一个 Points 光晕）
  const lampZ = [-4.5, -13.5, -23.5, -33.5];
  const poleItems = [];
  const armItems = [];
  const headItems = [];
  const glowPos = [];
  for (const s of [-1, 1]) {
    for (const z of lampZ) {
      const px = s * 5.95;
      poleItems.push({ x: px, y: 0.16 + 2.7, z, sx: 0.1, sy: 5.4, sz: 0.1 });
      armItems.push({ x: px - s * 0.48, y: 5.56, z, sx: 0.98, sy: 0.08, sz: 0.08 });
      headItems.push({ x: px - s * 1.02, y: 5.46, z, sx: 0.46, sy: 0.14, sz: 0.28 });
      glowPos.push(px - s * 1.02, 5.42, z);
    }
  }
  addInstanced(group, new THREE.CylinderGeometry(0.5, 0.5, 1, 6), lam({ color: 0x353d40 }), poleItems);
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), lam({ color: 0x353d40 }), armItems);
  const headMesh = addInstanced(group, new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffdf9f, toneMapped: false }), headItems);
  const glowGeo = new THREE.BufferGeometry();
  glowGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(glowPos), 3));
  const lampGlow = new THREE.Points(glowGeo, new THREE.PointsMaterial({
    map: textures.glowTex, color: 0xffd596, size: 1.6, transparent: true, opacity: 0.5,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, toneMapped: false,
  }));
  lampGlow.frustumCulled = false;
  add(lampGlow);

  // 电线杆与电线
  const poleMat = lam({ color: 0x4a4039 });
  const powerPoleItems = [];
  const crossarmItems = [];
  const pz = [-1.8, -27.5];
  for (const s of [-1, 1]) {
    for (const z of pz) {
      powerPoleItems.push({ x: s * 10.4, y: 0.16 + 3.9, z, sx: 0.12, sy: 7.8, sz: 0.12 });
      crossarmItems.push({ x: s * 10.4, y: 7.35, z, sx: 1.9, sy: 0.11, sz: 0.12 });
    }
  }
  addInstanced(group, new THREE.CylinderGeometry(0.5, 0.65, 1, 6), poleMat, powerPoleItems);
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), poleMat, crossarmItems);
  {
    const pts = [];
    const segs = 10;
    const pushWire = (x1, y1, z1, x2, y2, z2, sag) => {
      let lx = x1, ly = y1, lz = z1;
      for (let i = 1; i <= segs; i++) {
        const t = i / segs;
        const nx = x1 + (x2 - x1) * t;
        const nz = z1 + (z2 - z1) * t;
        const ny = y1 + (y2 - y1) * t - Math.sin(Math.PI * t) * sag;
        pts.push(lx, ly, lz, nx, ny, nz);
        lx = nx; ly = ny; lz = nz;
      }
    };
    for (const s of [-1, 1]) {
      for (const dx of [-0.7, 0, 0.7]) pushWire(s * 10.4 + dx, 7.38, pz[0], s * 10.4 + dx, 7.38, pz[1], 0.65);
    }
    for (const dx of [-0.7, 0, 0.7]) pushWire(-10.4 + dx, 7.38, pz[0], 10.4 + dx, 7.38, pz[0], 0.55);
    const wg = new THREE.BufferGeometry();
    wg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pts), 3));
    const wires = new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x2c3335, transparent: true, opacity: 0.58 }));
    wires.frustumCulled = false;
    add(wires);
  }

  // 低多边形行道树（树干 + 树冠，各一个实例化绘制）
  const treeSpots = [[-12.2, -12.6, 1], [12.4, -23.4, 0.9], [-11.9, -40.2, 1.05], [12.4, -40.0, 1]];
  const trunkItems = treeSpots.map(([x, z, s]) => ({ x, y: 0.16 + 1.1 * s, z, sx: s, sy: s, sz: s }));
  const crownItems = treeSpots.map(([x, z, s], i) => ({ x, y: 0.16 + (3.1 + (i % 2) * 0.25) * s, z, sx: 1.75 * s, sy: 1.9 * s, sz: 1.75 * s, color: i % 2 ? 0x566652 : 0x4b5c4a }));
  addInstanced(group, new THREE.CylinderGeometry(0.14, 0.2, 2.2, 6), lam({ color: 0x4b4136 }), trunkItems);
  addInstanced(group, new THREE.IcosahedronGeometry(1, 0), lam({ color: 0xffffff, flatShading: true }), crownItems, { colors: true });

  // 两辆停在路边的低多边形汽车（在靶区之后，仅作纵深）
  const carDefs = [
    { x: 3.7, z: -27.6, color: 0x87493f, cabin: 0x2a363a },
    { x: -3.7, z: -32.4, color: 0x4d6674, cabin: 0x263237 },
  ];
  const wheelItems = [];
  for (const c of carDefs) {
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.56, 4.1), lam({ color: c.color }));
    body.position.set(c.x, 0.62, c.z);
    add(body);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.52, 2.1), lam({ color: c.cabin }));
    cabin.position.set(c.x, 1.12, c.z - 0.12);
    add(cabin);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.09, 1.9), lam({ color: c.color }));
    roof.position.set(c.x, 1.41, c.z - 0.12);
    add(roof);
    for (const dz of [-1.3, 1.3]) {
      for (const dx of [-0.94, 0.94]) wheelItems.push({ x: c.x + dx, y: 0.34, z: c.z + dz, sx: 0.66, sy: 0.24, sz: 0.66, rx: Math.PI / 2, rz: Math.PI / 2 });
    }
  }
  addInstanced(group, new THREE.CylinderGeometry(0.5, 0.5, 1, 10), lam({ color: 0x1e2223 }), wheelItems);

  // 城镇靶场道具：路锥、木路障、木箱、击发线
  const coneItems = [];
  for (const [cx, cz] of [[-4.2, -2.9], [4.2, -2.9], [-4.35, -6.2], [4.35, -6.2]]) {
    coneItems.push({ x: cx, y: 0.2, z: cz, sx: 0.36, sy: 0.52, sz: 0.36 });
  }
  addInstanced(group, new THREE.ConeGeometry(0.5, 1, 10), lam({ color: 0xcf5a2e }), coneItems);

  const woodenMat = lam({ color: 0x8b775c });
  const barricadeParts = [
    { x: -1.95, y: 0.58, z: -2.4, sx: 1.0, sy: 0.14, sz: 0.07, rz: 0.22 },
    { x: -1.95, y: 0.58, z: -2.43, sx: 1.0, sy: 0.14, sz: 0.07, rz: -0.22 },
    { x: -2.38, y: 0.34, z: -2.4, sx: 0.09, sy: 0.68, sz: 0.09, rz: 0.16 },
    { x: -1.52, y: 0.34, z: -2.4, sx: 0.09, sy: 0.68, sz: 0.09, rz: -0.16 },
  ];
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), woodenMat, barricadeParts);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.1, 0.02), lam({ color: 0xd0a847 }));
  stripe.position.set(-1.95, 0.58, -2.355);
  stripe.rotation.z = 0.22;
  add(stripe);

  const crateSpots = [[-6.1, 0.48, -3.9, 0.86, 1], [-5.35, 0.38, -4.6, 0.72, 0.9], [6.0, 0.42, -5.0, 0.8, 0.95]];
  addInstanced(group, new THREE.BoxGeometry(1, 1, 1), lam({ color: 0xffffff }), crateSpots.map(([x, y, z, s, h], i) => ({ x, y, z, sx: s, sy: s * 0.95, sz: s, ry: i * 0.35 - 0.3, color: i === 1 ? 0x516150 : 0x8f7b62 })), { colors: true });

  const rangeLine = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.025, 0.11), new THREE.MeshBasicMaterial({ color: 0xd6ae47, toneMapped: false }));
  rangeLine.position.set(0, 0.03, -0.15);
  add(rangeLine);

  // 路灯微光（一个 Points 绘制，避免 8 个独立精灵）
  lampGlow.visible = true;
  headMesh.frustumCulled = false;

  return {
    id: "town",
    group,
    sun: key,
    background: new THREE.Color(0x8f9898),
    fog: { color: 0x9da6a2, density: 0.0072 },
    dust: null,
    lobby: { y: 1.95, z: 2.25, pitch: 3.0, yawAmp: 3.8 },
    shadowBounds: { size: 1024, left: -13, right: 13, top: 13, bottom: -8, near: 1, far: 48 },
  };
}