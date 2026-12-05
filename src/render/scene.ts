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
import { flipperHullPoints, segmentYaw, type WallKind, type WallSegment } from '../tableGeometry';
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

export class TableRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly table = new THREE.Group();
  private readonly container: HTMLElement;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  bloomEnabled = true;
  private readonly ballGeo: THREE.SphereGeometry;
  private readonly ballMat: THREE.MeshStandardMaterial;
  private readonly envRT: THREE.WebGLRenderTarget;
  private readonly balls = new Map<number, THREE.Mesh>();
  private readonly aliveIds = new Set<number>();
  private readonly flippers: THREE.Mesh[] = [];
  private readonly flipperGlow: THREE.LineBasicMaterial[] = [];
  private readonly gate: THREE.Object3D;
  private readonly bumperRings: THREE.MeshBasicMaterial[] = [];
  private readonly bumperFlash: number[] = [];
  private readonly targetMats: THREE.MeshStandardMaterial[] = [];
  private readonly targetFlash: number[] = [];
  private readonly rampMats: THREE.MeshStandardMaterial[] = [];
  private readonly rampEdges: THREE.LineBasicMaterial[] = [];
  private readonly rampFlash: number[] = [];
  private readonly drainGlow: THREE.MeshBasicMaterial;
  private drainFlash = 0;
  private readonly stars: THREE.Points;
  private readonly plunger: THREE.Mesh;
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

    // 星空背景
    this.stars = this.makeStars(mobile ? 900 : 1800);
    this.scene.add(this.stars);

    this.table.rotation.x = deg(cfg.table.slopeDeg);
    this.scene.add(this.table);

    const wt = cfg.table.wallThickness;
    const W = g.halfW * 2 + wt * 2;
    const L = g.halfL * 2 + wt * 2;
    for (const x of [-g.halfW - wt, g.halfW + wt])
      for (const z of [-g.halfL - wt, g.halfL + wt])
        for (const y of [-1, cfg.table.outerWallHeight]) this.bounds.push(new THREE.Vector3(x, y, z));

    // 桌面：深藍＋霓虹格線（程式產生的貼圖）
    this.floorMat = new THREE.MeshStandardMaterial({
        color: C.floor,
        roughness: 0.75,
        metalness: 0.2,
        map: this.gridTexture(W, L),
        emissiveMap: this.gridTexture(W, L, true),
        emissive: new THREE.Color(C.grid),
        emissiveIntensity: 0.9,
      });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(W, 1, L), this.floorMat);
    floor.position.y = -0.5;
    floor.receiveShadow = true;
    this.table.add(floor);

    // 落球口：紅色發光帶
    const drainW = g.playfieldRightX + g.halfW;
    const drainL = g.halfL - cfg.drain.lineZ;
    this.drainGlow = new THREE.MeshBasicMaterial({ color: C.drain, transparent: true, opacity: 0.1 });
    const drain = new THREE.Mesh(new THREE.PlaneGeometry(drainW, drainL), this.drainGlow);
    drain.rotation.x = -Math.PI / 2;
    drain.position.set((-g.halfW + g.playfieldRightX) / 2, 0.02, cfg.drain.lineZ + drainL / 2);
    this.table.add(drain);

    // 牆：暗色牆體＋頂緣霓虹線
    const bodyMat = new THREE.MeshStandardMaterial({ color: C.wallBody, roughness: 0.5, metalness: 0.4 });
    const glowOf = (k: WallKind) =>
      k === 'outer' || k === 'arc' ? C.outer : k === 'guide' ? C.guide : k === 'skill' ? C.skill : k === 'gate' ? C.gate : C.lane;
    const glowMats = new Map<number, THREE.LineBasicMaterial>();
    const glowMat = (c: number) => {
      let m = glowMats.get(c);
      if (!m) glowMats.set(c, (m = new THREE.LineBasicMaterial({ color: c })));
      return m;
    };
    // 每段牆只畫一條頂緣發光線（圓角由多段組成，連起來就是平順的弧線）
    const glowPts = new Map<number, number[]>();
    for (const w of g.walls) {
      this.table.add(this.wallMesh(w, bodyMat));
      const c = glowOf(w.kind);
      const arr = glowPts.get(c) ?? [];
      arr.push(w.a[0], w.height + 0.02, w.a[1], w.b[0], w.height + 0.02, w.b[1]);
      glowPts.set(c, arr);
    }
    for (const [c, arr] of glowPts) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      this.table.add(new THREE.LineSegments(geo, glowMat(c)));
    }
    const gateMat = new THREE.MeshStandardMaterial({ color: C.gate, emissive: C.gate, emissiveIntensity: 0.6, transparent: true, opacity: 0.7 });
    this.gate = this.wallMesh(g.gate, gateMat);
    this.table.add(this.gate);

    // 彈跳柱：暗色柱身＋頂部發光環（命中時閃白）
    for (const b of g.bumpers) {
      const body = new THREE.Mesh(
        new THREE.CylinderGeometry(b.radius, b.radius * 1.05, b.height, 32),
        new THREE.MeshStandardMaterial({ color: C.bumperBody, roughness: 0.3, metalness: 0.6 }),
      );
      body.position.set(b.x, b.height / 2, b.z);
      body.castShadow = true;
      this.table.add(body);
      const ringMat = new THREE.MeshBasicMaterial({ color: C.bumperRing });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(b.radius * 0.85, 0.22, 10, 40), ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(b.x, b.height + 0.05, b.z);
      this.table.add(ring);
      const skirt = new THREE.Mesh(new THREE.TorusGeometry(b.radius * 1.02, 0.12, 8, 40), ringMat);
      skirt.rotation.x = Math.PI / 2;
      skirt.position.set(b.x, 0.3, b.z);
      this.table.add(skirt);
      this.bumperRings.push(ringMat);
      this.bumperFlash.push(0);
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

    // 技巧路線判定線、雙球側道放球點（地面發光標示）
    const sg = g.skillGate;
    this.table.add(this.floorStrip(sg.a, sg.b, 0.5, C.skill));
    const rel = cfg.rules.multiballRelease;
    const relMark = new THREE.Mesh(
      new THREE.RingGeometry(cfg.ball.radius + 0.2, cfg.ball.radius + 0.6, 24),
      new THREE.MeshBasicMaterial({ color: C.release }),
    );
    relMark.rotation.x = -Math.PI / 2;
    relMark.position.set(rel[0], 0.03, rel[1]);
    this.table.add(relMark);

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

    // 柱塞（純畫面）
    const lane = cfg.launchLane;
    this.plunger = new THREE.Mesh(
      new THREE.BoxGeometry(lane.innerWidth * 0.6, 1.6, 4),
      new THREE.MeshStandardMaterial({ color: C.plunger, emissive: C.gate, emissiveIntensity: 0 }),
    );
    this.plunger.position.set(g.laneCenterX, 0.8, lane.stopperZ + 2);
    this.table.add(this.plunger);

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
    const envScene = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(envScene, 0.04);
    envScene.dispose();
    pmrem.dispose();
    this.ballGeo = new THREE.SphereGeometry(cfg.ball.radius, 32, 16);
    // 亮度壓在光暈門檻附近：只留一圈細亮邊，不要整顆變成白色光團（看不清球的位置）
    this.ballMat = new THREE.MeshStandardMaterial({
      color: 0xaab2c8,
      metalness: 1,
      roughness: 0.3,
      envMap: this.envRT.texture,
      envMapIntensity: 0.5,
    });

    // 碰撞體除錯線
    this.debugLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    this.debugLines.renderOrder = 10;
    this.debugLines.visible = false;
    this.table.add(this.debugLines);

    // 後製：Bloom 讓霓虹線發光
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.85, 0.45, 0.55);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.resize();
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

  /** 霓虹格線貼圖；emissive = 只有線（給發光用） */
  private gridTexture(w: number, l: number, emissive = false): THREE.CanvasTexture {
    const px = 8; // 每公分像素
    const cv = document.createElement('canvas');
    cv.width = Math.round(w * px);
    cv.height = Math.round(l * px);
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = emissive ? '#000' : '#ffffff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.strokeStyle = emissive ? '#6f86ff' : '#c8d0ff';
    ctx.globalAlpha = emissive ? 0.55 : 0.25;
    ctx.lineWidth = 1.5;
    const step = 4 * px;
    for (let x = 0; x <= cv.width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, cv.height);
      ctx.stroke();
    }
    for (let y = 0; y <= cv.height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(cv.width, y);
      ctx.stroke();
    }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = emissive ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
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

  /** 遊戲事件 → 閃燈 */
  onEvent(e: GameEvent): void {
    if (e.type === 'bumper') this.bumperFlash[e.index] = 0.14;
    else if (e.type === 'target') this.targetFlash[e.index] = 0.25;
    else if (e.type === 'ramp') {
      const i = this.game.sim.geom.ramps.findIndex((r) => r.id === e.ramp);
      if (i >= 0) this.rampFlash[i] = 0.6;
    } else if (e.type === 'drain') this.drainFlash = 0.5;
    else if (e.type === 'spinner') this.spinnerFlash = 0.3;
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

  render(frameDt: number): void {
    if (this.contextLost) return;
    const sim = this.game.sim;
    const rules = this.game.rules;
    const reduce = this.prefersReducedMotion;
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
      m.position.set(p.x, p.y, p.z);
      m.quaternion.set(q.x, q.y, q.z, q.w);
    }
    for (const [id, m] of this.balls) {
      if (!this.aliveIds.has(id)) {
        this.table.remove(m);
        this.balls.delete(id);
      }
    }

    for (let i = 0; i < 2; i++) {
      this.flippers[i].rotation.y = -sim.flipperAngles[i];
      this.flipperGlow[i].color.setHex(sim.flipperPressed[i] ? 0xffffff : C.flipperGlow);
    }
    this.gate.visible = sim.phys.gateEnabled;

    const pulse = reduce ? 0.5 : 0.5 + 0.5 * Math.sin(this.time * 4);
    this.bumperRings.forEach((mat, i) => {
      this.bumperFlash[i] = Math.max(0, this.bumperFlash[i] - frameDt);
      mat.color.setHex(!reduce && this.bumperFlash[i] > 0 ? C.bumperHit : C.bumperRing);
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
      mat.emissiveIntensity = 0.12 + (reduce ? 0.25 : 0.9) * f;
      this.rampEdges[i].opacity = 0.9;
      // 三燈全亮：右坡脈動（打右坡啟動雙球）；鎖球燈亮：左環形高架脈動（打左邊鎖球）
      if (i === 1 && rules.allLit && !rules.multiball) mat.emissiveIntensity = Math.max(mat.emissiveIntensity, 0.2 + 0.5 * pulse);
      if (i === 0 && rules.lockLit && !rules.multiball) mat.emissiveIntensity = Math.max(mat.emissiveIntensity, 0.2 + 0.5 * pulse);
    });

    // 轉輪：轉片角度跟著模擬的累計圈數；剛轉時發亮
    this.spinnerFlap.rotation.x = sim.spinnerTurns * Math.PI * 2;
    this.spinnerFlash = Math.max(0, this.spinnerFlash - frameDt);
    this.spinnerMat.emissiveIntensity =
      0.35 + Math.min(1.5, Math.abs(sim.spinnerRate) * 0.15) + this.spinnerFlash * (reduce ? 0.5 : 2);

    // 重力風暴：格線改成洋紅色脈動
    if (rules.wizardActive) {
      this.floorMat.emissive.setHex(C.wizard);
      this.floorMat.emissiveIntensity = reduce ? 0.7 : 0.5 + 0.6 * pulse;
    } else {
      this.floorMat.emissive.setHex(C.grid);
      this.floorMat.emissiveIntensity = 0.9;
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
    this.plunger.position.z = lane.stopperZ + 2 + sim.charge * this.cfg.plunger.pullbackVisual;
    (this.plunger.material as THREE.MeshStandardMaterial).emissiveIntensity = sim.charge * 1.5;

    if (!reduce) this.stars.rotation.y += frameDt * 0.004;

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
        m.dispose();
      }
    });
    if (!disposedGeos.has(this.ballGeo)) this.ballGeo.dispose();
    if (!disposedMaterials.has(this.ballMat)) this.ballMat.dispose();
    this.envRT.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
