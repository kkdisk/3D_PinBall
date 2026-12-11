/**
 * 由 tableConfig 推導出的幾何（純資料，無 Rapier / Three 依賴）。
 * 物理碰撞體與畫面網格都從這裡取尺寸，確保兩者一致。
 */
import { buildRamp, type RampGeometry } from './ramps';
import { deg, tableConfig, type TableConfig, type Vec2 } from './tableConfig';

export type WallKind = 'outer' | 'arc' | 'separator' | 'stopper' | 'gate' | 'guide' | 'lane' | 'cap' | 'skill';

export interface WallSegment {
  id: string;
  kind: WallKind;
  a: Vec2;
  b: Vec2;
  thickness: number;
  height: number;
}

export interface FlipperSpec {
  side: 'left' | 'right';
  pivot: Vec2;
  restAngle: number; // rad，XZ 平面，方向 (cos, sin)
  activeAngle: number;
  length: number;
  pivotRadius: number;
  tipRadius: number;
  height: number;
  baseY: number;
}

export interface TableGeometry {
  halfW: number;
  halfL: number;
  playfieldRightX: number; // 主球場右緣（分隔牆左面）
  separatorX: number; // 分隔牆中心
  centerX: number; // 主球場左右對稱軸（擋板鏡射用）
  laneCenterX: number;
  ballRest: { x: number; y: number; z: number };
  walls: WallSegment[];
  gate: WallSegment;
  flippers: [FlipperSpec, FlipperSpec];
  bumpers: { x: number; z: number; radius: number; height: number }[];
  targets: {
    x: number;
    z: number;
    yaw: number;
    width: number;
    depth: number;
    height: number;
    nx: number;
    nz: number;
    /** 背後斜擋的 XZ 多邊形頂點（凸），高度同目標 */
    guard: Vec2[];
  }[];
  /** 分流塊（三角柱）XZ 頂點，null = 不啟用 */
  splitter: { points: Vec2[]; height: number } | null;
  ramps: RampGeometry[];
  /** 技巧球道底端的判定線（球由上往下穿過） */
  skillGate: { a: Vec2; b: Vec2 };
}

/** 外框、圓角為上下層共用；其餘牆都屬下層 */
export function wallLayer(kind: WallKind): 'both' | 'lower' {
  return kind === 'outer' || kind === 'arc' ? 'both' : 'lower';
}

const mirrorX = (cx: number, p: Vec2): Vec2 => [2 * cx - p[0], p[1]];

export function buildTableGeometry(cfg: TableConfig = tableConfig): TableGeometry {
  const t = cfg.table;
  const halfW = t.width / 2;
  const halfL = t.length / 2;
  const wt = t.wallThickness;
  const wh = t.wallHeight;
  const lane = cfg.launchLane;

  const playfieldRightX = halfW - lane.innerWidth - lane.separatorThickness;
  const separatorX = playfieldRightX + lane.separatorThickness / 2;
  const laneCenterX = halfW - lane.innerWidth / 2;
  const centerX = (-halfW + playfieldRightX) / 2;

  const walls: WallSegment[] = [];
  const add = (id: string, kind: WallKind, a: Vec2, b: Vec2, thickness: number = wt, height: number = wh) =>
    walls.push({ id, kind, a, b, thickness, height });

  const Rr = t.topRightArcRadius;
  const Rl = t.topLeftArcRadius;
  const o = wt / 2;

  // 外框：牆中心線放在淨空外側 wt/2
  add('wall-left', 'outer', [-halfW - o, -halfL + Rl], [-halfW - o, halfL + wt], wt, t.outerWallHeight);
  add('wall-right', 'outer', [halfW + o, -halfL + Rr], [halfW + o, halfL + wt], wt, t.outerWallHeight);
  add('wall-bottom', 'outer', [-halfW - wt, halfL + o], [halfW + wt, halfL + o], wt, t.outerWallHeight);
  add('wall-top', 'outer', [-halfW + Rl, -halfL - o], [halfW - Rr, -halfL - o], wt, t.outerWallHeight);

  // 上方圓角（以多段短牆近似，段與段略重疊）
  const arc = (id: string, cx: number, cz: number, R: number, a0: number, a1: number) => {
    const n = t.arcSegments;
    const r = R + o;
    for (let i = 0; i < n; i++) {
      const s0 = a0 + ((a1 - a0) * i) / n;
      const s1 = a0 + ((a1 - a0) * (i + 1)) / n;
      // 往兩端各延伸一點點以封住接縫
      const ext = (s1 - s0) * 0.15;
      const p0: Vec2 = [cx + r * Math.cos(s0 - ext), cz + r * Math.sin(s0 - ext)];
      const p1: Vec2 = [cx + r * Math.cos(s1 + ext), cz + r * Math.sin(s1 + ext)];
      add(`${id}-${i}`, 'arc', p0, p1, wt, t.outerWallHeight);
    }
  };
  arc('arc-tr', halfW - Rr, -halfL + Rr, Rr, 0, -Math.PI / 2);
  arc('arc-tl', -halfW + Rl, -halfL + Rl, Rl, -Math.PI / 2, -Math.PI);

  // 發射道分隔牆與柱塞擋塊
  add('separator', 'separator', [separatorX, lane.separatorTopZ], [separatorX, halfL], lane.separatorThickness, lane.separatorHeight);
  add('stopper', 'stopper', [playfieldRightX + lane.separatorThickness, lane.stopperZ], [halfW, lane.stopperZ], lane.stopperThickness);

  // 導向護欄
  const g = cfg.guides;
  add('guide-left', 'guide', g.left.from, g.left.to, g.thickness, wh * 0.7);
  add('guide-right', 'guide', mirrorX(centerX, g.left.from), mirrorX(centerX, g.left.to), g.thickness, wh * 0.7);

  // 內回球道：上端由斜擋封住（只能從高架進入），內牆在導向護欄前留出口讓球滾向擋板；斜擋讓沿側牆滾下的球滑回主場
  const il = cfg.inlanes;
  const guideZAt = (from: Vec2, to: Vec2, x: number) => from[1] + ((x - from[0]) / (to[0] - from[0])) * (to[1] - from[1]);
  {
    const L = il.left;
    const gz = guideZAt(g.left.from, g.left.to, L.innerX);
    add('lane-left-wall', 'lane', [L.innerX, L.capInnerZ], [L.innerX, gz - il.exitGap], il.wallThickness, il.wallHeight);
    add('lane-left-cap', 'cap', [-halfW, L.capOuterZ], [L.innerX + il.wallThickness / 2, L.capInnerZ], il.wallThickness, il.wallHeight);
    const R = il.right;
    const rFrom = mirrorX(centerX, g.left.from);
    const rTo = mirrorX(centerX, g.left.to);
    const gzr = guideZAt(rFrom, rTo, R.innerX);
    add('lane-right-wall', 'lane', [R.innerX, R.capInnerZ], [R.innerX, gzr - il.exitGap], il.wallThickness, il.wallHeight);
    add(
      'lane-right-cap',
      'cap',
      [playfieldRightX, R.capOuterZ],
      [R.innerX - il.wallThickness / 2, R.capInnerZ],
      il.wallThickness,
      il.wallHeight,
    );
  }

  // 技巧球道：兩根短柱（短牆）之間
  const sk = cfg.skillShot.lane;
  for (const sgn of [-1, 1]) {
    const x = sk.centerX + sgn * (sk.gap / 2 + sk.postRadius);
    const tag = sgn < 0 ? 'l' : 'r';
    add(`skill-post-${tag}`, 'skill', [x, sk.topZ], [x, sk.bottomZ], sk.postRadius * 2, sk.postHeight);
    // 上方喇叭口：往外上方斜出，接住從頂部弧線落下、落點略偏的球
    if (sk.funnelSpread > 0) {
      add(
        `skill-funnel-${tag}`,
        'skill',
        [x + sgn * sk.funnelSpread, sk.topZ - sk.funnelRise],
        [x, sk.topZ],
        sk.postRadius * 2,
        sk.postHeight,
      );
    }
  }

  // 單向閘（獨立，可開關）
  const gate: WallSegment = {
    id: 'gate',
    kind: 'gate',
    a: [halfW, lane.gateRightZ],
    b: [separatorX, lane.separatorTopZ],
    thickness: lane.gateThickness,
    height: wh,
  };

  const f = cfg.flipper;
  const left: FlipperSpec = {
    side: 'left',
    pivot: f.leftPivot,
    restAngle: deg(f.restAngleDeg),
    activeAngle: deg(f.activeAngleDeg),
    length: f.length,
    pivotRadius: f.pivotRadius,
    tipRadius: f.tipRadius,
    height: f.height,
    baseY: f.baseY,
  };
  const right: FlipperSpec = {
    ...left,
    side: 'right',
    pivot: mirrorX(centerX, f.leftPivot),
    restAngle: Math.PI - left.restAngle,
    activeAngle: Math.PI - left.activeAngle,
  };

  const ballRest = {
    x: laneCenterX,
    y: cfg.ball.radius,
    z: lane.stopperZ - lane.stopperThickness / 2 - cfg.ball.radius - 0.02,
  };

  return {
    halfW,
    halfL,
    playfieldRightX,
    separatorX,
    centerX,
    laneCenterX,
    ballRest,
    walls,
    gate,
    flippers: [left, right],
    bumpers: cfg.bumpers.positions.map((p) => ({ x: p[0], z: p[1], radius: cfg.bumpers.radius, height: cfg.bumpers.height })),
    targets: cfg.targets.items.map((it) => {
      const yaw = deg(it.yawDeg);
      return {
        x: it.position[0],
        z: it.position[1],
        yaw,
        width: cfg.targets.width,
        depth: cfg.targets.depth,
        height: cfg.targets.height,
        nx: Math.sin(yaw),
        nz: Math.cos(yaw),
        guard: targetGuard(it.guard, it.position, yaw, cfg),
      };
    }),
    splitter: cfg.splitter.enabled
      ? {
          points: [
            cfg.splitter.apex,
            [cfg.splitter.apex[0] - cfg.splitter.halfWidth, cfg.splitter.apex[1] + cfg.splitter.depth],
            [cfg.splitter.apex[0] + cfg.splitter.halfWidth, cfg.splitter.apex[1] + cfg.splitter.depth],
          ],
          height: cfg.splitter.height,
        }
      : null,
    ramps: cfg.ramps.items.map((it) => buildRamp(it, cfg.ramps)),
    skillGate: {
      a: [sk.centerX - sk.gap / 2 - 0.2, sk.bottomZ],
      b: [sk.centerX + sk.gap / 2 + 0.2, sk.bottomZ],
    },
  };
}

/** 牆段在 XZ 平面的方向角（繞 +Y 旋轉角，使局部 +X 對齊 a→b），Rapier 與 Three 共用 */
/** 目標背後斜擋（目標局部座標：+x 沿目標、+z 為正面法向；背面在 z = -depth/2） */
function targetGuard(kind: string, pos: Vec2, yaw: number, cfg: TableConfig): Vec2[] {
  const t = cfg.targets;
  const w = t.width / 2;
  const d = t.depth / 2;
  const h = t.guardDepth;
  const e = t.guardOuterExtend;
  let local: [number, number][];
  if (kind === 'split')
    local = [
      [-w, -d],
      [w, -d],
      [0, -d - h],
    ];
  else {
    const s = kind === 'toRight' ? -1 : 1; // 高的一端（靠護欄那側）
    local = [
      [s * (w + e), d],
      [s * (w + e), -d - h],
      [-s * w, -d],
      [s * w, d],
    ];
  }
  const c = Math.cos(yaw);
  const sn = Math.sin(yaw);
  // 局部 x → 世界 (cos, -sin)，局部 z → 世界 (sin, cos)（與 Three/Rapier 的 Y 軸旋轉一致）
  return local.map(([lx, lz]) => [pos[0] + lx * c + lz * sn, pos[1] - lx * sn + lz * c] as Vec2);
}

export function segmentYaw(a: Vec2, b: Vec2): number {
  return Math.atan2(-(b[1] - a[1]), b[0] - a[0]);
}

/** 擋板凸包頂點（局部座標，樞軸在原點，沿 +X 延伸），物理與畫面共用 */
export function flipperHullPoints(spec: FlipperSpec, perCircle = 14): Float32Array {
  const pts: number[] = [];
  for (const [cx, r] of [
    [0, spec.pivotRadius],
    [spec.length, spec.tipRadius],
  ] as const) {
    for (let i = 0; i < perCircle; i++) {
      const a = (i / perCircle) * Math.PI * 2;
      const x = cx + r * Math.cos(a);
      const z = r * Math.sin(a);
      pts.push(x, spec.baseY, z, x, spec.baseY + spec.height, z);
    }
  }
  return new Float32Array(pts);
}
