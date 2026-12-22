/**
 * SIGHTLINE · 视准 — 人形轮廓靶（纯几何轮廓 + 命中判定 + 共享几何体）
 * 单位约定：局部坐标 1 = 配置里的目标角径单位 R（sizeDeg，度）。
 * 轮廓以胸口为原点：头 +1.18，脚底 -1.58，手臂外缘 ±0.87。
 * 命中判定用同一套多边形并外扩 10% 容错，保证“看得到轮廓 = 打得到轮廓”。
 */
const RAD = Math.PI / 180;
export const HUMANOID_TOLERANCE = 1.1;
/** 人形 silhouette 相对配置角径的整体放大：轮廓比圆更“瘦”，放大后更易辨认 */
export const HUMANOID_SCALE = 1.25;
export const TARGET_BASE_DISTANCE = 13.5;
export const EYE_HEIGHT = 1.72;
export const MIN_TARGET_FEET = 0.22;
export const FOOT_OFFSET = 1.58;

function buildOutline() {
  const pts = [];
  // 头部左半弧：从上方向左下（逆时针）
  for (let a = 100; a <= 260; a += 20) {
    pts.push([Math.cos(a * RAD) * 0.28, 0.9 + Math.sin(a * RAD) * 0.28]);
  }
  pts.push([-0.15, 0.615]);
  const leftBody = [
    [-0.56, 0.6], [-0.8, 0.42], [-0.87, 0.12], [-0.76, -0.14], [-0.66, -0.16],
    [-0.58, 0.0], [-0.53, 0.24], [-0.47, -0.1], [-0.42, -0.38], [-0.46, -0.52],
    [-0.4, -1.46], [-0.44, -1.58], [-0.14, -1.58], [-0.11, -1.44], [-0.08, -0.58],
    [-0.02, -0.48], [0, -0.46],
  ];
  for (const p of leftBody) pts.push(p);
  // 右侧为左侧镜像（逆时针向上）
  for (let i = leftBody.length - 2; i >= 0; i--) {
    const [x, y] = leftBody[i];
    pts.push([-x, y]);
  }
  // 头部右半弧：从右下绕回顶部
  for (let a = 280; a <= 440; a += 20) {
    pts.push([Math.cos(a * RAD) * 0.28, 0.9 + Math.sin(a * RAD) * 0.28]);
  }
  return Object.freeze(pts.map((p) => Object.freeze([+p[0].toFixed(4), +p[1].toFixed(4)])));
}

export const HUMANOID_OUTLINE = buildOutline();

function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const cross = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (cross) inside = !inside;
  }
  return inside;
}

/**
 * 命中判定。
 * @param {number} dxDeg 命中点相对靶心（胸口原点）的水平角差，度；右为正
 * @param {number} dyDeg 垂直角差，度；上为正
 * @param {number} sizeDeg 目标角径单位 R，度
 * @param {number} tolerance 轮廓外扩容错，默认 1.10
 * @returns {{hit:boolean, zone:'head'|'torso'|'limb'|null}}
 */
export function hitTestHumanoid(dxDeg, dyDeg, sizeDeg, tolerance = HUMANOID_TOLERANCE) {
  const R = Math.max(0.5, Number(sizeDeg) || 1.5);
  const inv = 1 / (R * HUMANOID_SCALE * tolerance);
  const px = dxDeg * inv;
  const py = dyDeg * inv;
  if (!pointInPoly(px, py, HUMANOID_OUTLINE)) return { hit: false, zone: null };
  const headDist2 = px * px + (py - 0.9) * (py - 0.9);
  if (headDist2 <= 0.34 * 0.34) return { hit: true, zone: "head" };
  if (Math.abs(px) <= 0.58 && py > -0.52 && py < 0.66) return { hit: true, zone: "torso" };
  return { hit: true, zone: "limb" };
}

/**
 * 生成一次、所有靶标共用的几何体。传入 THREE 命名空间，避免本模块在 Node 中依赖渲染器。
 */
export function createHumanoidGeometry(THREE) {
  const shape = new THREE.Shape(HUMANOID_OUTLINE.map(([x, y]) => new THREE.Vector2(x, y)));
  const body = new THREE.ExtrudeGeometry(shape, { depth: 0.06, bevelEnabled: false, steps: 1, curveSegments: 4 });
  body.translate(0, 0, -0.02);
  const outline = new THREE.ShapeGeometry(shape);
  outline.scale(1.075, 1.075, 1);
  outline.translate(0, 0, -0.055);
  const ringOuter = new THREE.RingGeometry(0.225, 0.29, 32);
  ringOuter.translate(0, 0.08, 0.045);
  const ringInner = new THREE.RingGeometry(0.1, 0.155, 24);
  ringInner.translate(0, 0.08, 0.047);
  const core = new THREE.CircleGeometry(0.075, 18);
  core.translate(0, 0.08, 0.049);
  return { body, outline, ringOuter, ringInner, core };
}

/**
 * 靶标视觉摆放：
 *  - 仰角 ≥ 0° 时固定摆在 13.5m；
 *  - 俯角 < 0° 时自动拉近，让脚底刚好高于地面 0.22m，避免低角度靶沉到地板下面。
 * 角径 R 保持不变，因此命中判定（纯角度）与视觉大小始终一致。
 */
export function targetPlacement(pitchDeg, sizeDeg) {
  const R = Math.max(0.5, Number(sizeDeg) || 1.5);
  const tanR = Math.tan(R * HUMANOID_SCALE * RAD);
  const p = Number(pitchDeg) || 0;
  if (p >= 0) {
    const distance = TARGET_BASE_DISTANCE;
    return { distance, radius: distance * tanR, centerY: EYE_HEIGHT + distance * Math.sin(p * RAD) };
  }
  const s = Math.sin(-p * RAD);
  const distance = Math.min(TARGET_BASE_DISTANCE, Math.max(3.0, (EYE_HEIGHT - MIN_TARGET_FEET) / (s + FOOT_OFFSET * tanR)));
  return { distance, radius: distance * tanR, centerY: EYE_HEIGHT - distance * s };
}

export function zoneLabel(zone) {
  if (zone === "head") return "头部";
  if (zone === "torso") return "躯干";
  if (zone === "limb") return "肢体";
  return "";
}