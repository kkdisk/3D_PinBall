/**
 * 靜態檯面 3D 幾何建立器：外框、圓角飾板、牆體、霓虹管、彈跳柱、目標、高架、擋板、柱塞與轉輪。
 */
import * as THREE from 'three';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import type { GameRules, GuidePriority } from '../game/rules';
import type { Simulation } from '../sim/simulation';
import type { TableConfig } from '../tableConfig';
import { flipperHullPoints, segmentYaw, type TableGeometry, type WallKind, type WallSegment } from '../tableGeometry';
import { C } from './palette';

export interface TableParts {
  bounds: THREE.Vector3[];
  sweetMin: number;
  sweetMax: number;
  flippers: THREE.Mesh[];
  flipperGlow: THREE.LineBasicMaterial[];
  gate: THREE.Object3D;
  bumperGroups: THREE.Group[];
  bumperRings: THREE.MeshBasicMaterial[];
  targetMats: THREE.MeshStandardMaterial[];
  targetMeshes: THREE.Mesh[];
  targetGuardMeshes: THREE.Mesh[];
  targetDropY: number[];
  slingshotStrips: { mesh: THREE.Mesh; baseX: number; baseZ: number; nx: number; nz: number }[];
  slingshotMats: THREE.MeshBasicMaterial[];
  kickbackMats: THREE.MeshBasicMaterial[];
  rolloverMats: THREE.MeshBasicMaterial[];
  rampMats: THREE.MeshStandardMaterial[];
  rampEdges: THREE.LineBasicMaterial[];
  rampTubeMats: THREE.MeshStandardMaterial[];
  leftArrowMats: THREE.MeshBasicMaterial[];
  rightArrowMats: THREE.MeshBasicMaterial[];
  targetArrowMats: THREE.MeshBasicMaterial[];
  spinnerArrowMats: THREE.MeshBasicMaterial[];
  bumperGuideMats: THREE.MeshBasicMaterial[];
  rolloverGuideMats: THREE.MeshBasicMaterial[];
  skillArrowMat: THREE.MeshBasicMaterial;
  drainGlow: THREE.MeshBasicMaterial;
  outerTrimMat: THREE.MeshBasicMaterial;
  plunger: THREE.Group;
  plungerTipMat: THREE.MeshStandardMaterial;
  plungerSpring: THREE.Mesh;
  plungerSpringZ0: number;
  skillZoneLedMat: THREE.MeshBasicMaterial;
  spinnerFlap: THREE.Object3D;
  spinnerMat: THREE.MeshStandardMaterial;
}

class HelixCurve extends THREE.Curve<THREE.Vector3> {
  constructor(
    private readonly radius: number,
    private readonly length: number,
    private readonly turns: number,
  ) {
    super();
  }
  getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const a = t * Math.PI * 2 * this.turns;
    return target.set(Math.cos(a) * this.radius, Math.sin(a) * this.radius, t * this.length);
  }
}

export function createStars(n: number): THREE.Points {
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < n; i++) {
    const th = rnd() * Math.PI * 2;
    const ph = Math.acos(rnd() * 1.6 - 0.6);
    const r = 600 + rnd() * 300;
    pos[i * 3] = r * Math.sin(ph) * Math.cos(th);
    pos[i * 3 + 1] = -r * Math.cos(ph) * 0.6 - 80;
    pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
    const tint = rnd();
    const c = new THREE.Color().setHSL(0.55 + tint * 0.35, 0.6, 0.6 + rnd() * 0.4);
    col.set([c.r, c.g, c.b], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return new THREE.Points(geo, new THREE.PointsMaterial({ size: 2.2, sizeAttenuation: false, vertexColors: true }));
}

function makeChevronGeometry(w: number, h: number): THREE.ShapeGeometry {
  const s = new THREE.Shape();
  const hw = w / 2;
  const hh = h / 2;
  const t = h * 0.42;
  s.moveTo(0, hh);
  s.lineTo(hw, -hh);
  s.lineTo(hw - t, -hh);
  s.lineTo(0, hh - t);
  s.lineTo(-(hw - t), -hh);
  s.lineTo(-hw, -hh);
  s.closePath();
  return new THREE.ShapeGeometry(s);
}

function edges(geo: THREE.BufferGeometry, mat: THREE.LineBasicMaterial, threshold = 30): THREE.LineSegments {
  return new THREE.LineSegments(new THREE.EdgesGeometry(geo, threshold), mat);
}

function wallMesh(w: WallSegment, mat: THREE.Material): THREE.Mesh {
  const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
  const m = new THREE.Mesh(new THREE.BoxGeometry(len, w.height, w.thickness), mat);
  m.position.set((w.a[0] + w.b[0]) / 2, w.height / 2, (w.a[1] + w.b[1]) / 2);
  m.rotation.y = segmentYaw(w.a, w.b);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function prism(points: readonly (readonly [number, number])[], height: number, mat: THREE.Material): THREE.Mesh {
  const vs: THREE.Vector3[] = [];
  for (const p of points) vs.push(new THREE.Vector3(p[0], 0, p[1]), new THREE.Vector3(p[0], height, p[1]));
  const m = new THREE.Mesh(new ConvexGeometry(vs), mat);
  m.castShadow = true;
  return m;
}

function floorStrip(a: readonly [number, number], b: readonly [number, number], width: number, color: number): THREE.Mesh {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(len, width), new THREE.MeshBasicMaterial({ color }));
  m.rotation.x = -Math.PI / 2;
  m.rotation.z = segmentYaw(a, b);
  m.position.set((a[0] + b[0]) / 2, 0.03, (a[1] + b[1]) / 2);
  return m;
}

export function buildTableMeshes(table: THREE.Group, g: TableGeometry, cfg: TableConfig, floorMat: THREE.MeshStandardMaterial): TableParts {
  const wt = cfg.table.wallThickness;
  const bezelW = 1.2;
  const W = g.halfW * 2 + wt * 2;
  const L = g.halfL * 2 + wt * 2;
  const bounds: THREE.Vector3[] = [];
  for (const x of [-g.halfW - wt - bezelW, g.halfW + wt + bezelW]) {
    for (const z of [-g.halfL - wt - bezelW, g.halfL + wt + bezelW]) {
      for (const y of [-1.4, cfg.table.outerWallHeight + 0.4]) bounds.push(new THREE.Vector3(x, y, z));
    }
  }

  // 金屬機台外框（純視覺包邊）
  const bezelMat = new THREE.MeshStandardMaterial({ color: 0x18203c, roughness: 0.35, metalness: 0.75 });
  const bezelAccentMat = new THREE.MeshStandardMaterial({ color: 0x2a3560, roughness: 0.25, metalness: 0.85 });
  const bezelH = cfg.table.outerWallHeight + 0.6;
  const sideLen = L + bezelW * 2;
  const endLen = W + bezelW * 2;
  for (const sgn of [-1, 1]) {
    const sideRail = new THREE.Mesh(new THREE.BoxGeometry(bezelW, bezelH, sideLen), bezelMat);
    sideRail.position.set(sgn * (g.halfW + wt + bezelW / 2), bezelH / 2 - 0.8, 0);
    sideRail.receiveShadow = true;
    table.add(sideRail);

    const endRail = new THREE.Mesh(new THREE.BoxGeometry(endLen, bezelH, bezelW), bezelMat);
    endRail.position.set(0, bezelH / 2 - 0.8, sgn * (g.halfL + wt + bezelW / 2));
    endRail.receiveShadow = true;
    table.add(endRail);
  }
  const underTray = new THREE.Mesh(new THREE.BoxGeometry(endLen, 0.8, sideLen), bezelAccentMat);
  underTray.position.y = -1.25;
  table.add(underTray);

  // 上方左右圓角外側金屬斜角飾板（填滿圓角與矩形外框間的空隙）
  const o = wt / 2;
  const x0 = -g.halfW - wt;
  const x1 = g.halfW + wt;
  const z0 = -g.halfL - wt;
  const Rl = cfg.table.topLeftArcRadius + o;
  const lcx = -g.halfW + cfg.table.topLeftArcRadius;
  const lcz = -g.halfL + cfg.table.topLeftArcRadius;
  const tlShape = new THREE.Shape();
  tlShape.moveTo(x0, z0);
  tlShape.lineTo(lcx, z0);
  tlShape.lineTo(lcx, lcz - Rl);
  tlShape.absarc(lcx, lcz, Rl, -Math.PI / 2, -Math.PI, true);
  tlShape.lineTo(x0, lcz);
  tlShape.closePath();

  const Rr = cfg.table.topRightArcRadius + o;
  const rcx = g.halfW - cfg.table.topRightArcRadius;
  const rcz = -g.halfL + cfg.table.topRightArcRadius;
  const trShape = new THREE.Shape();
  trShape.moveTo(x1, z0);
  trShape.lineTo(x1, rcz);
  trShape.lineTo(rcx + Rr, rcz);
  trShape.absarc(rcx, rcz, Rr, 0, -Math.PI / 2, true);
  trShape.lineTo(rcx, z0);
  trShape.closePath();

  for (const sh of [tlShape, trShape]) {
    const deck = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: 0.5, bevelEnabled: false }), bezelMat);
    deck.rotation.x = Math.PI / 2;
    deck.position.y = cfg.table.outerWallHeight - 0.05;
    deck.receiveShadow = true;
    table.add(deck);
  }

  // 桌面本體
  const floor = new THREE.Mesh(new THREE.BoxGeometry(W, 1, L), floorMat);
  floor.position.y = -0.5;
  floor.receiveShadow = true;
  table.add(floor);

  // 地面動態指示箭頭：依高架幾何入口切線計算位置與角度
  const chevronGeo = makeChevronGeometry(2.3, 1.35);
  const leftArrowMats: THREE.MeshBasicMaterial[] = [];
  const rightArrowMats: THREE.MeshBasicMaterial[] = [];
  const addRampArrows = (rampIndex: number, color: number, out: THREE.MeshBasicMaterial[]) => {
    const ramp = g.ramps[rampIndex];
    const s0 = ramp?.samples[0];
    if (!s0) return;
    const rot = Math.atan2(-s0.tx, -s0.tz);
    for (const off of [-2.5, 0, 2.5]) {
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.32 });
      const mesh = new THREE.Mesh(chevronGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.rotation.z = rot;
      mesh.position.set(s0.x + s0.tx * off, 0.04, s0.z + s0.tz * off);
      table.add(mesh);
      out.push(mat);
    }
  };
  addRampArrows(0, C.rampLeft, leftArrowMats);
  addRampArrows(1, C.rampRight, rightArrowMats);

  const skillArrowMat = new THREE.MeshBasicMaterial({ color: C.skill, transparent: true, opacity: 0.35 });
  const skillArrow = new THREE.Mesh(chevronGeo, skillArrowMat);
  skillArrow.rotation.x = -Math.PI / 2;
  skillArrow.rotation.z = Math.PI;
  skillArrow.scale.setScalar(0.85);
  skillArrow.position.set(cfg.skillShot.lane.centerX, 0.04, cfg.skillShot.lane.topZ - 2.2);
  table.add(skillArrow);

  // 落球口：紅色發光帶
  const drainW = g.playfieldRightX + g.halfW;
  const drainL = g.halfL - cfg.drain.lineZ;
  const drainGlow = new THREE.MeshBasicMaterial({ color: C.drain, transparent: true, opacity: 0.1 });
  const drain = new THREE.Mesh(new THREE.PlaneGeometry(drainW, drainL), drainGlow);
  drain.rotation.x = -Math.PI / 2;
  drain.position.set((-g.halfW + g.playfieldRightX) / 2, 0.02, cfg.drain.lineZ + drainL / 2);
  table.add(drain);

  // 牆：暗色牆體＋立體實心發光霓虹管
  const bodyMat = new THREE.MeshStandardMaterial({ color: C.wallBody, roughness: 0.5, metalness: 0.4 });
  const glowOf = (k: WallKind) =>
    k === 'outer' || k === 'arc'
      ? C.outer
      : k === 'guide'
        ? C.guide
        : k === 'skill'
          ? C.skill
          : k === 'gate'
            ? C.gate
            : k === 'outlane'
              ? C.flipperGlow
              : k === 'rollover'
                ? C.rolloverLit
                : C.lane;
  const glowMats = new Map<number, THREE.LineBasicMaterial>();
  const glowMat = (c: number) => {
    let m = glowMats.get(c);
    if (!m) {
      m = new THREE.LineBasicMaterial({ color: c });
      glowMats.set(c, m);
    }
    return m;
  };
  const outerTrimMat = new THREE.MeshBasicMaterial({ color: C.outer });
  const tubeMatOf = (c: number) => (c === C.outer ? outerTrimMat : new THREE.MeshBasicMaterial({ color: c }));
  const wallBuckets = new Map<number, WallSegment[]>();
  for (const w of g.walls) {
    table.add(wallMesh(w, bodyMat));
    const c = glowOf(w.kind);
    const list = wallBuckets.get(c) ?? [];
    list.push(w);
    wallBuckets.set(c, list);
  }
  const unitTubeGeo = new THREE.CylinderGeometry(0.16, 0.16, 1, 8);
  unitTubeGeo.rotateZ(Math.PI / 2);
  const tubeDummy = new THREE.Object3D();
  for (const [c, list] of wallBuckets) {
    const im = new THREE.InstancedMesh(unitTubeGeo, tubeMatOf(c), list.length);
    list.forEach((w, idx) => {
      let ax = w.a[0];
      let az = w.a[1];
      let bx = w.b[0];
      let bz = w.b[1];
      if (w.id === 'wall-left' || w.id === 'wall-right') bz = g.halfL + o;
      if (w.id === 'wall-bottom') {
        ax = -g.halfW - o;
        bx = g.halfW + o;
      }
      const len = Math.hypot(bx - ax, bz - az);
      tubeDummy.position.set((ax + bx) / 2, w.height + 0.06, (az + bz) / 2);
      tubeDummy.rotation.set(0, segmentYaw([ax, az], [bx, bz]), 0);
      tubeDummy.scale.set(len + 0.06, 1, 1);
      tubeDummy.updateMatrix();
      im.setMatrixAt(idx, tubeDummy.matrix);
    });
    im.instanceMatrix.needsUpdate = true;
    table.add(im);
  }
  const gateMat = new THREE.MeshStandardMaterial({
    color: C.gate,
    emissive: C.gate,
    emissiveIntensity: 0.6,
    transparent: true,
    opacity: 0.7,
  });
  const gate = wallMesh(g.gate, gateMat);
  table.add(gate);

  // 彈跳柱：分層蘑菇頂蓋＋發光環＋中央能量核心
  const capMat = new THREE.MeshStandardMaterial({ color: 0x262f60, roughness: 0.25, metalness: 0.7 });
  const bumperGroups: THREE.Group[] = [];
  const bumperRings: THREE.MeshBasicMaterial[] = [];
  for (const b of g.bumpers) {
    const grp = new THREE.Group();
    grp.position.set(b.x, 0, b.z);
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(b.radius * 0.92, b.radius * 1.05, b.height, 32),
      new THREE.MeshStandardMaterial({ color: C.bumperBody, roughness: 0.3, metalness: 0.6 }),
    );
    body.position.set(0, b.height / 2, 0);
    body.castShadow = true;
    grp.add(body);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(b.radius * 1.18, b.radius * 0.88, 0.44, 32), capMat);
    cap.position.set(0, b.height + 0.2, 0);
    cap.castShadow = true;
    grp.add(cap);
    const ringMat = new THREE.MeshBasicMaterial({ color: C.bumperRing });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(b.radius * 1.06, 0.16, 10, 40), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(0, b.height + 0.1, 0);
    grp.add(ring);
    const core = new THREE.Mesh(new THREE.CylinderGeometry(b.radius * 0.52, b.radius * 0.52, 0.14, 24), ringMat);
    core.position.set(0, b.height + 0.44, 0);
    grp.add(core);
    const skirt = new THREE.Mesh(new THREE.TorusGeometry(b.radius * 1.02, 0.12, 8, 40), ringMat);
    skirt.rotation.x = Math.PI / 2;
    skirt.position.set(0, 0.3, 0);
    grp.add(skirt);
    table.add(grp);
    bumperGroups.push(grp);
    bumperRings.push(ringMat);
  }
  const bumperGuideMats: THREE.MeshBasicMaterial[] = [];
  for (const b of g.bumpers) {
    const gMat = new THREE.MeshBasicMaterial({ color: C.missionGuide, transparent: true, opacity: 0, side: THREE.DoubleSide });
    const gRing = new THREE.Mesh(new THREE.RingGeometry(b.radius + 0.5, b.radius + 0.95, 28), gMat);
    gRing.rotation.x = -Math.PI / 2;
    gRing.position.set(b.x, 0.04, b.z);
    table.add(gRing);
    bumperGuideMats.push(gMat);
  }

  // 目標：亮燈＝琥珀色強發光；命中閃白；Drop Targets 開啟時支援沉降動畫
  const guardMat = new THREE.MeshStandardMaterial({ color: C.wallBody, roughness: 0.5, metalness: 0.4 });
  const targetMats: THREE.MeshStandardMaterial[] = [];
  const targetMeshes: THREE.Mesh[] = [];
  const targetGuardMeshes: THREE.Mesh[] = [];
  const targetDropY: number[] = [];
  for (const t of g.targets) {
    const mat = new THREE.MeshStandardMaterial({
      color: C.targetOff,
      emissive: C.targetOffGlow,
      emissiveIntensity: 0.6,
      roughness: 0.4,
    });
    const m = new THREE.Mesh(new THREE.BoxGeometry(t.width, t.height, t.depth), mat);
    m.position.set(t.x, t.height / 2, t.z);
    m.rotation.y = t.yaw;
    m.castShadow = true;
    table.add(m);
    targetMats.push(mat);
    targetMeshes.push(m);
    targetDropY.push(0);
    const guard = prism(t.guard, t.height * 0.9, guardMat);
    guard.add(edges(guard.geometry, glowMat(C.lane)));
    table.add(guard);
    targetGuardMeshes.push(guard);
  }
  const targetArrowMats: THREE.MeshBasicMaterial[] = [];
  for (const t of g.targets) {
    const aMat = new THREE.MeshBasicMaterial({ color: C.targetLit, transparent: true, opacity: 0 });
    const arrow = new THREE.Mesh(chevronGeo, aMat);
    arrow.rotation.x = -Math.PI / 2;
    arrow.rotation.z = Math.atan2(t.nx, t.nz);
    arrow.scale.setScalar(0.72);
    arrow.position.set(t.x + t.nx * 2.35, 0.04, t.z + t.nz * 2.35);
    table.add(arrow);
    targetArrowMats.push(aMat);
  }

  // 左右三角 Slingshots（主體棱柱＋正面彈性發光膠條）
  const slingshotStrips: TableParts['slingshotStrips'] = [];
  const slingshotMats: THREE.MeshBasicMaterial[] = [];
  for (const s of g.slingshots) {
    const body = prism(s.points, s.height, bodyMat);
    body.add(edges(body.geometry, glowMat(C.slingshot)));
    table.add(body);

    const kLen = Math.hypot(s.kickB[0] - s.kickA[0], s.kickB[1] - s.kickA[1]);
    const sMat = new THREE.MeshBasicMaterial({ color: C.slingshot });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(kLen, s.height * 0.45, 0.24), sMat);
    const baseX = (s.kickA[0] + s.kickB[0]) / 2 + s.nx * 0.14;
    const baseZ = (s.kickA[1] + s.kickB[1]) / 2 + s.nz * 0.14;
    strip.position.set(baseX, s.height * 0.46, baseZ);
    strip.rotation.y = segmentYaw(s.kickA, s.kickB);
    table.add(strip);
    slingshotStrips.push({ mesh: strip, baseX, baseZ, nx: s.nx, nz: s.nz });
    slingshotMats.push(sMat);
  }

  // Outlane 入口彈性導角＋電磁護盾光閘
  for (const og of g.outlaneGuards) {
    const guardPrism = prism(og.points, og.height, bodyMat);
    guardPrism.add(edges(guardPrism.geometry, glowMat(C.flipperGlow)));
    table.add(guardPrism);
  }
  const kickbackMats: THREE.MeshBasicMaterial[] = [];
  for (const kb of g.kickbacks) {
    const w = Math.hypot(kb.b[0] - kb.a[0], kb.b[1] - kb.a[1]);
    const kbMat = new THREE.MeshBasicMaterial({ color: C.autoPlunger, transparent: true, opacity: 0.78 });
    const bar = new THREE.Mesh(new THREE.BoxGeometry(w * 0.85, 0.35, 0.35), kbMat);
    bar.position.set(kb.cx, 0.2, kb.z);
    table.add(bar);
    kickbackMats.push(kbMat);
  }

  // 頂部 ABC Rollover 通道感應燈盤與待充能導引箭頭
  const rolloverMats: THREE.MeshBasicMaterial[] = [];
  const rolloverGuideMats: THREE.MeshBasicMaterial[] = [];
  for (const ro of g.rollovers) {
    const rMat = new THREE.MeshBasicMaterial({ color: C.rolloverOff, transparent: true, opacity: 0.72 });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1.1, 24), rMat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(ro.cx, 0.04, ro.z);
    table.add(disc);
    rolloverMats.push(rMat);

    const rgMat = new THREE.MeshBasicMaterial({ color: C.autoPlunger, transparent: true, opacity: 0 });
    const rgArrow = new THREE.Mesh(chevronGeo, rgMat);
    rgArrow.rotation.x = -Math.PI / 2;
    rgArrow.scale.setScalar(0.65);
    rgArrow.position.set(ro.cx, 0.04, ro.z + 2.2);
    table.add(rgArrow);
    rolloverGuideMats.push(rgMat);
  }

  if (g.splitter) table.add(prism(g.splitter.points, g.splitter.height, guardMat));

  // 高架：與物理同一組三角網格；半透明玻璃＋護欄稜線發光＋頂緣霓虹管
  const rampMats: THREE.MeshStandardMaterial[] = [];
  const rampEdges: THREE.LineBasicMaterial[] = [];
  const rampTubeMats: THREE.MeshStandardMaterial[] = [];
  g.ramps.forEach((r, i) => {
    const color = i === 0 ? C.rampLeft : C.rampRight;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(r.mesh.vertices, 3));
    geo.setIndex(new THREE.BufferAttribute(r.mesh.indices, 1));
    const flat = geo.toNonIndexed();
    flat.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.12,
      roughness: 0.2,
      metalness: 0.1,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const m = new THREE.Mesh(flat, mat);
    m.renderOrder = 2;
    m.castShadow = true;
    table.add(m);
    const edgeMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 });
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 35), edgeMat);
    geo.dispose();
    e.renderOrder = 3;
    table.add(e);

    const tubeMat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.85,
      roughness: 0.2,
    });
    rampTubeMats.push(tubeMat);
    const totalLen = r.length || 1;
    for (const sideSgn of [-1, 1]) {
      const pts: THREE.Vector3[] = [];
      for (const c of r.samples) {
        const taper = Math.min(1, Math.max(0, (totalLen - c.s) / 6), Math.max(0, c.s / 6));
        const topY = c.y + cfg.ramps.railHeight * taper + 0.08;
        const off = sideSgn * (c.halfW + cfg.ramps.railThickness * 0.5);
        pts.push(new THREE.Vector3(c.x + c.nx * off, topY, c.z + c.nz * off));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      const railTube = new THREE.Mesh(
        new THREE.TubeGeometry(curve, Math.max(24, Math.floor(r.samples.length * 0.8)), 0.11, 5, false),
        tubeMat,
      );
      railTube.renderOrder = 3;
      table.add(railTube);
    }
    rampMats.push(mat);
    rampEdges.push(edgeMat);
    if (r.deflector) {
      const vs: THREE.Vector3[] = [];
      for (let k = 0; k < r.deflector.length; k += 3) vs.push(new THREE.Vector3(r.deflector[k], r.deflector[k + 1], r.deflector[k + 2]));
      const d = new THREE.Mesh(new ConvexGeometry(vs), guardMat);
      d.castShadow = true;
      table.add(d);
    }
  });

  // 技巧路線判定線、雙球／三球側道放球點
  const sg = g.skillGate;
  table.add(floorStrip(sg.a, sg.b, 0.5, C.skill));
  const relGeo = new THREE.RingGeometry(cfg.ball.radius + 0.2, cfg.ball.radius + 0.6, 24);
  const relMat = new THREE.MeshBasicMaterial({ color: C.release });
  for (const rel of cfg.rules.multiballReleases) {
    const relMark = new THREE.Mesh(relGeo, relMat);
    relMark.rotation.x = -Math.PI / 2;
    relMark.position.set(rel[0], 0.03, rel[1]);
    table.add(relMark);
  }

  // 擋板：與碰撞體同一組凸包頂點；外緣霓虹線
  const flippers: THREE.Mesh[] = [];
  const flipperGlow: THREE.LineBasicMaterial[] = [];
  for (const spec of g.flippers) {
    const pts = flipperHullPoints(spec, 20);
    const vs: THREE.Vector3[] = [];
    for (let i = 0; i < pts.length; i += 3) vs.push(new THREE.Vector3(pts[i], pts[i + 1], pts[i + 2]));
    const geo = new ConvexGeometry(vs);
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: C.flipper, roughness: 0.3, metalness: 0.3 }));
    m.position.set(spec.pivot[0], 0, spec.pivot[1]);
    m.castShadow = true;
    const glow = new THREE.LineBasicMaterial({ color: C.flipperGlow });
    m.add(edges(geo, glow, 50));
    flippers.push(m);
    flipperGlow.push(glow);
    table.add(m);
  }

  // 柱塞（推桿＋壓縮彈簧＋技巧路線區間指示條）
  const lane = cfg.launchLane;
  const plunger = new THREE.Group();
  plunger.position.set(g.laneCenterX, 0.8, lane.stopperZ + 2);
  const plungerTipMat = new THREE.MeshStandardMaterial({
    color: C.plunger,
    emissive: C.gate,
    emissiveIntensity: 0,
    metalness: 0.6,
    roughness: 0.3,
  });
  const tipMesh = new THREE.Mesh(new THREE.BoxGeometry(lane.innerWidth * 0.6, 1.5, 1.8), plungerTipMat);
  tipMesh.position.z = -1.0;
  plunger.add(tipMesh);
  const rodMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.24, 0.24, 5.2, 12),
    new THREE.MeshStandardMaterial({ color: 0xb0b8d8, metalness: 0.85, roughness: 0.25 }),
  );
  rodMesh.rotation.x = Math.PI / 2;
  rodMesh.position.z = 2.4;
  plunger.add(rodMesh);
  const springGeo = new THREE.TubeGeometry(new HelixCurve(0.62, 4.6, 6), 54, 0.11, 6, false);
  const plungerSpringZ0 = -0.1;
  const plungerSpring = new THREE.Mesh(springGeo, new THREE.MeshStandardMaterial({ color: 0xd0d8f0, metalness: 0.85, roughness: 0.25 }));
  plungerSpring.position.z = plungerSpringZ0;
  plunger.add(plungerSpring);
  table.add(plunger);

  // 發射道技巧力道區間燈條
  const pCfg = cfg.plunger;
  const [skLo, skHi] = cfg.skillShot.speedHint;
  const sweetMin = Math.max(0, (skLo - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));
  const sweetMax = Math.min(1, (skHi - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));
  const pullMax = pCfg.pullbackVisual;
  const zStart = lane.stopperZ + 1;
  const gaugeBase = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, pullMax + 0.6), new THREE.MeshBasicMaterial({ color: 0x1b2448 }));
  gaugeBase.position.set(g.separatorX, lane.separatorHeight + 0.08, zStart + pullMax / 2);
  table.add(gaugeBase);
  const skillZoneLedMat = new THREE.MeshBasicMaterial({ color: C.skill, transparent: true, opacity: 0.55 });
  const sweetLen = Math.max(0.4, (sweetMax - sweetMin) * pullMax);
  const sweetLed = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.18, sweetLen), skillZoneLedMat);
  sweetLed.position.set(g.separatorX, lane.separatorHeight + 0.12, zStart + ((sweetMin + sweetMax) / 2) * pullMax);
  table.add(sweetLed);

  // 轉輪（純畫面）
  const sp = cfg.spinner;
  const spW = sp.x1 - sp.x0;
  const axisY = sp.flapHeight + 0.3;
  const postMat = new THREE.MeshStandardMaterial({ color: 0x3a4070, emissive: C.spinner, emissiveIntensity: 0.25 });
  for (const x of [sp.x0, sp.x1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, axisY + 0.2, 8), postMat);
    post.position.set(x, (axisY + 0.2) / 2, sp.z);
    table.add(post);
  }
  const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, spW, 8), postMat);
  axle.rotation.z = Math.PI / 2;
  axle.position.set((sp.x0 + sp.x1) / 2, axisY, sp.z);
  table.add(axle);
  const spinnerMat = new THREE.MeshStandardMaterial({
    color: C.spinner,
    emissive: C.spinner,
    emissiveIntensity: 0.35,
    metalness: 0.6,
    roughness: 0.3,
    side: THREE.DoubleSide,
  });
  const flapGeo = new THREE.BoxGeometry(spW - 0.5, sp.flapHeight, 0.12);
  flapGeo.translate(0, -sp.flapHeight / 2, 0);
  const flap = new THREE.Mesh(flapGeo, spinnerMat);
  const flapEdges = new THREE.LineSegments(new THREE.EdgesGeometry(flapGeo), new THREE.LineBasicMaterial({ color: C.spinner }));
  flap.add(flapEdges);
  const spinnerFlap = new THREE.Group();
  spinnerFlap.add(flap);
  spinnerFlap.position.set((sp.x0 + sp.x1) / 2, axisY, sp.z);
  table.add(spinnerFlap);

  const spinnerArrowMats: THREE.MeshBasicMaterial[] = [];
  const spCenterX = (sp.x0 + sp.x1) / 2;
  for (const off of [2.5, 4.7]) {
    const sMat = new THREE.MeshBasicMaterial({ color: C.spinner, transparent: true, opacity: 0 });
    const sArrow = new THREE.Mesh(chevronGeo, sMat);
    sArrow.rotation.x = -Math.PI / 2;
    sArrow.scale.setScalar(0.8);
    sArrow.position.set(spCenterX, 0.04, sp.z + off);
    table.add(sArrow);
    spinnerArrowMats.push(sMat);
  }

  return {
    bounds,
    sweetMin,
    sweetMax,
    flippers,
    flipperGlow,
    gate,
    bumperGroups,
    bumperRings,
    targetMats,
    targetMeshes,
    targetGuardMeshes,
    targetDropY,
    slingshotStrips,
    slingshotMats,
    kickbackMats,
    rolloverMats,
    rampMats,
    rampEdges,
    rampTubeMats,
    leftArrowMats,
    rightArrowMats,
    targetArrowMats,
    spinnerArrowMats,
    bumperGuideMats,
    rolloverGuideMats,
    skillArrowMat,
    drainGlow,
    outerTrimMat,
    plunger,
    plungerTipMat,
    plungerSpring,
    plungerSpringZ0,
    skillZoneLedMat,
    spinnerFlap,
    spinnerMat,
  };
}

export interface TableFlashState {
  bumperFlash: number[];
  bumperBounce: number[];
  targetFlash: number[];
  slingshotFlash: number[];
  rolloverFlash: number[];
  kickbackFlash: number[];
  rampFlash: number[];
  drainFlash: number;
  spinnerFlash: number;
}

export function updateTableVisuals(
  parts: TableParts,
  floorMat: THREE.MeshStandardMaterial,
  nebulaMat: THREE.MeshBasicMaterial,
  table: THREE.Group,
  sim: Simulation,
  rules: GameRules,
  cfg: TableConfig,
  time: number,
  frameDt: number,
  alpha: number,
  interp: boolean,
  pulse: number,
  reduce: boolean,
  flashes: TableFlashState,
): void {
  for (let i = 0; i < 2; i++) {
    const ang = interp ? sim.prevFlipperAngles[i] + (sim.flipperAngles[i] - sim.prevFlipperAngles[i]) * alpha : sim.flipperAngles[i];
    parts.flippers[i].rotation.y = -ang;
    parts.flipperGlow[i].color.setHex(sim.flipperPressed[i] ? 0xffffff : C.flipperGlow);
  }
  parts.gate.visible = sim.phys.gateEnabled;

  parts.bumperRings.forEach((mat, i) => {
    flashes.bumperFlash[i] = Math.max(0, flashes.bumperFlash[i] - frameDt);
    mat.color.setHex(!reduce && flashes.bumperFlash[i] > 0 ? C.bumperHit : C.bumperRing);
    flashes.bumperBounce[i] = Math.max(0, flashes.bumperBounce[i] - frameDt);
    const bScale = !reduce && flashes.bumperBounce[i] > 0 ? 1 + 0.14 * Math.sin((flashes.bumperBounce[i] / 0.11) * Math.PI) : 1;
    parts.bumperGroups[i].scale.set(bScale, 1, bScale);
  });
  parts.targetMats.forEach((mat, i) => {
    flashes.targetFlash[i] = Math.max(0, flashes.targetFlash[i] - frameDt);
    const dropped = cfg.targets.dropEnabled && !!sim.targetDropped[i];
    const tSpec = sim.geom.targets[i];
    const wantDrop = dropped && tSpec ? -(tSpec.height - 0.14) : 0;
    const curDrop = parts.targetDropY[i] ?? 0;
    const nextDrop = reduce || frameDt <= 0 ? wantDrop : curDrop + (wantDrop - curDrop) * Math.min(1, frameDt * 22);
    parts.targetDropY[i] = nextDrop;
    if (tSpec && parts.targetMeshes[i]) {
      parts.targetMeshes[i].position.y = tSpec.height / 2 + nextDrop;
    }
    if (parts.targetGuardMeshes[i]) {
      parts.targetGuardMeshes[i].position.y = nextDrop;
    }

    const lit = rules.lights[i];
    if (!reduce && flashes.targetFlash[i] > 0) {
      mat.color.setHex(C.targetHit);
      mat.emissive.setHex(C.targetHit);
      mat.emissiveIntensity = 2;
    } else if (dropped) {
      mat.color.setHex(C.targetOff);
      mat.emissive.setHex(C.targetOffGlow);
      mat.emissiveIntensity = 0.25;
    } else if (lit) {
      mat.color.setHex(C.targetLit);
      mat.emissive.setHex(C.targetLit);
      mat.emissiveIntensity = 1.4 + 0.4 * pulse;
    } else {
      mat.color.setHex(C.targetOff);
      mat.emissive.setHex(C.targetOffGlow);
      mat.emissiveIntensity = 0.6;
    }
  });

  parts.slingshotMats.forEach((mat, i) => {
    flashes.slingshotFlash[i] = Math.max(0, (flashes.slingshotFlash[i] ?? 0) - frameDt);
    const f = flashes.slingshotFlash[i] / 0.16;
    mat.color.setHex(!reduce && f > 0 ? C.slingshotHit : C.slingshot);
    const strip = parts.slingshotStrips[i];
    if (strip) {
      const kickOff = !reduce && f > 0 ? Math.sin(f * Math.PI) * 0.45 : 0;
      strip.mesh.position.x = strip.baseX + strip.nx * kickOff;
      strip.mesh.position.z = strip.baseZ + strip.nz * kickOff;
    }
  });

  parts.rolloverMats.forEach((mat, i) => {
    flashes.rolloverFlash[i] = Math.max(0, (flashes.rolloverFlash[i] ?? 0) - frameDt);
    const lit = !!rules.rolloverLights[i];
    if (!reduce && flashes.rolloverFlash[i] > 0) {
      mat.color.setHex(0xffffff);
      mat.opacity = 1;
    } else if (lit) {
      mat.color.setHex(C.rolloverLit);
      mat.opacity = 0.85 + 0.15 * pulse;
    } else {
      mat.color.setHex(C.rolloverOff);
      mat.opacity = 0.5;
    }
  });

  const guide = rules.guideState();
  const jp = rules.jackpot;

  const rampGuideColor = (p: GuidePriority, baseColor: number): number => (p === 'jackpot' ? C.jackpot : baseColor);

  const guideOpacity = (p: GuidePriority, idx: number, idleOpacity: number): number => {
    if (p === 'none') return idleOpacity;
    if (reduce) return p === 'jackpot' || p === 'lock' || p === 'multiball' ? 0.88 : 0.72;
    const speed = p === 'jackpot' ? 12 : p === 'lock' || p === 'multiball' ? 8 : 5.5;
    const base = p === 'jackpot' ? 0.52 : p === 'lock' || p === 'multiball' ? 0.48 : 0.38;
    const peak = p === 'mission' ? 0.78 : 1;
    return base + (peak - base) * Math.max(0, Math.sin(time * speed - idx * 1.3));
  };

  parts.kickbackMats.forEach((mat, i) => {
    flashes.kickbackFlash[i] = Math.max(0, (flashes.kickbackFlash[i] ?? 0) - frameDt);
    const armed = !!rules.kickbacks[i] && !rules.tilted;
    if (!reduce && flashes.kickbackFlash[i] > 0) {
      mat.color.setHex(0xffffff);
      mat.opacity = 1;
    } else if (armed) {
      mat.color.setHex(C.autoPlunger);
      mat.opacity = 0.65 + 0.3 * pulse;
    } else {
      mat.color.setHex(C.outlane);
      mat.opacity = guide.kickbackNeedRecharge ? (reduce ? 0.32 : 0.22 + 0.14 * pulse) : 0.22;
    }
  });
  const anyInPlay = sim.balls.some((b) => b.phase === 'play');
  const rampGuides: readonly GuidePriority[] = [guide.leftRamp, guide.rightRamp];
  parts.rampMats.forEach((mat, i) => {
    flashes.rampFlash[i] = Math.max(0, flashes.rampFlash[i] - frameDt);
    const f = flashes.rampFlash[i] / 0.6;
    const gp = rampGuides[i] ?? 'none';
    const baseColor = i === 0 ? C.rampLeft : C.rampRight;
    const activeColor = rampGuideColor(gp, baseColor);
    mat.color.setHex(baseColor);
    mat.emissive.setHex(activeColor);
    parts.rampEdges[i].color.setHex(activeColor);
    parts.rampTubeMats[i].color.setHex(activeColor);
    parts.rampTubeMats[i].emissive.setHex(activeColor);

    mat.emissiveIntensity = 0.12 + (reduce ? 0.25 : 0.85) * f;
    parts.rampEdges[i].opacity = 0.9;
    if (gp === 'jackpot') {
      mat.emissiveIntensity = Math.max(mat.emissiveIntensity, reduce ? 0.3 : 0.2 + 0.26 * pulse);
    } else if (gp === 'lock' || gp === 'multiball') {
      mat.emissiveIntensity = Math.max(mat.emissiveIntensity, reduce ? 0.28 : 0.18 + 0.22 * pulse);
    } else if (gp === 'mission' && anyInPlay) {
      mat.emissiveIntensity = Math.max(mat.emissiveIntensity, reduce ? 0.16 : 0.13 + 0.08 * pulse);
    }
    parts.rampTubeMats[i].emissiveIntensity = 0.72 + mat.emissiveIntensity * 0.9;
  });

  const leftColor = rampGuideColor(guide.leftRamp, C.rampLeft);
  for (let i = 0; i < parts.leftArrowMats.length; i++) {
    parts.leftArrowMats[i].color.setHex(leftColor);
    parts.leftArrowMats[i].opacity = guideOpacity(guide.leftRamp, i, 0.25);
  }
  const rightColor = rampGuideColor(guide.rightRamp, C.rampRight);
  for (let i = 0; i < parts.rightArrowMats.length; i++) {
    parts.rightArrowMats[i].color.setHex(rightColor);
    parts.rightArrowMats[i].opacity = guideOpacity(guide.rightRamp, i, 0.25);
  }
  for (let i = 0; i < parts.targetArrowMats.length; i++) {
    const mat = parts.targetArrowMats[i];
    if (guide.targets === 'jackpot') {
      if (jp.targetsHit[i]) {
        mat.color.setHex(C.skill);
        mat.opacity = 0.35;
      } else {
        mat.color.setHex(C.jackpot);
        mat.opacity = guideOpacity('jackpot', i, 0);
      }
    } else if (guide.targets === 'mission') {
      mat.color.setHex(C.targetLit);
      mat.opacity = guideOpacity('mission', i, 0);
    } else if (guide.targets === 'kickback') {
      mat.color.setHex(C.autoPlunger);
      mat.opacity = guideOpacity('kickback', i, 0);
    } else {
      mat.opacity = 0;
    }
  }
  for (let i = 0; i < parts.bumperGuideMats.length; i++) {
    parts.bumperGuideMats[i].color.setHex(C.missionGuide);
    parts.bumperGuideMats[i].opacity = guide.bumpers === 'mission' ? guideOpacity('mission', i, 0) : 0;
  }
  for (let i = 0; i < parts.spinnerArrowMats.length; i++) {
    parts.spinnerArrowMats[i].color.setHex(C.spinner);
    parts.spinnerArrowMats[i].opacity = guide.spinner === 'mission' ? guideOpacity('mission', i, 0) : 0;
  }
  for (let i = 0; i < parts.rolloverGuideMats.length; i++) {
    parts.rolloverGuideMats[i].color.setHex(C.autoPlunger);
    parts.rolloverGuideMats[i].opacity = guide.rollovers === 'kickback' && !rules.rolloverLights[i] ? guideOpacity('kickback', i, 0) : 0;
  }
  const skillReady = sim.balls.some((b) => b.phase === 'ready' || b.skillArmed);
  parts.skillArrowMat.opacity = skillReady ? (reduce ? 0.88 : 0.5 + 0.5 * pulse) : 0.25;

  parts.spinnerFlap.rotation.x = sim.spinnerTurns * Math.PI * 2;
  flashes.spinnerFlash = Math.max(0, flashes.spinnerFlash - frameDt);
  parts.spinnerMat.emissiveIntensity = 0.35 + Math.min(1.5, Math.abs(sim.spinnerRate) * 0.15) + flashes.spinnerFlash * (reduce ? 0.5 : 2);

  if (rules.wizardActive) {
    floorMat.emissive.setHex(C.wizard);
    floorMat.emissiveIntensity = reduce ? 0.7 : 0.5 + 0.6 * pulse;
    parts.outerTrimMat.color.setHex(C.wizard);
    nebulaMat.opacity = reduce ? 0.85 : 0.85 + 0.12 * pulse;
  } else {
    floorMat.emissive.setHex(0xffffff);
    floorMat.emissiveIntensity = 0.95;
    parts.outerTrimMat.color.setHex(C.outer);
    nebulaMat.opacity = 0.78;
  }
  flashes.drainFlash = Math.max(0, flashes.drainFlash - frameDt);
  parts.drainGlow.opacity = 0.1 + flashes.drainFlash * (reduce ? 0.25 : 1);

  const nd = cfg.nudge;
  const since = sim.time - sim.lastNudgeAt;
  if (!reduce && since >= 0 && since < nd.shakeSeconds) {
    const k = Math.sin((since / nd.shakeSeconds) * Math.PI) * nd.shakeCm;
    const [dx, dz] = sim.lastNudgeDir;
    const len = Math.hypot(dx, dz) || 1;
    table.position.set((dx / len) * k, 0, (dz / len) * k);
  } else {
    table.position.set(0, 0, 0);
  }

  const pull = sim.charge * cfg.plunger.pullbackVisual;
  parts.plunger.position.z = cfg.launchLane.stopperZ + 2 + pull;
  if (sim.autoPlungerCharge > 0) {
    parts.plungerTipMat.emissive.setHex(C.autoPlunger);
    parts.plungerTipMat.emissiveIntensity = 0.6 + sim.autoPlungerCharge * 1.4;
  } else {
    parts.plungerTipMat.emissive.setHex(C.gate);
    parts.plungerTipMat.emissiveIntensity = sim.charge * 1.5;
  }
  parts.plungerSpring.scale.z = Math.max(0.35, 1 - sim.charge * 0.58);
  parts.plungerSpring.position.z = parts.plungerSpringZ0 - pull * 0.15;
  parts.skillZoneLedMat.opacity = sim.charge >= parts.sweetMin && sim.charge <= parts.sweetMax && sim.charge > 0 ? 1 : 0.45;
}
