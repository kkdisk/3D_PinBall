/**
 * 3D 渲染主協調器：整合場景初始化、WebGL Context 恢復、固定步長內插繪製與 GPU 資源釋放。
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { Game } from '../game/game';
import type { GameEvent } from '../sim/simulation';
import type { TableConfig } from '../tableConfig';
import { deg } from '../tableConfig';
import { computeTableScreenRect, fitCamera, type ScreenRect } from './CameraFitter';
import { C } from './palette';
import { buildPlayfieldTextures, createNebulaTexture } from './PlayfieldTextures';
import { buildTableMeshes, createStars, type TableFlashState, type TableParts, updateTableVisuals } from './TableMeshBuilder';
import { VfxSystem } from './VfxSystem';

export type { ScreenRect };

export interface RendererOptions {
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

export class TableRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly table = new THREE.Group();
  readonly floorMat: THREE.MeshStandardMaterial;

  private readonly container: HTMLElement;
  private readonly composerRT: THREE.WebGLRenderTarget;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly ballGeo: THREE.SphereGeometry;
  private readonly ballMat: THREE.MeshStandardMaterial;
  private envRT: THREE.WebGLRenderTarget;
  private readonly canvasTextures: THREE.CanvasTexture[] = [];
  private readonly parts: TableParts;
  private readonly vfx: VfxSystem;
  private readonly stars: THREE.Points;
  private readonly nebulaMat: THREE.MeshBasicMaterial;
  private readonly debugLines: THREE.LineSegments;
  private readonly balls = new Map<number, THREE.Mesh>();
  private readonly aliveIds = new Set<number>();
  private readonly flashes: TableFlashState;
  private readonly detachFns: (() => void)[] = [];
  private readonly projVec = new THREE.Vector3();

  bloomEnabled = true;
  topReservePx = 0;
  bottomReservePx = 0;
  showColliders = false;
  private time = 0;
  private contextLost = false;
  private reducedMotion = false;
  private reducedMotionOverride: boolean | null = null;

  constructor(
    container: HTMLElement,
    private readonly game: Game,
    private readonly cfg: TableConfig,
    opts: RendererOptions = {},
  ) {
    this.container = container;
    const g = game.sim.geom;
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

    this.scene.add(new THREE.HemisphereLight(0x8090ff, 0x100818, 0.55));
    const sun = new THREE.DirectionalLight(0xc8d4ff, 1.4);
    sun.position.set(-30, 120, 40);
    sun.castShadow = true;
    sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
    const sc = sun.shadow.camera as THREE.OrthographicCamera;
    Object.assign(sc, { left: -70, right: 70, top: 70, bottom: -70, near: 10, far: 300 });
    this.scene.add(sun);

    const nebulaTex = createNebulaTexture();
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

    this.stars = createStars(mobile ? 900 : 1800);
    this.scene.add(this.stars);

    this.table.rotation.x = deg(cfg.table.slopeDeg);
    this.scene.add(this.table);

    const wt = cfg.table.wallThickness;
    const W = g.halfW * 2 + wt * 2;
    const L = g.halfL * 2 + wt * 2;
    const playfieldTex = buildPlayfieldTextures(W, L, g, cfg);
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

    this.parts = buildTableMeshes(this.table, g, cfg, this.floorMat);
    this.flashes = {
      bumperFlash: g.bumpers.map(() => 0),
      bumperBounce: g.bumpers.map(() => 0),
      targetFlash: g.targets.map(() => 0),
      slingshotFlash: g.slingshots.map(() => 0),
      rolloverFlash: g.rollovers.map(() => 0),
      kickbackFlash: g.kickbacks.map(() => 0),
      rampFlash: g.ramps.map(() => 0),
      drainFlash: 0,
      spinnerFlash: 0,
    };

    this.envRT = this.buildEnvRT();
    this.ballGeo = new THREE.SphereGeometry(cfg.ball.radius, 32, 16);
    this.ballMat = new THREE.MeshStandardMaterial({
      color: 0xaab2c8,
      metalness: 1,
      roughness: 0.3,
      envMap: this.envRT.texture,
      envMapIntensity: 0.5,
    });

    this.vfx = new VfxSystem(this.table, g, cfg);

    this.debugLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    this.debugLines.renderOrder = 10;
    this.debugLines.visible = false;
    this.table.add(this.debugLines);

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

  get prefersReducedMotion(): boolean {
    return this.reducedMotionOverride ?? this.reducedMotion;
  }

  setReducedMotionOverride(v: boolean | null): void {
    this.reducedMotionOverride = v;
  }

  setBloom(on: boolean): void {
    this.bloomEnabled = on;
  }

  onEvent(e: GameEvent): void {
    const g = this.game.sim.geom;
    if (e.type === 'bumper') {
      this.flashes.bumperFlash[e.index] = 0.14;
      this.flashes.bumperBounce[e.index] = 0.11;
    } else if (e.type === 'target') {
      this.flashes.targetFlash[e.index] = 0.25;
    } else if (e.type === 'ramp') {
      const i = g.ramps.findIndex((r) => r.id === e.ramp);
      if (i >= 0) this.flashes.rampFlash[i] = 0.6;
    } else if (e.type === 'drain') {
      this.flashes.drainFlash = 0.5;
    } else if (e.type === 'spinner') {
      this.flashes.spinnerFlash = 0.3;
    } else if (e.type === 'slingshot') {
      if (this.flashes.slingshotFlash[e.index] !== undefined) this.flashes.slingshotFlash[e.index] = 0.16;
    } else if (e.type === 'rollover') {
      if (this.flashes.rolloverFlash[e.index] !== undefined) this.flashes.rolloverFlash[e.index] = 0.22;
    } else if (e.type === 'kickback') {
      if (this.flashes.kickbackFlash[e.index] !== undefined) this.flashes.kickbackFlash[e.index] = 0.28;
    }
    this.vfx.onEvent(e, g, this.cfg, this.prefersReducedMotion);
  }

  /** 將桌面區域 3D 座標投影為容器內的螢幕像素座標（零配置複用 Vector3） */
  projectToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.table.updateMatrixWorld();
    this.projVec.set(x, y, z).applyMatrix4(this.table.matrixWorld).project(this.camera);
    const visible = this.projVec.z >= -1 && this.projVec.z <= 1;
    return {
      x: (this.projVec.x * 0.5 + 0.5) * w,
      y: (-this.projVec.y * 0.5 + 0.5) * h,
      visible,
    };
  }

  resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w / 2, h / 2);
    this.camera.aspect = w / h;
    fitCamera(this.camera, this.table, this.parts.bounds, this.cfg, h, this.topReservePx, this.bottomReservePx);
  }

  tableScreenRect(): ScreenRect {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    return computeTableScreenRect(this.camera, this.table, this.parts.bounds, w, h);
  }

  /** 唯讀檢查目前 3D 動態引導燈顏色、透明度與減少動態模式（供測試與除錯） */
  guideVisualSnapshot() {
    return {
      leftRampColor: this.parts.leftArrowMats[0]?.color.getHex() ?? 0,
      leftRampOpacity: this.parts.leftArrowMats.map((m) => m.opacity),
      rightRampColor: this.parts.rightArrowMats[0]?.color.getHex() ?? 0,
      rightRampOpacity: this.parts.rightArrowMats.map((m) => m.opacity),
      targetColors: this.parts.targetArrowMats.map((m) => m.color.getHex()),
      targetOpacities: this.parts.targetArrowMats.map((m) => m.opacity),
      bumperOpacities: this.parts.bumperGuideMats.map((m) => m.opacity),
      spinnerOpacities: this.parts.spinnerArrowMats.map((m) => m.opacity),
      rolloverOpacities: this.parts.rolloverGuideMats.map((m) => m.opacity),
      reducedMotion: this.prefersReducedMotion,
    };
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
      let rx = p.x;
      let ry = p.y;
      let rz = p.z;
      if (interp) {
        const dx = p.x - b.renderPrevPos.x;
        const dy = p.y - b.renderPrevPos.y;
        const dz = p.z - b.renderPrevPos.z;
        if (dx * dx + dy * dy + dz * dz < 100) {
          rx = b.renderPrevPos.x + dx * alpha;
          ry = b.renderPrevPos.y + dy * alpha;
          rz = b.renderPrevPos.z + dz * alpha;
        }
      }
      m.position.set(rx, ry, rz);
      m.quaternion.set(q.x, q.y, q.z, q.w);
      this.vfx.recordTrail(b.id, rx, ry, rz, frameDt, reduce);
    }
    for (const [id, m] of this.balls) {
      if (!this.aliveIds.has(id)) {
        this.table.remove(m);
        this.balls.delete(id);
      }
    }
    this.vfx.pruneTrails(this.aliveIds);

    const pulse = reduce ? 0.5 : 0.5 + 0.5 * Math.sin(this.time * 4);
    this.vfx.update(frameDt, sim, rules, pulse, reduce);
    updateTableVisuals(
      this.parts,
      this.floorMat,
      this.nebulaMat,
      this.table,
      sim,
      rules,
      this.cfg,
      this.time,
      frameDt,
      alpha,
      interp,
      pulse,
      reduce,
      this.flashes,
    );

    if (!reduce) this.stars.rotation.y += frameDt * (rules.wizardActive ? 0.045 : 0.004);

    this.debugLines.visible = this.showColliders;
    if (this.showColliders) this.updateDebugLines(sim.phys.debugLines());

    if (this.bloomEnabled) this.composer.render(frameDt);
    else this.renderer.render(this.scene, this.camera);
  }

  private updateDebugLines(data: { vertices: Float32Array; colors: Float32Array }): void {
    const geo = this.debugLines.geometry;
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
    const colAttr = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (posAttr && posAttr.array.length >= data.vertices.length && colAttr && colAttr.array.length >= data.colors.length) {
      (posAttr.array as Float32Array).set(data.vertices);
      (colAttr.array as Float32Array).set(data.colors);
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
    } else {
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(data.vertices), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(data.colors), 4));
    }
    geo.setDrawRange(0, data.vertices.length / 3);
    geo.computeBoundingSphere();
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
