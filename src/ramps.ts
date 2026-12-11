/**
 * 高架幾何：由控制點產生連續的 3D 路面與護欄（純資料，無 Rapier / Three 依賴）。
 * 整條高架（路面＋兩側護欄）是一個封閉的 U 形截面沿路徑掃掠出來的三角網格；
 * 物理用 Rapier trimesh（修正內部邊，避免球在接縫處被絆到），畫面用同一組頂點。
 *
 * - 路面頂面低於 solidBelowY 的段落（入口坡、回落段）做成落地實心，避免下層球卡進斜面下方。
 * - 其餘段落是厚度 slabThickness 的薄板，底面高於下層球，下層球可從下方通過。
 * - 入口實心段結束處的背面加三角導流塊，讓從上方滾下來的下層球往兩側滑開。
 */
import type { RampPoint, TableConfig } from './tableConfig';

export interface RampSample {
  x: number;
  y: number;
  z: number;
  /** XZ 平面單位切線（沿路徑前進方向） */
  tx: number;
  tz: number;
  /** XZ 平面單位法線（前進方向的左手邊） */
  nx: number;
  nz: number;
  halfW: number;
  s: number;
}

export interface RampGate {
  index: number;
  a: [number, number];
  b: [number, number];
  y: number;
  tx: number;
  tz: number;
}

export interface RampMesh {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface RampGeometry {
  id: string;
  name: string;
  returnSide: string;
  samples: RampSample[];
  mesh: RampMesh;
  /** 入口實心段背面的三角導流塊（凸包頂點），可能沒有 */
  deflector: number[] | null;
  entry: RampGate;
  mid: RampGate;
  exit: RampGate;
  length: number;
}

type RampCfg = TableConfig['ramps'];

/** centripetal Catmull-Rom 取樣（含端點），回傳大約每 step 一點 */
function sampleSpline(points: readonly RampPoint[], step: number): [number, number, number][] {
  const P = points.map((p) => [p[0], p[2], p[1]] as [number, number, number]); // x, y, z
  const ext = [
    P[0].map((v, i) => 2 * v - P[1][i]) as [number, number, number],
    ...P,
    P[P.length - 1].map((v, i) => 2 * v - P[P.length - 2][i]) as [number, number, number],
  ];
  const out: [number, number, number][] = [];
  const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  for (let i = 1; i < ext.length - 2; i++) {
    const p0 = ext[i - 1];
    const p1 = ext[i];
    const p2 = ext[i + 1];
    const p3 = ext[i + 2];
    const t0 = 0;
    const t1 = t0 + Math.sqrt(dist(p0, p1)) || 1e-3;
    const t2 = t1 + Math.sqrt(dist(p1, p2)) || t1 + 1e-3;
    const t3 = t2 + Math.sqrt(dist(p2, p3)) || t2 + 1e-3;
    const n = Math.max(1, Math.ceil(dist(p1, p2) / step));
    for (let k = 0; k < n; k++) {
      const t = t1 + ((t2 - t1) * k) / n;
      const pt = [0, 0, 0] as [number, number, number];
      for (let d = 0; d < 3; d++) {
        const a1 = ((t1 - t) / (t1 - t0)) * p0[d] + ((t - t0) / (t1 - t0)) * p1[d];
        const a2 = ((t2 - t) / (t2 - t1)) * p1[d] + ((t - t1) / (t2 - t1)) * p2[d];
        const a3 = ((t3 - t) / (t3 - t2)) * p2[d] + ((t - t2) / (t3 - t2)) * p3[d];
        const b1 = ((t2 - t) / (t2 - t0)) * a1 + ((t - t0) / (t2 - t0)) * a2;
        const b2 = ((t3 - t) / (t3 - t1)) * a2 + ((t - t1) / (t3 - t1)) * a3;
        pt[d] = ((t2 - t) / (t2 - t1)) * b1 + ((t - t1) / (t2 - t1)) * b2;
      }
      out.push(pt);
    }
  }
  out.push(P[P.length - 1]);
  return out;
}

export function buildRamp(item: RampCfg['items'][number], rc: RampCfg): RampGeometry {
  const raw = sampleSpline(item.points, rc.sampleStep);
  const samples: RampSample[] = [];
  let s = 0;
  for (let i = 0; i < raw.length; i++) {
    const [x, y, z] = raw[i];
    const a = raw[Math.max(0, i - 1)];
    const b = raw[Math.min(raw.length - 1, i + 1)];
    let tx = b[0] - a[0];
    let tz = b[2] - a[2];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    if (i > 0) s += Math.hypot(x - raw[i - 1][0], y - raw[i - 1][1], z - raw[i - 1][2]);
    const flare = Math.max(0, 1 - s / rc.mouthFlareLength);
    const halfW = (rc.width + (rc.mouthWidth - rc.width) * flare) / 2;
    // 左手法線：前進方向 (tx,tz) 逆時針轉 90°（在 X 右、Z 下的平面上看）
    samples.push({ x, y, z, tx, tz, nx: tz, nz: -tx, halfW, s });
  }

  // U 形截面：0 左外底、1 左外頂、2 左內頂、3 左路面、4 右路面、5 右內頂、6 右外頂、7 右外底
  // 實心段底面埋在桌面下；路面兩端也略低於桌面，球從桌面滾上去不會撞到封口的邊
  const verts: number[] = [];
  const half = s / 2;
  const solidAt = samples.map((c, i) => {
    if (c.s <= item.solidHead) return true;
    if (c.s < half) return false;
    const nb = samples[Math.min(samples.length - 1, i + 1)];
    const pb = samples[Math.max(0, i - 1)];
    return Math.min(c.y, nb.y, pb.y) < rc.solidBelowY;
  });
  samples.forEach((c, i) => {
    const bot = solidAt[i] ? Math.min(-0.6, c.y - 0.4) : c.y - rc.slabThickness;
    // 護欄在頭尾 6 cm 漸縮到路面高度：入口封口整個埋在桌面下（球從後方掠過封口會被誤判碰撞），
    // 出口外也不留擋球的矮牆
    const taper = Math.min(1, Math.max(0, (s - c.s) / 6), Math.max(0, c.s / 6));
    const top = c.y + rc.railHeight * taper + 0.05;
    const o = c.halfW + rc.railThickness;
    const w = c.halfW;
    const P = (off: number, y: number) => verts.push(c.x + c.nx * off, y, c.z + c.nz * off);
    P(o, bot);
    P(o, top);
    P(w, top);
    P(w, c.y);
    P(-w, c.y);
    P(-w, top);
    P(-o, top);
    P(-o, bot);
  });
  const N = 8;
  const idx: number[] = [];
  for (let i = 0; i < samples.length - 1; i++) {
    for (let j = 0; j < N; j++) {
      const j2 = (j + 1) % N;
      const a0 = i * N + j;
      const a1 = i * N + j2;
      const b0 = (i + 1) * N + j;
      const b1 = (i + 1) * N + j2;
      idx.push(a0, b0, a1, a1, b0, b1);
    }
  }
  // 兩端封口（U 形拆成三個凸四邊形）
  const cap = (base: number, flip: boolean) => {
    const tris = [
      [0, 1, 2],
      [0, 2, 3],
      [0, 3, 4],
      [0, 4, 7],
      [7, 4, 5],
      [7, 5, 6],
    ];
    for (const [p, q, r] of tris) {
      if (flip) idx.push(base + p, base + q, base + r);
      else idx.push(base + p, base + r, base + q);
    }
  };
  const sideCount = idx.length;
  cap(0, true);
  const startCapEnd = idx.length;
  cap((samples.length - 1) * N, false);

  // 統一成向外的法線（ORIENTED 與內部邊修正都需要）
  const normalOf = (k: number): [number, number, number] => {
    const v = (q: number) => [verts[q * 3], verts[q * 3 + 1], verts[q * 3 + 2]];
    const [A, B, C] = [v(idx[k]), v(idx[k + 1]), v(idx[k + 2])];
    const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const w = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  };
  const flipRange = (from: number, to: number) => {
    for (let k = from; k < to; k += 3) [idx[k + 1], idx[k + 2]] = [idx[k + 2], idx[k + 1]];
  };
  // 側面：第 0 段 j=3（左路面→右路面）的三角形法線應朝上
  if (normalOf(3 * 6)[1] < 0) flipRange(0, sideCount);
  // 起點封口朝路徑反方向、終點封口朝路徑方向
  const first = samples[0];
  const last = samples[samples.length - 1];
  const nS = normalOf(sideCount + 6); // 起點封口的「路面板」三角形 (0,3,4)
  if (nS[0] * -first.tx + nS[2] * -first.tz < 0) flipRange(sideCount, startCapEnd);
  const nE = normalOf(startCapEnd + 6);
  if (nE[0] * last.tx + nE[2] * last.tz < 0) flipRange(startCapEnd, idx.length);
  const mesh: RampMesh = { vertices: new Float32Array(verts), indices: new Uint32Array(idx) };

  // 入口實心段 → 薄板段的交界：背面加三角導流塊（尖端朝路徑前進方向）
  let deflector: number[] | null = null;
  for (let i = 0; i < samples.length - 1 && samples[i].s < 0.5 * s; i++) {
    if (solidAt[i] && !solidAt[i + 1]) {
      const B = samples[i];
      const w = B.halfW + rc.railThickness;
      const h = rc.deflectorHeight;
      const apex = [B.x + B.tx * rc.deflectorLength, B.z + B.tz * rc.deflectorLength];
      const L = [B.x + B.nx * w, B.z + B.nz * w];
      const R = [B.x - B.nx * w, B.z - B.nz * w];
      deflector = [L[0], 0, L[1], R[0], 0, R[1], apex[0], 0, apex[1], L[0], h, L[1], R[0], h, R[1], apex[0], h, apex[1]];
      break;
    }
  }

  const gateAt = (index: number): RampGate => {
    const c = samples[index];
    const w = c.halfW + rc.railThickness + 0.3;
    return {
      index,
      a: [c.x + c.nx * w, c.z + c.nz * w],
      b: [c.x - c.nx * w, c.z - c.nz * w],
      y: c.y,
      tx: c.tx,
      tz: c.tz,
    };
  };
  const entryIdx = samples.findIndex((c) => c.y >= rc.entryY);
  let midIdx = 0;
  for (let i = 0; i < samples.length; i++) if (samples[i].z < samples[midIdx].z) midIdx = i;
  let exitIdx = samples.length - 1;
  for (let i = midIdx; i < samples.length; i++) {
    if (samples[i].y <= rc.exitY) {
      exitIdx = i;
      break;
    }
  }

  return {
    id: item.id,
    name: item.name,
    returnSide: item.returnSide,
    samples,
    mesh,
    deflector,
    entry: gateAt(entryIdx),
    mid: gateAt(midIdx),
    exit: gateAt(exitIdx),
    length: s,
  };
}

/** 某 XZ 點在高架路面範圍內時的路面高度（不在範圍內回傳 null）；給監測與測試用 */
export function rampSurfaceAt(r: RampGeometry, x: number, z: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const c of r.samples) {
    const dx = x - c.x;
    const dz = z - c.z;
    const along = dx * c.tx + dz * c.tz;
    const across = dx * c.nx + dz * c.nz;
    if (Math.abs(along) <= 0.8 && Math.abs(across) <= c.halfW) {
      const d = Math.abs(along);
      if (d < bestD) {
        bestD = d;
        best = c.y;
      }
    }
  }
  return best;
}
