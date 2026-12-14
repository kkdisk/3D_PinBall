/**
 * 物件池化 VFX 系統：鋼珠光軌、撞擊火花、擴散光環、動態撞擊點光源與重力風暴穹頂光。
 * 熱迴圈中維持零記憶體配置。
 */
import * as THREE from 'three';
import type { GameRules } from '../game/rules';
import type { GameEvent, Simulation } from '../sim/simulation';
import type { TableConfig } from '../tableConfig';
import type { TableGeometry } from '../tableGeometry';
import { C } from './palette';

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

export class VfxSystem {
  private readonly ballTrails = new Map<number, BallTrail>();
  private readonly trailMesh: THREE.InstancedMesh;
  private readonly sparks: SparkSlot[] = [];
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly rings: RingSlot[] = [];
  private readonly impactLights: LightSlot[] = [];
  private readonly wizardLight: THREE.PointLight;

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
  private elapsed = 0;

  constructor(table: THREE.Group, g: TableGeometry, cfg: TableConfig) {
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
    table.add(this.trailMesh);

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
    table.add(this.sparkMesh);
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
      table.add(mesh);
      this.rings.push({ mesh, mat, active: false, life: 0, maxLife: 0.28, maxScale: 4 });
    }

    for (let i = 0; i < MAX_IMPACT_LIGHTS; i++) {
      const light = new THREE.PointLight(C.outer, 0, 38, 1.5);
      light.castShadow = false;
      table.add(light);
      this.impactLights.push({ light, active: false, life: 0, maxLife: 0.22, peak: 52 });
    }
    this.wizardLight = new THREE.PointLight(C.wizard, 0, 150, 1.2);
    this.wizardLight.castShadow = false;
    this.wizardLight.position.set(g.centerX, 26, -8);
    table.add(this.wizardLight);
  }

  /** 以內插後的球心座標記錄光軌，維持高更新率螢幕的相位一致 */
  recordTrail(ballId: number, x: number, y: number, z: number, frameDt: number, reduce: boolean): void {
    if (reduce || frameDt <= 0) return;
    let tr = this.ballTrails.get(ballId);
    if (!tr) {
      tr = { pts: new Float32Array(TRAIL_LEN * 3), head: 0, count: 0, lastX: x, lastY: y, lastZ: z };
      this.ballTrails.set(ballId, tr);
    }
    const distSq = (x - tr.lastX) ** 2 + (y - tr.lastY) ** 2 + (z - tr.lastZ) ** 2;
    if (distSq >= 0.35 || tr.count === 0) {
      tr.head = (tr.head + 1) % TRAIL_LEN;
      const off = tr.head * 3;
      tr.pts[off] = x;
      tr.pts[off + 1] = y;
      tr.pts[off + 2] = z;
      tr.count = Math.min(TRAIL_LEN, tr.count + 1);
      tr.lastX = x;
      tr.lastY = y;
      tr.lastZ = z;
    }
  }

  pruneTrails(aliveIds: Set<number>): void {
    for (const id of this.ballTrails.keys()) {
      if (!aliveIds.has(id)) this.ballTrails.delete(id);
    }
  }

  onEvent(e: GameEvent, g: TableGeometry, cfg: TableConfig, reduce: boolean): void {
    if (reduce) return;
    if (e.type === 'bumper') {
      const bp = g.bumpers[e.index];
      if (bp) {
        this.spawnBurst(bp.x, bp.height * 0.75, bp.z, C.outer, 10);
        this.spawnRing(bp.x, 0.12, bp.z, C.bumperRing, bp.radius * 2.2);
        this.spawnLight(bp.x, bp.height + 1.5, bp.z, C.bumperRing, 60, 0.2);
      }
    } else if (e.type === 'target') {
      const t = g.targets[e.index];
      if (t) {
        this.spawnBurst(t.x, t.height * 0.6, t.z, C.targetLit, 9);
        this.spawnRing(t.x, 0.12, t.z, C.targetLit, 3.2);
        this.spawnLight(t.x, t.height + 1.2, t.z, C.targetLit, 55, 0.22);
      }
    } else if (e.type === 'ramp') {
      const i = g.ramps.findIndex((r) => r.id === e.ramp);
      if (i >= 0) {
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
    } else if (e.type === 'spinner') {
      const sp = cfg.spinner;
      const sx = (sp.x0 + sp.x1) / 2;
      this.spawnBurst(sx, 1.6, sp.z, C.spinner, 8);
      this.spawnLight(sx, 2.5, sp.z, C.spinner, 44, 0.18);
    } else if (e.type === 'slingshot') {
      const sl = g.slingshots[e.index];
      if (sl) {
        const sx = (sl.kickA[0] + sl.kickB[0]) / 2 + sl.nx * 0.6;
        const sz = (sl.kickA[1] + sl.kickB[1]) / 2 + sl.nz * 0.6;
        this.spawnBurst(sx, sl.height * 0.55, sz, C.slingshot, 11);
        this.spawnRing(sx, 0.14, sz, C.slingshot, 3.6);
        this.spawnLight(sx, sl.height + 1, sz, C.slingshot, 58, 0.2);
      }
    } else if (e.type === 'rollover') {
      const ro = g.rollovers[e.index];
      if (ro) {
        this.spawnBurst(ro.cx, 0.8, ro.z, C.rolloverLit, 6);
        this.spawnRing(ro.cx, 0.1, ro.z, C.rolloverLit, 2.4);
      }
    } else if (e.type === 'dropBankClear') {
      const cx = g.targets.length ? g.targets.reduce((a, t) => a + t.x, 0) / g.targets.length : g.centerX;
      const cz = g.targets.length ? g.targets.reduce((a, t) => a + t.z, 0) / g.targets.length : -19.5;
      this.spawnBurst(cx, 1.8, cz, C.targetLit, 16);
      this.spawnRing(cx, 0.15, cz, C.targetLit, 5.2);
      this.spawnLight(cx, 3.5, cz, C.targetLit, 70, 0.3);
    } else if (e.type === 'kickback') {
      const kb = g.kickbacks[e.index];
      if (kb) {
        this.spawnBurst(kb.cx, 1.4, kb.z, C.autoPlunger, 14);
        this.spawnRing(kb.cx, 0.15, kb.z, C.autoPlunger, 4.0);
        this.spawnLight(kb.cx, 2.5, kb.z, C.autoPlunger, 65, 0.25);
      }
    }
  }

  update(frameDt: number, sim: Simulation, rules: GameRules, pulse: number, reduce: boolean): void {
    this.elapsed += frameDt;

    if (reduce) {
      this.trailMesh.count = 0;
      this.sparkMesh.count = 0;
      for (const r of this.rings) {
        r.active = false;
        r.mesh.visible = false;
      }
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

    this.wizardLight.intensity = rules.wizardActive ? (reduce ? 18 : 24 + 14 * pulse) : 0;
  }

  private spawnBurst(x: number, y: number, z: number, colorHex: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const slot = this.sparks[this.sparkCursor];
      this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;
      const angle = (i / count) * Math.PI * 2 + ((this.elapsed * 13.7 + i) % 1);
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
}
