/**
 * 渲染（M2 霓虹太空主題）：只讀物理狀態與 tableGeometry 畫畫面，不寫回物理。
 * 桌面群組依坡度繞 X 軸傾斜；鏡頭固定，不跟球（只依視窗比例自動拉遠／置中，讓整張桌面放得下）。
 * 美術只用基本幾何＋發光材質＋Bloom 後製，不載入外部模型或貼圖。
 */
import * as THREE from 'three';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { deg, type TableConfig } from '../tableConfig';
import { flipperHullPoints, segmentYaw, type TableGeometry, type WallKind, type WallSegment } from '../tableGeometry';
import type { Game } from '../game/game';
import type { GameEvent } from '../sim/simulation';

/** 霓虹配色（發光色會被 Bloom 放大成光暈） */
const C = {
  bg: 0x03040c,
  floor: 0x0a0f2a,
  grid: 0x1b3a8a,
  wallBody: 0x121735,
  outer: 0x22e6ff,
  guide: 0xff3df0,
  lane: 0x9b5cff,
  skill: 0x5cff9d,
  gate: 0xffb020,
  flipper: 0xf2f6ff,
  flipperGlow: 0x22e6ff,
  bumperBody: 0x1a1f45,
  bumperRing: 0x3d7bff,
  bumperHit: 0xffffff,
  targetOff: 0x2a1a40,
  targetOffGlow: 0x3a2060,
  targetLit: 0xffc030,
  targetHit: 0xffffff,
  rampLeft: 0x2bb8ff,
  rampRight: 0xff7a2b,
  drain: 0xff2050,
  release: 0xc070ff,
  plunger: 0x8890b0,
  spinner: 0xc8ff3d,
  wizard: 0xff3df0,
};

export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface RendererOptions {
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

const TRAIL_LEN = 14;
const MAX_TRAIL_BALLS = 3;
const MAX_SPARKS = 48;
const MAX_RINGS = 6;
const MAX_IMPACT_LIGHTS = 3;

interface LightSlot {
  light: THREE.PointLight;
  active: boolean;
  life: number;
  maxLife: number;
  peak: number;
}

interface SparkSlot {
  active: boolean;
  life: number;
  maxLife: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  color: THREE.Color;
}

interface RingSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface BallTrail {
  pts: Float32Array;
  head: number;
  count: number;
  lastX: number;
  lastY: number;
  lastZ: number;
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

export class TableRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly table = new THREE.Group();
  private readonly container: HTMLElement;
  private readonly composerRT: THREE.WebGLRenderTarget;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  bloomEnabled = true;
  private readonly ballGeo: THREE.SphereGeometry;
  private readonly ballMat: THREE.MeshStandardMaterial;
  private envRT: THREE.WebGLRenderTarget;
  private readonly canvasTextures: THREE.CanvasTexture[] = [];
  private readonly sweetMin: number;
  private readonly sweetMax: number;
  private readonly balls = new Map<number, THREE.Mesh>();
  private readonly ballTrails = new Map<number, BallTrail>();
  private readonly trailMesh: THREE.InstancedMesh;
  private readonly sparks: SparkSlot[] = [];
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly rings: RingSlot[] = [];
  private readonly aliveIds = new Set<number>();
  private readonly flippers: THREE.Mesh[] = [];
  private readonly flipperGlow: THREE.LineBasicMaterial[] = [];
  private readonly gate: THREE.Object3D;
  private readonly bumperGroups: THREE.Group[] = [];
  private readonly bumperRings: THREE.MeshBasicMaterial[] = [];
  private readonly bumperFlash: number[] = [];
  private readonly bumperBounce: number[] = [];
  private readonly targetMats: THREE.MeshStandardMaterial[] = [];
  private readonly targetFlash: number[] = [];
  private readonly rampMats: THREE.MeshStandardMaterial[] = [];
  private readonly rampEdges: THREE.LineBasicMaterial[] = [];
  private readonly rampFlash: number[] = [];
  private readonly leftArrowMats: THREE.MeshBasicMaterial[] = [];
  private readonly rightArrowMats: THREE.MeshBasicMaterial[] = [];
  private readonly skillArrowMat: THREE.MeshBasicMaterial;
  private readonly drainGlow: THREE.MeshBasicMaterial;
  private drainFlash = 0;
  private readonly stars: THREE.Points;
  private readonly nebulaMat: THREE.MeshBasicMaterial;
  private readonly outerTrimMat: THREE.MeshBasicMaterial;
  private readonly impactLights: LightSlot[] = [];
  private readonly wizardLight: THREE.PointLight;
  private readonly rampTubeMats: THREE.MeshStandardMaterial[] = [];
  private readonly plunger: THREE.Group;
  private readonly plungerTipMat: THREE.MeshStandardMaterial;
  private readonly plungerSpring: THREE.Mesh;
  private readonly plungerSpringZ0: number;
  private readonly skillZoneLedMat: THREE.MeshBasicMaterial;
  /** 轉輪的轉片（繞 X 軸轉） */
  private readonly spinnerFlap: THREE.Object3D;
  private readonly spinnerMat: THREE.MeshStandardMaterial;
  private spinnerFlash = 0;
  readonly floorMat: THREE.MeshStandardMaterial;
  private readonly debugLines: THREE.LineSegments;
  /** 桌面外框八個角（桌面座標），自動取景用 */
  private readonly bounds: THREE.Vector3[] = [];
  /** 畫面上方保留給分數列、下方保留給觸控按鈕的像素 */
  topReservePx = 0;
  bottomReservePx = 0;
  showColliders = false;
  private time = 0;
  private contextLost = false;
  private reducedMotion = false;
  private reducedMotionOverride: boolean | null = null;
  private readonly detachFns: (() => void)[] = [];
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpUp = new THREE.Vector3(0, 0, 1);
  private readonly tmpDir = new THREE.Vector3();
  private sparkCursor = 0;
  private ringCursor = 0;
  private lightCursor = 0;

  constructor(
    container: HTMLElement,
    private readonly game: Game,
    private readonly cfg: TableConfig,
    opts: RendererOptions = {},
  ) {
    this.container = container;
    const sim = game.sim;
    const g = sim.geom;
    const mobile = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
    if (typeof matchMedia !== 'undefined') {
      const mq = matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = mq.matches;
      const onMotionChange = (e: MediaQueryListEvent) => {
        this.reducedMotion = e.matches;
      };
      mq.addEventListener('change', onMotionChange);
      this.detachFns.push(() => mq.removeEventListener('change', onMotionChange));
    }
    this.renderer = new THREE.WebGLRenderer({ antialias: !mobile, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.5 : 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    container.appendChild(this.renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      opts.onContextLost?.();
    };
    const onContextRestored = () => {
      this.contextLost = false;
      this.envRT.dispose();
      this.envRT = this.buildEnvRT();
      this.ballMat.envMap = this.envRT.texture;
      this.ballMat.needsUpdate = true;
      for (const tex of this.canvasTextures) tex.needsUpdate = true;
      this.resize();
      opts.onContextRestored?.();
    };
    this.renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);
    this.detachFns.push(() => {
      this.renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      this.renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
    });

    this.scene.background = new THREE.Color(C.bg);
    const cam = cfg.camera;
    this.camera = new THREE.PerspectiveCamera(cam.fovDeg, 1, 1, 2000);
    this.camera.position.set(...cam.position);
    this.camera.lookAt(new THREE.Vector3(...cam.lookAt));

    // 光：暗的環境光＋一盞投影的主光（球的影子幫助判斷高度）
    this.scene.add(new THREE.HemisphereLight(0x8090ff, 0x100818, 0.55));
    const sun = new THREE.DirectionalLight(0xc8d4ff, 1.4);
    sun.position.set(-30, 120, 40);
    sun.castShadow = true;
    sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
    const sc = sun.shadow.camera as THREE.OrthographicCamera;
    Object.assign(sc, { left: -70, right: 70, top: 70, bottom: -70, near: 10, far: 300 });
    this.scene.add(sun);

    // 星雲與星空背景
    const nebulaTex = this.nebulaTexture();
    this.canvasTextures.push(nebulaTex);
    this.nebulaMat = new THREE.MeshBasicMaterial({
      map: nebulaTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    const nebula = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400), this.nebulaMat);
    nebula.position.set(0, -240, -180);
    nebula.lookAt(this.camera.position);
    nebula.renderOrder = -2;
    this.scene.add(nebula);

    this.stars = this.makeStars(mobile ? 900 : 1800);
    this.scene.add(this.stars);

    this.table.rotation.x = deg(cfg.table.slopeDeg);
    this.scene.add(this.table);

    const wt = cfg.table.wallThickness;
    const bezelW = 1.2;
    const W = g.halfW * 2 + wt * 2;
    const L = g.halfL * 2 + wt * 2;
    for (const x of [-g.halfW - wt - bezelW, g.halfW + wt + bezelW])
      for (const z of [-g.halfL - wt - bezelW, g.halfL + wt + bezelW])
        for (const y of [-1.4, cfg.table.outerWallHeight + 0.4]) this.bounds.push(new THREE.Vector3(x, y, z));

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
      this.table.add(sideRail);

      const endRail = new THREE.Mesh(new THREE.BoxGeometry(endLen, bezelH, bezelW), bezelMat);
      endRail.position.set(0, bezelH / 2 - 0.8, sgn * (g.halfL + wt + bezelW / 2));
      endRail.receiveShadow = true;
      this.table.add(endRail);
    }
    const underTray = new THREE.Mesh(new THREE.BoxGeometry(endLen, 0.8, sideLen), bezelAccentMat);
    underTray.position.y = -1.25;
    this.table.add(underTray);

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
      this.table.add(deck);
    }

    // 桌面：程式化科幻航站檯面彩繪＋粗糙度微紋理
    const playfieldTex = this.buildPlayfieldTextures(W, L, g);
    this.canvasTextures.push(playfieldTex.map, playfieldTex.emissiveMap, playfieldTex.roughnessMap);
    this.floorMat = new THREE.MeshStandardMaterial({
      color: C.floor,
      roughness: 0.72,
      metalness: 0.28,
      map: playfieldTex.map,
      emissiveMap: playfieldTex.emissiveMap,
      roughnessMap: playfieldTex.roughnessMap,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.95,
    });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(W, 1, L), this.floorMat);
    floor.position.y = -0.5;
    floor.receiveShadow = true;
    this.table.add(floor);

    // 地面動態指示箭頭：依高架幾何入口切線計算位置與角度
    const chevronGeo = this.makeChevronGeometry(2.3, 1.35);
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
        this.table.add(mesh);
        out.push(mat);
      }
    };
    addRampArrows(0, C.rampLeft, this.leftArrowMats);
    addRampArrows(1, C.rampRight, this.rightArrowMats);
    this.skillArrowMat = new THREE.MeshBasicMaterial({ color: C.skill, transparent: true, opacity: 0.35 });
    const skillArrow = new THREE.Mesh(chevronGeo, this.skillArrowMat);
    skillArrow.rotation.x = -Math.PI / 2;
    skillArrow.rotation.z = Math.PI;
    skillArrow.scale.setScalar(0.85);
    skillArrow.position.set(cfg.skillShot.lane.centerX, 0.04, cfg.skillShot.lane.topZ - 2.2);
    this.table.add(skillArrow);

    // 落球口：紅色發光帶
    const drainW = g.playfieldRightX + g.halfW;
    const drainL = g.halfL - cfg.drain.lineZ;
    this.drainGlow = new THREE.MeshBasicMaterial({ color: C.drain, transparent: true, opacity: 0.1 });
    const drain = new THREE.Mesh(new THREE.PlaneGeometry(drainW, drainL), this.drainGlow);
    drain.rotation.x = -Math.PI / 2;
    drain.position.set((-g.halfW + g.playfieldRightX) / 2, 0.02, cfg.drain.lineZ + drainL / 2);
    this.table.add(drain);

    // 牆：暗色牆體＋立體實心發光霓虹管
    const bodyMat = new THREE.MeshStandardMaterial({ color: C.wallBody, roughness: 0.5, metalness: 0.4 });
    const glowOf = (k: WallKind) =>
      k === 'outer' || k === 'arc' ? C.outer : k === 'guide' ? C.guide : k === 'skill' ? C.skill : k === 'gate' ? C.gate : C.lane;
    const glowMats = new Map<number, THREE.LineBasicMaterial>();
    const glowMat = (c: number) => {
      let m = glowMats.get(c);
      if (!m) glowMats.set(c, (m = new THREE.LineBasicMaterial({ color: c })));
      return m;
    };
    this.outerTrimMat = new THREE.MeshBasicMaterial({ color: C.outer });
    const tubeMatOf = (c: number) => (c === C.outer ? this.outerTrimMat : new THREE.MeshBasicMaterial({ color: c }));
    const wallBuckets = new Map<number, WallSegment[]>();
    for (const w of g.walls) {
      this.table.add(this.wallMesh(w, bodyMat));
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
      this.table.add(im);
    }
    const gateMat = new THREE.MeshStandardMaterial({ color: C.gate, emissive: C.gate, emissiveIntensity: 0.6, transparent: true, opacity: 0.7 });
    this.gate = this.wallMesh(g.gate, gateMat);
    this.table.add(this.gate);

    // 彈跳柱：分層蘑菇頂蓋＋發光環＋中央能量核心
    const capMat = new THREE.MeshStandardMaterial({ color: 0x262f60, roughness: 0.25, metalness: 0.7 });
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
      this.table.add(grp);
      this.bumperGroups.push(grp);
      this.bumperRings.push(ringMat);
      this.bumperFlash.push(0);
      this.bumperBounce.push(0);
    }

    // 目標：亮燈＝琥珀色強發光；命中閃白
    const guardMat = new THREE.MeshStandardMaterial({ color: C.wallBody, roughness: 0.5, metalness: 0.4 });
    for (const t of g.targets) {
      const mat = new THREE.MeshStandardMaterial({ color: C.targetOff, emissive: C.targetOffGlow, emissiveIntensity: 0.6, roughness: 0.4 });
      const m = new THREE.Mesh(new THREE.BoxGeometry(t.width, t.height, t.depth), mat);
      m.position.set(t.x, t.height / 2, t.z);
      m.rotation.y = t.yaw;
      m.castShadow = true;
      this.table.add(m);
      this.targetMats.push(mat);
      this.targetFlash.push(0);
      const guard = this.prism(t.guard, t.height * 0.9, guardMat);
      guard.add(this.edges(guard.geometry, glowMat(C.lane)));
      this.table.add(guard);
    }

    if (g.splitter) this.table.add(this.prism(g.splitter.points, g.splitter.height, guardMat));

    // 高架：與物理同一組三角網格；半透明玻璃＋護欄稜線發光，下層的球與物件仍看得到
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
      this.table.add(m);
      const edgeMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 });
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 35), edgeMat);
      geo.dispose();
      e.renderOrder = 3;
      this.table.add(e);
      // 高架兩側頂緣發光霓虹管
      const tubeMat = new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.85,
        roughness: 0.2,
      });
      this.rampTubeMats.push(tubeMat);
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
        const railTube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(24, Math.floor(r.samples.length * 0.8)), 0.11, 5, false), tubeMat);
        railTube.renderOrder = 3;
        this.table.add(railTube);
      }
      this.rampMats.push(mat);
      this.rampEdges.push(edgeMat);
      this.rampFlash.push(0);
      if (r.deflector) {
        const vs: THREE.Vector3[] = [];
        for (let k = 0; k < r.deflector.length; k += 3) vs.push(new THREE.Vector3(r.deflector[k], r.deflector[k + 1], r.deflector[k + 2]));
        const d = new THREE.Mesh(new ConvexGeometry(vs), guardMat);
        d.castShadow = true;
        this.table.add(d);
      }
    });

    // 技巧路線判定線、雙球／三球側道放球點（地面發光標示）
    const sg = g.skillGate;
    this.table.add(this.floorStrip(sg.a, sg.b, 0.5, C.skill));
    const relGeo = new THREE.RingGeometry(cfg.ball.radius + 0.2, cfg.ball.radius + 0.6, 24);
    const relMat = new THREE.MeshBasicMaterial({ color: C.release });
    for (const rel of cfg.rules.multiballReleases) {
      const relMark = new THREE.Mesh(relGeo, relMat);
      relMark.rotation.x = -Math.PI / 2;
      relMark.position.set(rel[0], 0.03, rel[1]);
      this.table.add(relMark);
    }

    // 擋板：與碰撞體同一組凸包頂點；外緣霓虹線，按下時變亮
    for (const spec of g.flippers) {
      const pts = flipperHullPoints(spec, 20);
      const vs: THREE.Vector3[] = [];
      for (let i = 0; i < pts.length; i += 3) vs.push(new THREE.Vector3(pts[i], pts[i + 1], pts[i + 2]));
      const geo = new ConvexGeometry(vs);
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: C.flipper, roughness: 0.3, metalness: 0.3 }));
      m.position.set(spec.pivot[0], 0, spec.pivot[1]);
      m.castShadow = true;
      const glow = new THREE.LineBasicMaterial({ color: C.flipperGlow });
      m.add(this.edges(geo, glow, 50));
      this.flippers.push(m);
      this.flipperGlow.push(glow);
      this.table.add(m);
    }

    // 柱塞（推桿＋壓縮彈簧＋技巧路線區間指示條）
    const lane = cfg.launchLane;
    this.plunger = new THREE.Group();
    this.plunger.position.set(g.laneCenterX, 0.8, lane.stopperZ + 2);
    this.plungerTipMat = new THREE.MeshStandardMaterial({ color: C.plunger, emissive: C.gate, emissiveIntensity: 0, metalness: 0.6, roughness: 0.3 });
    const tipMesh = new THREE.Mesh(new THREE.BoxGeometry(lane.innerWidth * 0.6, 1.5, 1.8), this.plungerTipMat);
    tipMesh.position.z = -1.0;
    this.plunger.add(tipMesh);
    const rodMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 5.2, 12),
      new THREE.MeshStandardMaterial({ color: 0xb0b8d8, metalness: 0.85, roughness: 0.25 }),
    );
    rodMesh.rotation.x = Math.PI / 2;
    rodMesh.position.z = 2.4;
    this.plunger.add(rodMesh);
    const springGeo = new THREE.TubeGeometry(new HelixCurve(0.62, 4.6, 6), 54, 0.11, 6, false);
    this.plungerSpringZ0 = -0.1;
    this.plungerSpring = new THREE.Mesh(
      springGeo,
      new THREE.MeshStandardMaterial({ color: 0xd0d8f0, metalness: 0.85, roughness: 0.25 }),
    );
    this.plungerSpring.position.z = this.plungerSpringZ0;
    this.plunger.add(this.plungerSpring);
    this.table.add(this.plunger);

    // 發射道技巧力道區間燈條（沿分隔牆頂端）
    const pCfg = cfg.plunger;
    const [skLo, skHi] = cfg.skillShot.speedHint;
    this.sweetMin = Math.max(0, (skLo - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));
    this.sweetMax = Math.min(1, (skHi - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));
    const sw0 = this.sweetMin;
    const sw1 = this.sweetMax;
    const pullMax = pCfg.pullbackVisual;
    const zStart = lane.stopperZ + 1;
    const gaugeBase = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.14, pullMax + 0.6),
      new THREE.MeshBasicMaterial({ color: 0x1b2448 }),
    );
    gaugeBase.position.set(g.separatorX, lane.separatorHeight + 0.08, zStart + pullMax / 2);
    this.table.add(gaugeBase);
    this.skillZoneLedMat = new THREE.MeshBasicMaterial({ color: C.skill, transparent: true, opacity: 0.55 });
    const sweetLen = Math.max(0.4, (sw1 - sw0) * pullMax);
    const sweetLed = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.18, sweetLen), this.skillZoneLedMat);
    sweetLed.position.set(g.separatorX, lane.separatorHeight + 0.12, zStart + ((sw0 + sw1) / 2) * pullMax);
    this.table.add(sweetLed);

    // 轉輪（純畫面；判定在 Simulation，沒有碰撞體）：兩根細柱＋上方橫軸＋會轉的轉片
    const sp = cfg.spinner;
    const spW = sp.x1 - sp.x0;
    const axisY = sp.flapHeight + 0.3;
    const postMat = new THREE.MeshStandardMaterial({ color: 0x3a4070, emissive: C.spinner, emissiveIntensity: 0.25 });
    for (const x of [sp.x0, sp.x1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, axisY + 0.2, 8), postMat);
      post.position.set(x, (axisY + 0.2) / 2, sp.z);
      this.table.add(post);
    }
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, spW, 8), postMat);
    axle.rotation.z = Math.PI / 2;
    axle.position.set((sp.x0 + sp.x1) / 2, axisY, sp.z);
    this.table.add(axle);
    this.spinnerMat = new THREE.MeshStandardMaterial({
      color: C.spinner,
      emissive: C.spinner,
      emissiveIntensity: 0.35,
      metalness: 0.6,
      roughness: 0.3,
      side: THREE.DoubleSide,
    });
    const flapGeo = new THREE.BoxGeometry(spW - 0.5, sp.flapHeight, 0.12);
    flapGeo.translate(0, -sp.flapHeight / 2, 0);
    const flap = new THREE.Mesh(flapGeo, this.spinnerMat);
    const flapEdges = new THREE.LineSegments(new THREE.EdgesGeometry(flapGeo), new THREE.LineBasicMaterial({ color: C.spinner }));
    flap.add(flapEdges);
    this.spinnerFlap = new THREE.Group();
    this.spinnerFlap.add(flap);
    this.spinnerFlap.position.set((sp.x0 + sp.x1) / 2, axisY, sp.z);
    this.table.add(this.spinnerFlap);

    // 鋼珠：鉻面，反射程式產生的環境（只給球用）
    this.envRT = this.buildEnvRT();
    this.ballGeo = new THREE.SphereGeometry(cfg.ball.radius, 32, 16);
    // 亮度壓在光暈門檻附近：只留一圈細亮邊，不要整顆變成白色光團（看不清球的位置）
    this.ballMat = new THREE.MeshStandardMaterial({
      color: 0xaab2c8,
      metalness: 1,
      roughness: 0.3,
      envMap: this.envRT.texture,
      envMapIntensity: 0.5,
    });

    // 物件池化 VFX：鋼珠光軌、撞擊火花、擴散光環（零每幀記憶體配置）
    this.trailMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(cfg.ball.radius * 0.5, 8, 6),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.5,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      MAX_TRAIL_BALLS * TRAIL_LEN,
    );
    this.trailMesh.count = 0;
    this.trailMesh.frustumCulled = false;
    this.table.add(this.trailMesh);

    this.sparkMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.16, 0.16, 0.65),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      MAX_SPARKS,
    );
    this.sparkMesh.count = 0;
    this.sparkMesh.frustumCulled = false;
    this.table.add(this.sparkMesh);
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({ active: false, life: 0, maxLife: 0.3, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, color: new THREE.Color(C.outer) });
    }

    const ringGeo = new THREE.RingGeometry(0.85, 1.15, 28);
    for (let i = 0; i < MAX_RINGS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: C.outer,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      this.table.add(mesh);
      this.rings.push({ mesh, mat, active: false, life: 0, maxLife: 0.28, maxScale: 4 });
    }

    // 物件池化動態撞擊點光源（不開陰影，強化局部霓虹反射）
    for (let i = 0; i < MAX_IMPACT_LIGHTS; i++) {
      const light = new THREE.PointLight(C.outer, 0, 38, 1.5);
      light.castShadow = false;
      this.table.add(light);
      this.impactLights.push({ light, active: false, life: 0, maxLife: 0.22, peak: 52 });
    }
    this.wizardLight = new THREE.PointLight(C.wizard, 0, 150, 1.2);
    this.wizardLight.castShadow = false;
    this.wizardLight.position.set(g.centerX, 26, -8);
    this.table.add(this.wizardLight);

    // 碰撞體除錯線
    this.debugLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    this.debugLines.renderOrder = 10;
    this.debugLines.visible = false;
    this.table.add(this.debugLines);

    // 後製：開啟 MSAA 的離屏 RenderTarget 避免斜邊霓虹管鋸齒點化
    this.composerRT = new THREE.WebGLRenderTarget(256, 256, {
      type: THREE.HalfFloatType,
      samples: mobile ? 0 : 4,
    });
    this.composer = new EffectComposer(this.renderer, this.composerRT);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.72, 0.4, 0.6);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.resize();
  }

  private buildEnvRT(): THREE.WebGLRenderTarget {
    const envScene = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const rt = pmrem.fromScene(envScene, 0.04);
    envScene.dispose();
    pmrem.dispose();
    return rt;
  }

  private nebulaTexture(): THREE.CanvasTexture {
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 512;
    const ctx = cv.getContext('2d')!;
    ctx.clearRect(0, 0, 512, 512);
    const blobs: readonly [number, number, number, string][] = [
      [190, 210, 210, 'rgba(58, 22, 118, 0.55)'],
      [330, 290, 190, 'rgba(14, 72, 130, 0.45)'],
      [260, 180, 160, 'rgba(120, 26, 128, 0.3)'],
    ];
    for (const [cx, cy, rad, col] of blobs) {
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
      grad.addColorStop(0, col);
      grad.addColorStop(1, 'rgba(3, 4, 12, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 512, 512);
    }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  private makeStars(n: number): THREE.Points {
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) {
      // 散在鏡頭後方的大半球殼上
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

  /** 程式化科幻航站檯面彩繪：基礎色 + 自發光 + 微粗糙度 */
  private buildPlayfieldTextures(
    w: number,
    l: number,
    g: TableGeometry,
  ): { map: THREE.CanvasTexture; emissiveMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
    const px = 12;
    const cw = Math.round(w * px);
    const ch = Math.round(l * px);
    const toPx = (wx: number, wz: number): [number, number] => [(wx + w / 2) * px, (wz + l / 2) * px];

    const baseCv = document.createElement('canvas');
    const emisCv = document.createElement('canvas');
    const roughCv = document.createElement('canvas');
    for (const cv of [baseCv, emisCv, roughCv]) {
      cv.width = cw;
      cv.height = ch;
    }
    const bCtx = baseCv.getContext('2d')!;
    const eCtx = emisCv.getContext('2d')!;
    const rCtx = roughCv.getContext('2d')!;

    bCtx.fillStyle = '#ffffff';
    bCtx.fillRect(0, 0, cw, ch);
    eCtx.fillStyle = '#000000';
    eCtx.fillRect(0, 0, cw, ch);
    rCtx.fillStyle = '#b8b8b8';
    rCtx.fillRect(0, 0, cw, ch);

    // 細緻金屬拉絲微紋理（roughnessMap）
    rCtx.strokeStyle = '#929292';
    rCtx.lineWidth = 1;
    for (let y = 0; y < ch; y += 3) {
      rCtx.globalAlpha = (y % 6 === 0 ? 0.35 : 0.18);
      rCtx.beginPath();
      rCtx.moveTo(0, y);
      rCtx.lineTo(cw, y);
      rCtx.stroke();
    }
    rCtx.globalAlpha = 1;

    // 科技方格線（直接把深藍畫入 emissiveMap，避免 emissive 乘法濾掉其他區色）
    const step = 4 * px;
    bCtx.strokeStyle = '#c8d4ff';
    bCtx.globalAlpha = 0.24;
    bCtx.lineWidth = 1.5;
    eCtx.strokeStyle = '#2048b8';
    eCtx.globalAlpha = 0.62;
    eCtx.lineWidth = 1.6;
    for (let x = 0; x <= cw; x += step) {
      bCtx.beginPath(); bCtx.moveTo(x, 0); bCtx.lineTo(x, ch); bCtx.stroke();
      eCtx.beginPath(); eCtx.moveTo(x, 0); eCtx.lineTo(x, ch); eCtx.stroke();
    }
    for (let y = 0; y <= ch; y += step) {
      bCtx.beginPath(); bCtx.moveTo(0, y); bCtx.lineTo(cw, y); bCtx.stroke();
      eCtx.beginPath(); eCtx.moveTo(0, y); eCtx.lineTo(cw, y); eCtx.stroke();
    }
    bCtx.globalAlpha = 1;
    eCtx.globalAlpha = 1;

    // 中央「Gravity Station」反應爐同心軌道圖騰
    const [rcx, rcy] = toPx(g.centerX, 6);
    for (const [radCm, col, alpha] of [
      [11, '#3898ff', 0.42],
      [8.4, '#22e6ff', 0.58],
      [5.5, '#3898ff', 0.38],
    ] as const) {
      eCtx.strokeStyle = col;
      eCtx.globalAlpha = alpha;
      eCtx.lineWidth = 2.2;
      eCtx.beginPath();
      eCtx.arc(rcx, rcy, radCm * px, 0, Math.PI * 2);
      eCtx.stroke();
      rCtx.strokeStyle = '#606060';
      rCtx.lineWidth = 4;
      rCtx.beginPath();
      rCtx.arc(rcx, rcy, radCm * px, 0, Math.PI * 2);
      rCtx.stroke();
    }
    // 反應爐刻度線
    eCtx.strokeStyle = '#22e6ff';
    eCtx.globalAlpha = 0.5;
    eCtx.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      eCtx.beginPath();
      eCtx.moveTo(rcx + Math.cos(a) * 8.6 * px, rcy + Math.sin(a) * 8.6 * px);
      eCtx.lineTo(rcx + Math.cos(a) * 10.6 * px, rcy + Math.sin(a) * 10.6 * px);
      eCtx.stroke();
    }
    eCtx.globalAlpha = 1;

    // 彈跳柱三角核心能量環（由實際彈跳柱平均座標推導）
    const bumperCenterX = g.bumpers.length
      ? g.bumpers.reduce((sum, b) => sum + b.x, 0) / g.bumpers.length
      : g.centerX;
    const bumperCenterZ = g.bumpers.length
      ? g.bumpers.reduce((sum, b) => sum + b.z, 0) / g.bumpers.length
      : -32.3;
    const [bcx, bcy] = toPx(bumperCenterX, bumperCenterZ);
    eCtx.strokeStyle = '#4a8cff';
    eCtx.globalAlpha = 0.6;
    eCtx.lineWidth = 2.2;
    eCtx.beginPath();
    eCtx.arc(bcx, bcy, 6.2 * px, 0, Math.PI * 2);
    eCtx.stroke();
    eCtx.globalAlpha = 1;

    // 轉輪通道發光導引線
    const sp = this.cfg.spinner;
    const [spx0, spy] = toPx(sp.x0, sp.z);
    const [spx1] = toPx(sp.x1, sp.z);
    eCtx.strokeStyle = '#c8ff3d';
    eCtx.globalAlpha = 0.72;
    eCtx.lineWidth = 3;
    eCtx.beginPath();
    eCtx.moveTo(spx0, spy);
    eCtx.lineTo(spx1, spy);
    eCtx.stroke();
    eCtx.globalAlpha = 1;

    // 技巧路線頂部弧形通道提示
    const sk = this.cfg.skillShot.lane;
    const [skx, sky] = toPx(sk.centerX, (sk.topZ + sk.bottomZ) / 2);
    eCtx.strokeStyle = '#5cff9d';
    eCtx.globalAlpha = 0.55;
    eCtx.lineWidth = 2.5;
    eCtx.strokeRect(skx - (sk.gap / 2) * px, sky - 2.2 * px, sk.gap * px, 4.4 * px);
    eCtx.globalAlpha = 1;

    // 落球區警戒斜紋
    const [, drainY] = toPx(0, this.cfg.drain.lineZ);
    const [leftEdgeX] = toPx(-g.halfW, 0);
    const [rightPlayX] = toPx(g.playfieldRightX, 0);
    eCtx.save();
    eCtx.beginPath();
    eCtx.rect(leftEdgeX, drainY, rightPlayX - leftEdgeX, 2.2 * px);
    eCtx.clip();
    eCtx.strokeStyle = '#ff2a55';
    eCtx.globalAlpha = 0.45;
    eCtx.lineWidth = 4;
    for (let sx = leftEdgeX - 40; sx < rightPlayX + 40; sx += 16) {
      eCtx.beginPath();
      eCtx.moveTo(sx, drainY);
      eCtx.lineTo(sx + 20, drainY + 2.2 * px);
      eCtx.stroke();
    }
    eCtx.restore();

    // 發射道距離刻度標線
    const [laneX, laneTopY] = toPx(g.laneCenterX, this.cfg.launchLane.separatorTopZ);
    const [, laneBotY] = toPx(g.laneCenterX, this.cfg.launchLane.stopperZ - 2);
    eCtx.strokeStyle = '#9b5cff';
    eCtx.globalAlpha = 0.55;
    eCtx.lineWidth = 2;
    for (let y = laneTopY; y <= laneBotY; y += 4 * px) {
      eCtx.beginPath();
      eCtx.moveTo(laneX - 1.2 * px, y);
      eCtx.lineTo(laneX + 1.2 * px, y);
      eCtx.stroke();
    }
    eCtx.globalAlpha = 1;

    const map = new THREE.CanvasTexture(baseCv);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;

    const emissiveMap = new THREE.CanvasTexture(emisCv);
    emissiveMap.colorSpace = THREE.NoColorSpace;
    emissiveMap.anisotropy = 4;

    const roughnessMap = new THREE.CanvasTexture(roughCv);
    roughnessMap.colorSpace = THREE.NoColorSpace;
    roughnessMap.anisotropy = 4;

    return { map, emissiveMap, roughnessMap };
  }

  private makeChevronGeometry(w: number, h: number): THREE.ShapeGeometry {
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

  private edges(geo: THREE.BufferGeometry, mat: THREE.LineBasicMaterial, threshold = 30): THREE.LineSegments {
    return new THREE.LineSegments(new THREE.EdgesGeometry(geo, threshold), mat);
  }

  private wallMesh(w: WallSegment, mat: THREE.Material): THREE.Mesh {
    const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
    const m = new THREE.Mesh(new THREE.BoxGeometry(len, w.height, w.thickness), mat);
    m.position.set((w.a[0] + w.b[0]) / 2, w.height / 2, (w.a[1] + w.b[1]) / 2);
    m.rotation.y = segmentYaw(w.a, w.b);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  }

  private prism(points: readonly (readonly [number, number])[], height: number, mat: THREE.Material): THREE.Mesh {
    const vs: THREE.Vector3[] = [];
    for (const p of points) vs.push(new THREE.Vector3(p[0], 0, p[1]), new THREE.Vector3(p[0], height, p[1]));
    const m = new THREE.Mesh(new ConvexGeometry(vs), mat);
    m.castShadow = true;
    return m;
  }

  private floorStrip(a: readonly [number, number], b: readonly [number, number], width: number, color: number): THREE.Mesh {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(len, width), new THREE.MeshBasicMaterial({ color }));
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = segmentYaw(a, b);
    m.position.set((a[0] + b[0]) / 2, 0.03, (a[1] + b[1]) / 2);
    return m;
  }

  private spawnBurst(x: number, y: number, z: number, colorHex: number, count: number): void {
    if (this.prefersReducedMotion) return;
    for (let i = 0; i < count; i++) {
      const slot = this.sparks[this.sparkCursor];
      this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;
      const angle = (i / count) * Math.PI * 2 + (this.time * 13.7 + i) % 1;
      const spd = 22 + ((i * 7) % 18);
      slot.active = true;
      slot.life = 0;
      slot.maxLife = 0.26 + ((i * 3) % 5) * 0.03;
      slot.x = x;
      slot.y = y;
      slot.z = z;
      slot.vx = Math.cos(angle) * spd;
      slot.vy = 14 + (i % 4) * 5;
      slot.vz = Math.sin(angle) * spd;
      slot.color.setHex(colorHex);
    }
  }

  private spawnRing(x: number, y: number, z: number, colorHex: number, maxScale: number): void {
    if (this.prefersReducedMotion) return;
    const slot = this.rings[this.ringCursor];
    this.ringCursor = (this.ringCursor + 1) % MAX_RINGS;
    slot.active = true;
    slot.life = 0;
    slot.maxLife = 0.28;
    slot.maxScale = maxScale;
    slot.mat.color.setHex(colorHex);
    slot.mat.opacity = 0.85;
    slot.mesh.position.set(x, y, z);
    slot.mesh.scale.setScalar(1);
    slot.mesh.visible = true;
  }

  private spawnLight(x: number, y: number, z: number, colorHex: number, peak = 52, maxLife = 0.22): void {
    if (this.prefersReducedMotion) return;
    const slot = this.impactLights[this.lightCursor];
    this.lightCursor = (this.lightCursor + 1) % MAX_IMPACT_LIGHTS;
    slot.active = true;
    slot.life = 0;
    slot.maxLife = maxLife;
    slot.peak = peak;
    slot.light.position.set(x, y, z);
    slot.light.color.setHex(colorHex);
    slot.light.intensity = peak;
  }

  /** 遊戲事件 → 閃燈與撞擊特效 */
  onEvent(e: GameEvent): void {
    const g = this.game.sim.geom;
    if (e.type === 'bumper') {
      this.bumperFlash[e.index] = 0.14;
      this.bumperBounce[e.index] = 0.11;
      const bp = g.bumpers[e.index];
      if (bp) {
        this.spawnBurst(bp.x, bp.height * 0.75, bp.z, C.outer, 10);
        this.spawnRing(bp.x, 0.12, bp.z, C.bumperRing, bp.radius * 2.2);
        this.spawnLight(bp.x, bp.height + 1.5, bp.z, C.bumperRing, 60, 0.2);
      }
    } else if (e.type === 'target') {
      this.targetFlash[e.index] = 0.25;
      const t = g.targets[e.index];
      if (t) {
        this.spawnBurst(t.x, t.height * 0.6, t.z, C.targetLit, 9);
        this.spawnRing(t.x, 0.12, t.z, C.targetLit, 3.2);
        this.spawnLight(t.x, t.height + 1.2, t.z, C.targetLit, 55, 0.22);
      }
    } else if (e.type === 'ramp') {
      const i = g.ramps.findIndex((r) => r.id === e.ramp);
      if (i >= 0) {
        this.rampFlash[i] = 0.6;
        const r = g.ramps[i];
        const color = i === 0 ? C.rampLeft : C.rampRight;
        const ex = r.samples[r.exit.index];
        this.spawnBurst(ex.x, ex.y + 1, ex.z, color, 14);
        this.spawnRing(ex.x, ex.y + 0.15, ex.z, color, 4.2);
        this.spawnLight(ex.x, ex.y + 2, ex.z, color, 65, 0.28);
      }
    } else if (e.type === 'skillShot') {
      const sg = g.skillGate;
      const sx = (sg.a[0] + sg.b[0]) / 2;
      const sz = (sg.a[1] + sg.b[1]) / 2;
      this.spawnBurst(sx, 1.5, sz, C.skill, 14);
      this.spawnRing(sx, 0.12, sz, C.skill, 4.5);
      this.spawnLight(sx, 2.5, sz, C.skill, 65, 0.28);
    } else if (e.type === 'drain') {
      this.drainFlash = 0.5;
    } else if (e.type === 'spinner') {
      this.spinnerFlash = 0.3;
      const sp = this.cfg.spinner;
      const sx = (sp.x0 + sp.x1) / 2;
      this.spawnBurst(sx, 1.6, sp.z, C.spinner, 8);
      this.spawnLight(sx, 2.5, sp.z, C.spinner, 44, 0.18);
    }
  }

  get prefersReducedMotion(): boolean {
    return this.reducedMotionOverride ?? this.reducedMotion;
  }

  setReducedMotionOverride(v: boolean | null): void {
    this.reducedMotionOverride = v;
  }

  setBloom(on: boolean): void {
    this.bloomEnabled = on;
  }

  resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w / 2, h / 2);
    this.camera.aspect = w / h;
    this.fitCamera(h);
  }

  /**
   * 自動取景：鏡頭方向固定（config.camera），只調整距離與平移，
   * 讓桌面外框八個角都落在畫面內（上方扣掉分數列），並置中。直向手機也看得到整張桌面。
   */
  private fitCamera(h: number): void {
    const base = this.cfg.camera;
    const look = new THREE.Vector3(...base.lookAt);
    const dir = new THREE.Vector3(...base.position).sub(look).normalize();
    const baseDist = new THREE.Vector3(...base.position).distanceTo(look);
    const margin = 0.03;
    const topNdc = 1 - margin - (2 * this.topReservePx) / h;
    const botNdc = -1 + margin + (2 * this.bottomReservePx) / h;
    const side = 1 - margin;
    this.table.updateMatrixWorld(true);
    const pts = this.bounds.map((p) => p.clone().applyMatrix4(this.table.matrixWorld));
    const v = new THREE.Vector3();
    const place = (d: number, shift: THREE.Vector3) => {
      this.camera.position.copy(look).addScaledVector(dir, d).add(shift);
      this.camera.lookAt(look.clone().add(shift));
      this.camera.updateMatrixWorld(true);
      this.camera.updateProjectionMatrix();
    };
    const ndcBox = () => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of pts) {
        v.copy(p).project(this.camera);
        x0 = Math.min(x0, v.x);
        x1 = Math.max(x1, v.x);
        y0 = Math.min(y0, v.y);
        y1 = Math.max(y1, v.y);
      }
      return { x0, x1, y0, y1 };
    };
    const shift = new THREE.Vector3();
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    let d = baseDist;
    for (let iter = 0; iter < 3; iter++) {
      // 距離：二分搜尋到剛好放得下（寬、高兩個方向的可用範圍）
      let lo = baseDist * 0.5;
      let hi = baseDist * 6;
      for (let k = 0; k < 30; k++) {
        const mid = (lo + hi) / 2;
        place(mid, shift);
        const b = ndcBox();
        const fits = b.x1 - b.x0 <= 2 * side && b.y1 - b.y0 <= topNdc - botNdc;
        if (fits) hi = mid;
        else lo = mid;
      }
      d = hi;
      place(d, shift);
      // 平移：把外框的螢幕框移到可用區域中央
      const b = ndcBox();
      const cx = (b.x0 + b.x1) / 2;
      const cy = (b.y0 + b.y1) / 2 - (topNdc + botNdc) / 2;
      right.setFromMatrixColumn(this.camera.matrixWorld, 0);
      up.setFromMatrixColumn(this.camera.matrixWorld, 1);
      const halfH = Math.tan(deg(this.camera.fov) / 2) * d;
      const halfW = halfH * this.camera.aspect;
      shift.addScaledVector(right, cx * halfW).addScaledVector(up, cy * halfH);
    }
    place(d, shift);
  }

  /** 桌面外框在螢幕上的像素範圍（測試用：手機直向要整張放得下） */
  tableScreenRect(): ScreenRect {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.table.updateMatrixWorld(true);
    const r = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    const v = new THREE.Vector3();
    for (const p of this.bounds) {
      v.copy(p).applyMatrix4(this.table.matrixWorld).project(this.camera);
      const x = ((v.x + 1) / 2) * w;
      const y = ((1 - v.y) / 2) * h;
      r.left = Math.min(r.left, x);
      r.right = Math.max(r.right, x);
      r.top = Math.min(r.top, y);
      r.bottom = Math.max(r.bottom, y);
    }
    return r;
  }

  render(frameDt: number, alpha = 1): void {
    if (this.contextLost) return;
    const sim = this.game.sim;
    const rules = this.game.rules;
    const reduce = this.prefersReducedMotion;
    const interp = frameDt > 0 && alpha < 1;
    this.time += frameDt;

    this.aliveIds.clear();
    for (const b of sim.balls) {
      this.aliveIds.add(b.id);
      let m = this.balls.get(b.id);
      if (!m) {
        m = new THREE.Mesh(this.ballGeo, this.ballMat);
        m.castShadow = true;
        this.table.add(m);
        this.balls.set(b.id, m);
      }
      const p = b.body.translation();
      const q = b.body.rotation();
      if (interp) {
        const dx = p.x - b.renderPrevPos.x;
        const dy = p.y - b.renderPrevPos.y;
        const dz = p.z - b.renderPrevPos.z;
        if (dx * dx + dy * dy + dz * dz < 100) {
          m.position.set(b.renderPrevPos.x + dx * alpha, b.renderPrevPos.y + dy * alpha, b.renderPrevPos.z + dz * alpha);
        } else {
          m.position.set(p.x, p.y, p.z);
        }
      } else {
        m.position.set(p.x, p.y, p.z);
      }
      m.quaternion.set(q.x, q.y, q.z, q.w);

      if (!reduce && frameDt > 0) {
        let tr = this.ballTrails.get(b.id);
        if (!tr) {
          tr = { pts: new Float32Array(TRAIL_LEN * 3), head: 0, count: 0, lastX: p.x, lastY: p.y, lastZ: p.z };
          this.ballTrails.set(b.id, tr);
        }
        const distSq = (p.x - tr.lastX) ** 2 + (p.y - tr.lastY) ** 2 + (p.z - tr.lastZ) ** 2;
        if (distSq >= 0.35 || tr.count === 0) {
          tr.head = (tr.head + 1) % TRAIL_LEN;
          const off = tr.head * 3;
          tr.pts[off] = p.x;
          tr.pts[off + 1] = p.y;
          tr.pts[off + 2] = p.z;
          tr.count = Math.min(TRAIL_LEN, tr.count + 1);
          tr.lastX = p.x;
          tr.lastY = p.y;
          tr.lastZ = p.z;
        }
      }
    }
    for (const [id, m] of this.balls) {
      if (!this.aliveIds.has(id)) {
        this.table.remove(m);
        this.balls.delete(id);
        this.ballTrails.delete(id);
      }
    }

    // 鋼珠光軌 InstancedMesh 更新
    if (reduce) {
      this.trailMesh.count = 0;
    } else {
      let ti = 0;
      const trailHex = rules.wizardActive ? C.wizard : rules.multiball ? C.targetLit : C.outer;
      for (const b of sim.balls) {
        const tr = this.ballTrails.get(b.id);
        if (!tr || tr.count < 2) continue;
        for (let k = 1; k < tr.count && ti < MAX_TRAIL_BALLS * TRAIL_LEN; k++) {
          const idx = (tr.head - k + TRAIL_LEN) % TRAIL_LEN;
          const off = idx * 3;
          const alpha = 1 - k / TRAIL_LEN;
          this.tmpPos.set(tr.pts[off], tr.pts[off + 1], tr.pts[off + 2]);
          this.tmpQuat.identity();
          this.tmpScale.setScalar(alpha * 0.9);
          this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.trailMesh.setMatrixAt(ti, this.tmpMatrix);
          this.tmpColor.setHex(trailHex).multiplyScalar(alpha * 0.65);
          this.trailMesh.setColorAt(ti, this.tmpColor);
          ti++;
        }
      }
      this.trailMesh.count = ti;
      if (ti > 0) {
        this.trailMesh.instanceMatrix.needsUpdate = true;
        if (this.trailMesh.instanceColor) this.trailMesh.instanceColor.needsUpdate = true;
      }
    }

    // 火花與波紋更新
    if (reduce) {
      this.sparkMesh.count = 0;
      for (const r of this.rings) {
        r.active = false;
        r.mesh.visible = false;
      }
    } else {
      let si = 0;
      for (const s of this.sparks) {
        if (!s.active) continue;
        s.life += frameDt;
        if (s.life >= s.maxLife) {
          s.active = false;
          continue;
        }
        s.vy -= 95 * frameDt;
        s.x += s.vx * frameDt;
        s.y = Math.max(0.15, s.y + s.vy * frameDt);
        s.z += s.vz * frameDt;
        const fade = 1 - s.life / s.maxLife;
        this.tmpPos.set(s.x, s.y, s.z);
        this.tmpDir.set(s.vx, s.vy, s.vz).normalize();
        this.tmpQuat.setFromUnitVectors(this.tmpUp, this.tmpDir);
        this.tmpScale.set(fade, fade, 0.5 + fade);
        this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.sparkMesh.setMatrixAt(si, this.tmpMatrix);
        this.tmpColor.copy(s.color).multiplyScalar(fade * 1.4);
        this.sparkMesh.setColorAt(si, this.tmpColor);
        si++;
      }
      this.sparkMesh.count = si;
      if (si > 0) {
        this.sparkMesh.instanceMatrix.needsUpdate = true;
        if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
      }
      for (const r of this.rings) {
        if (!r.active) continue;
        r.life += frameDt;
        if (r.life >= r.maxLife) {
          r.active = false;
          r.mesh.visible = false;
          continue;
        }
        const t = r.life / r.maxLife;
        r.mesh.scale.setScalar(1 + (r.maxScale - 1) * t);
        r.mat.opacity = 0.85 * (1 - t);
      }
    }

    for (let i = 0; i < 2; i++) {
      const ang = interp
        ? sim.prevFlipperAngles[i] + (sim.flipperAngles[i] - sim.prevFlipperAngles[i]) * alpha
        : sim.flipperAngles[i];
      this.flippers[i].rotation.y = -ang;
      this.flipperGlow[i].color.setHex(sim.flipperPressed[i] ? 0xffffff : C.flipperGlow);
    }
    this.gate.visible = sim.phys.gateEnabled;

    const pulse = reduce ? 0.5 : 0.5 + 0.5 * Math.sin(this.time * 4);
    this.bumperRings.forEach((mat, i) => {
      this.bumperFlash[i] = Math.max(0, this.bumperFlash[i] - frameDt);
      mat.color.setHex(!reduce && this.bumperFlash[i] > 0 ? C.bumperHit : C.bumperRing);
      this.bumperBounce[i] = Math.max(0, this.bumperBounce[i] - frameDt);
      const bScale = !reduce && this.bumperBounce[i] > 0 ? 1 + 0.14 * Math.sin((this.bumperBounce[i] / 0.11) * Math.PI) : 1;
      this.bumperGroups[i].scale.set(bScale, 1, bScale);
    });
    this.targetMats.forEach((mat, i) => {
      this.targetFlash[i] = Math.max(0, this.targetFlash[i] - frameDt);
      const lit = rules.lights[i];
      if (!reduce && this.targetFlash[i] > 0) {
        mat.color.setHex(C.targetHit);
        mat.emissive.setHex(C.targetHit);
        mat.emissiveIntensity = 2;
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
    this.rampMats.forEach((mat, i) => {
      this.rampFlash[i] = Math.max(0, this.rampFlash[i] - frameDt);
      const f = this.rampFlash[i] / 0.6;
      const em = 0.12 + (reduce ? 0.25 : 0.9) * f;
      mat.emissiveIntensity = em;
      this.rampEdges[i].opacity = 0.9;
      // 三燈全亮：右坡脈動（打右坡啟動雙球）；鎖球燈亮：左環形高架脈動（打左邊鎖球）
      if (i === 1 && rules.allLit && !rules.multiball) mat.emissiveIntensity = Math.max(mat.emissiveIntensity, 0.2 + 0.5 * pulse);
      if (i === 0 && rules.lockLit && !rules.multiball) mat.emissiveIntensity = Math.max(mat.emissiveIntensity, 0.2 + 0.5 * pulse);
      this.rampTubeMats[i].emissiveIntensity = 0.8 + mat.emissiveIntensity * 1.4;
    });

    // 動態撞擊點光源衰減
    for (const s of this.impactLights) {
      if (!s.active) continue;
      if (reduce) {
        s.active = false;
        s.light.intensity = 0;
        continue;
      }
      s.life += frameDt;
      if (s.life >= s.maxLife) {
        s.active = false;
        s.light.intensity = 0;
      } else {
        s.light.intensity = s.peak * (1 - s.life / s.maxLife);
      }
    }

    // 地面導引箭頭追逐脈衝
    const lockActive = rules.lockLit && !rules.multiball;
    const mbActive = rules.allLit && !rules.multiball;
    for (let i = 0; i < this.leftArrowMats.length; i++) {
      const wave = reduce ? 0.9 : 0.5 + 0.5 * Math.max(0, Math.sin(this.time * 8 - i * 1.3));
      this.leftArrowMats[i].opacity = lockActive ? wave : 0.32;
    }
    for (let i = 0; i < this.rightArrowMats.length; i++) {
      const wave = reduce ? 0.9 : 0.5 + 0.5 * Math.max(0, Math.sin(this.time * 8 - i * 1.3));
      this.rightArrowMats[i].opacity = mbActive ? wave : 0.32;
    }
    const skillReady = sim.balls.some((b) => b.phase === 'ready' || b.skillArmed);
    this.skillArrowMat.opacity = skillReady ? (reduce ? 0.9 : 0.5 + 0.5 * pulse) : 0.25;

    // 轉輪：轉片角度跟著模擬的累計圈數；剛轉時發亮
    this.spinnerFlap.rotation.x = sim.spinnerTurns * Math.PI * 2;
    this.spinnerFlash = Math.max(0, this.spinnerFlash - frameDt);
    this.spinnerMat.emissiveIntensity =
      0.35 + Math.min(1.5, Math.abs(sim.spinnerRate) * 0.15) + this.spinnerFlash * (reduce ? 0.5 : 2);

    // 重力風暴：格線改成洋紅色脈動＋外框霓虹變色＋專屬穹頂光＋加速星場
    if (rules.wizardActive) {
      this.floorMat.emissive.setHex(C.wizard);
      this.floorMat.emissiveIntensity = reduce ? 0.7 : 0.5 + 0.6 * pulse;
      this.outerTrimMat.color.setHex(C.wizard);
      this.wizardLight.intensity = reduce ? 18 : 24 + 14 * pulse;
      this.nebulaMat.opacity = reduce ? 0.85 : 0.85 + 0.12 * pulse;
    } else {
      this.floorMat.emissive.setHex(0xffffff);
      this.floorMat.emissiveIntensity = 0.95;
      this.outerTrimMat.color.setHex(C.outer);
      this.wizardLight.intensity = 0;
      this.nebulaMat.opacity = 0.78;
    }
    this.drainFlash = Math.max(0, this.drainFlash - frameDt);
    // 平常很暗，只在落球時閃一下（drainFlash 0.5 秒內衰減）
    this.drainGlow.opacity = 0.1 + this.drainFlash * (reduce ? 0.25 : 1);

    // 搖檯：桌面群組依搖的方向短暫晃一下（純視覺，物理不動）
    const nd = this.cfg.nudge;
    const since = sim.time - sim.lastNudgeAt;
    if (!reduce && since >= 0 && since < nd.shakeSeconds) {
      const k = Math.sin((since / nd.shakeSeconds) * Math.PI) * nd.shakeCm;
      const [dx, dz] = sim.lastNudgeDir;
      const len = Math.hypot(dx, dz) || 1;
      this.table.position.set((dx / len) * k, 0, (dz / len) * k);
    } else this.table.position.set(0, 0, 0);

    const lane = this.cfg.launchLane;
    const pull = sim.charge * this.cfg.plunger.pullbackVisual;
    this.plunger.position.z = lane.stopperZ + 2 + pull;
    this.plungerTipMat.emissiveIntensity = sim.charge * 1.5;
    const springScaleZ = Math.max(0.35, 1 - sim.charge * 0.58);
    this.plungerSpring.scale.z = springScaleZ;
    this.plungerSpring.position.z = this.plungerSpringZ0 - pull * 0.15;
    this.skillZoneLedMat.opacity = sim.charge >= this.sweetMin && sim.charge <= this.sweetMax && sim.charge > 0 ? 1 : 0.45;

    if (!reduce) this.stars.rotation.y += frameDt * (rules.wizardActive ? 0.045 : 0.004);

    this.debugLines.visible = this.showColliders;
    if (this.showColliders) {
      const { vertices, colors } = sim.phys.debugLines();
      const geo = this.debugLines.geometry;
      geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 4));
      geo.computeBoundingSphere();
    }

    if (this.bloomEnabled) this.composer.render(frameDt);
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    for (const fn of this.detachFns) fn();
    this.detachFns.length = 0;
    const disposedMaterials = new Set<THREE.Material>();
    const disposedGeos = new Set<THREE.BufferGeometry>();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
        disposedGeos.add(mesh.geometry);
        mesh.geometry.dispose();
      }
      const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const m of mats) {
        if (disposedMaterials.has(m)) continue;
        disposedMaterials.add(m);
        const std = m as THREE.MeshStandardMaterial;
        std.map?.dispose();
        std.emissiveMap?.dispose();
        std.roughnessMap?.dispose();
        m.dispose();
      }
    });
    if (!disposedGeos.has(this.ballGeo)) this.ballGeo.dispose();
    if (!disposedMaterials.has(this.ballMat)) this.ballMat.dispose();
    this.envRT.dispose();
    this.composerRT.dispose();
    this.bloom.dispose();
    for (const pass of this.composer.passes) {
      const disposable = pass as { dispose?: () => void };
      if (disposable !== this.bloom && typeof disposable.dispose === 'function') disposable.dispose();
    }
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
