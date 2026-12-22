/**
 * SIGHTLINE · 视准 — 视轴雷达（HUD 上的 2D Canvas 小仪表）
 * 横轴 = 水平角度（左 − / 右 +），纵轴 = 俯仰角度（下 − / 上 +）
 * 空心环 = 当前视角；橙色实心点 = 当前靶（外圈弧为剩余存续时间）；淡色点 = 已完成靶。
 */
const COLORS = {
  bone: "#f2ecdf",
  dim: "rgba(242,236,223,0.18)",
  dimStrong: "rgba(242,236,223,0.32)",
  signal: "#ff6a3d",
  amber: "#ffc45c",
  pulse: "#76e4e4",
  expire: "#ff4d3d",
};

export class Radar {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.w = 224;
    this.h = 128;
    this.dpr = 1;
    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = rect.width > 20 ? rect.width : 224;
    const cssH = rect.height > 20 ? rect.height : 128;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = cssW;
    this.h = cssH;
    this.dpr = dpr;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  draw({ config, cameraYaw = 0, cameraPitch = 0, target = null, history = [], pulse = 0 }) {
    const ctx = this.ctx;
    if (!ctx) return;
    const { w, h } = this;
    const H = Math.max(1, config?.spreadH || 40);
    const V = Math.max(1, config?.spreadV || 20);
    const x0 = 18;
    const x1 = w - 18;
    const y0 = 14;
    const y1 = h - 14;
    const pw = x1 - x0;
    const ph = y1 - y0;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const X = (yaw) => cx + Math.max(-1.08, Math.min(1.08, yaw / H)) * (pw / 2);
    const Y = (pitch) => cy - Math.max(-1.08, Math.min(1.08, pitch / V)) * (ph / 2);

    ctx.clearRect(0, 0, w, h);

    // 底板
    ctx.save();
    this._roundRect(ctx, 0.5, 0.5, w - 1, h - 1, 4);
    ctx.fillStyle = "rgba(6,19,24,0.42)";
    ctx.fill();
    ctx.strokeStyle = COLORS.dim;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    // 网格
    ctx.save();
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      if (i === 2) continue;
      const gx = x0 + (pw * i) / 4;
      const gy = y0 + (ph * i) / 4;
      ctx.strokeStyle = "rgba(242,236,223,0.075)";
      ctx.beginPath();
      ctx.moveTo(gx + 0.5, y0);
      ctx.lineTo(gx + 0.5, y1);
      ctx.moveTo(x0, gy + 0.5);
      ctx.lineTo(x1, gy + 0.5);
      ctx.stroke();
    }
    // 中轴
    ctx.strokeStyle = COLORS.dim;
    ctx.beginPath();
    ctx.moveTo(cx + 0.5, y0);
    ctx.lineTo(cx + 0.5, y1);
    ctx.moveTo(x0, cy + 0.5);
    ctx.lineTo(x1, cy + 0.5);
    ctx.stroke();
    // 外框
    ctx.strokeStyle = COLORS.dim;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, pw - 1, ph - 1);
    ctx.restore();

    // 方位标注
    ctx.save();
    ctx.fillStyle = "rgba(242,236,223,0.48)";
    ctx.font = '600 9px "DIN Condensed", "PingFang SC", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("上", cx, 7);
    ctx.fillText("下", cx, h - 6);
    ctx.fillText("左", 8, cy);
    ctx.fillText("右", w - 8, cy);
    ctx.restore();

    // 历史靶：最近 8 个
    const hist = history.slice(-8);
    for (const t of hist) {
      if (!t || !Number.isFinite(Number(t.yaw))) continue;
      const px = X(Number(t.yaw));
      const py = Y(Number(t.pitch));
      ctx.save();
      if (t.status === "expired") {
        ctx.strokeStyle = "rgba(255,77,61,0.8)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px - 2.6, py - 2.6); ctx.lineTo(px + 2.6, py + 2.6);
        ctx.moveTo(px + 2.6, py - 2.6); ctx.lineTo(px - 2.6, py + 2.6);
        ctx.stroke();
      } else {
        const first = Number(t.shots) === 1;
        ctx.fillStyle = first ? "rgba(118,228,228,0.7)" : "rgba(255,196,92,0.75)";
        ctx.beginPath();
        ctx.arc(px, py, first ? 2.2 : 2.5, 0, Math.PI * 2);
        ctx.fill();
        if (!first) {
          ctx.strokeStyle = "rgba(255,196,92,0.35)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(px, py, 4, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    const vx = X(cameraYaw);
    const vy = Y(cameraPitch);

    // 当前靶
    if (target) {
      const tx = X(target.yaw);
      const ty = Y(target.pitch);
      const isWarning = Number.isFinite(target.remaining) && target.remaining >= 0 && target.remaining < 0.6;
      const color = isWarning ? COLORS.amber : COLORS.signal;

      // 视角 → 靶标连线
      ctx.save();
      ctx.strokeStyle = "rgba(255,106,61,0.52)";
      ctx.lineWidth = 1;
      ctx.setLineDash([2.5, 3.5]);
      ctx.beginPath();
      ctx.moveTo(vx, vy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.restore();

      // 脉动光晕
      const pr = 8 + 6 * (0.5 + 0.5 * Math.sin(pulse * 5.2));
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.15 + 0.08 * Math.sin(pulse * 5.2);
      ctx.beginPath();
      ctx.arc(tx, ty, pr, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 剩余存续弧
      if (Number.isFinite(target.remaining) && Number.isFinite(target.lifetime) && target.lifetime > 0) {
        const ratio = Math.max(0, Math.min(1, target.remaining / target.lifetime));
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(tx, ty, 9.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
        ctx.stroke();
        ctx.restore();
      }

      // 当前靶点
      ctx.save();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(tx, ty, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff3d4";
      ctx.beginPath();
      ctx.arc(tx, ty, 1.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 视角标记（空心准星环）
    ctx.save();
    ctx.strokeStyle = COLORS.bone;
    ctx.fillStyle = "rgba(6,19,24,0.7)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(vx, vy, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(vx - 9, vy); ctx.lineTo(vx - 6.5, vy);
    ctx.moveTo(vx + 6.5, vy); ctx.lineTo(vx + 9, vy);
    ctx.moveTo(vx, vy - 9); ctx.lineTo(vx, vy - 6.5);
    ctx.moveTo(vx, vy + 6.5); ctx.lineTo(vx, vy + 9);
    ctx.stroke();
    ctx.restore();
  }
}