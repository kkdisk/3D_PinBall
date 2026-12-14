/**
 * Rapier 物理世界：只負責建立碰撞體、建立／移除鋼珠、推進一步、回報碰撞事件與查詢。
 * 不含遊戲規則、輸入或渲染。可在瀏覽器與 Node（測試）共用。
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { deg, tableConfig, type TableConfig } from '../tableConfig';
import { buildTableGeometry, flipperHullPoints, segmentYaw, wallLayer, type TableGeometry, type WallSegment } from '../tableGeometry';

let rapierReady: Promise<void> | null = null;
/** 載入 Rapier WASM（只會執行一次） */
export function initRapier(): Promise<void> {
  rapierReady ??= RAPIER.init();
  return rapierReady;
}

export type V3 = { x: number; y: number; z: number };

export type ColliderKind =
  | 'floor'
  | 'glass'
  | 'wall'
  | 'gate'
  | 'bumper'
  | 'target'
  | 'slingshot'
  | 'flipper'
  | 'splitter'
  | 'ramp'
  | 'ball';

export interface ColliderInfo {
  kind: ColliderKind;
  id: string;
  index: number;
  /** lower：只屬下層；upper：只屬上層（高架薄板段）；both：上下層共用 */
  layer: 'lower' | 'upper' | 'both';
}

const yawQuat = (yaw: number) => ({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });

export class PhysicsWorld {
  readonly world: RAPIER.World;
  readonly geom: TableGeometry;
  readonly cfg: TableConfig;
  readonly flipperBodies: RAPIER.RigidBody[] = [];
  readonly flipperColliders: RAPIER.Collider[] = [];
  readonly targetColliders: RAPIER.Collider[] = [];
  readonly targetGuardColliders: RAPIER.Collider[] = [];
  readonly gateCollider: RAPIER.Collider;
  readonly info = new Map<number, ColliderInfo>();
  private readonly fixed: RAPIER.RigidBody;

  constructor(cfg: TableConfig = tableConfig) {
    this.cfg = cfg;
    this.geom = buildTableGeometry(cfg);
    const g = this.geom;
    const slope = deg(cfg.table.slopeDeg);
    this.world = new RAPIER.World({
      x: 0,
      y: -cfg.table.gravity * Math.cos(slope),
      z: cfg.table.gravity * Math.sin(slope),
    });
    this.world.timestep = cfg.physics.fixedDt;
    this.world.lengthUnit = cfg.units.unitsPerMeter;
    this.world.numSolverIterations = cfg.physics.solverIterations;
    this.world.integrationParameters.normalizedPredictionDistance = cfg.physics.predictionDistance / cfg.units.unitsPerMeter;

    const fixed = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.fixed = fixed;
    const wm = cfg.wallMaterial;
    const reg = (c: RAPIER.Collider, info: ColliderInfo) => {
      this.info.set(c.handle, info);
      return c;
    };

    // 桌面（地板）與玻璃（頂蓋）
    const ext = { x: g.halfW + 6, z: g.halfL + 6 };
    reg(
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(ext.x, 2, ext.z).setTranslation(0, -2, 0).setFriction(0.2).setRestitution(0.1),
        fixed,
      ),
      { kind: 'floor', id: 'floor', index: 0, layer: 'both' },
    );
    reg(
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(ext.x, 1, ext.z)
          .setTranslation(0, cfg.table.glassHeight + 1, 0)
          .setFriction(0)
          .setRestitution(0.1),
        fixed,
      ),
      { kind: 'glass', id: 'glass', index: 0, layer: 'both' },
    );

    const makeWall = (w: WallSegment, enabled = true) => {
      const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
      const desc = RAPIER.ColliderDesc.cuboid(len / 2, w.height / 2, w.thickness / 2)
        .setTranslation((w.a[0] + w.b[0]) / 2, w.height / 2, (w.a[1] + w.b[1]) / 2)
        .setRotation(yawQuat(segmentYaw(w.a, w.b)))
        .setFriction(wm.friction)
        .setRestitution(wm.restitution)
        .setEnabled(enabled);
      return reg(this.world.createCollider(desc, fixed), {
        kind: w.kind === 'gate' ? 'gate' : 'wall',
        id: w.id,
        index: 0,
        layer: wallLayer(w.kind),
      });
    };
    for (const w of g.walls) makeWall(w);
    this.gateCollider = makeWall(g.gate, false);

    // 彈跳柱
    g.bumpers.forEach((b, i) => {
      reg(
        this.world.createCollider(
          RAPIER.ColliderDesc.cylinder(b.height / 2, b.radius)
            .setTranslation(b.x, b.height / 2, b.z)
            .setRestitution(cfg.bumpers.restitution)
            .setFriction(0.05),
          fixed,
        ),
        { kind: 'bumper', id: `bumper-${i}`, index: i, layer: 'lower' },
      );
    });

    // 亮燈目標（Drop Targets 啟用時可透過 setTargetEnabled 沉降）
    g.targets.forEach((t, i) => {
      const col = reg(
        this.world.createCollider(
          RAPIER.ColliderDesc.cuboid(t.width / 2, t.height / 2, t.depth / 2)
            .setTranslation(t.x, t.height / 2, t.z)
            .setRotation(yawQuat(t.yaw))
            .setRestitution(0.3)
            .setFriction(0.1),
          fixed,
        ),
        { kind: 'target', id: `target-${i}`, index: i, layer: 'lower' },
      );
      this.targetColliders.push(col);
    });
    // 目標背後斜擋（避免從上方掉下來的球卡在目標背面或目標與護欄之間）
    g.targets.forEach((t, i) => {
      const pts: number[] = [];
      for (const p of t.guard) pts.push(p[0], 0, p[1], p[0], t.height, p[1]);
      const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
      if (!hull) throw new Error(`target ${i} guard hull failed`);
      const col = reg(this.world.createCollider(hull.setFriction(wm.friction).setRestitution(wm.restitution), fixed), {
        kind: 'wall',
        id: `target-guard-${i}`,
        index: i,
        layer: 'lower',
      });
      this.targetGuardColliders.push(col);
    });

    // 左右三角 Slingshots
    g.slingshots.forEach((s, i) => {
      const pts: number[] = [];
      for (const p of s.points) pts.push(p[0], 0, p[1], p[0], s.height, p[1]);
      const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
      if (!hull) throw new Error(`slingshot ${s.side} hull failed`);
      reg(this.world.createCollider(hull.setFriction(wm.friction).setRestitution(cfg.slingshots.restitution), fixed), {
        kind: 'slingshot',
        id: `slingshot-${s.side}`,
        index: i,
        layer: 'lower',
      });
    });

    // Outlane 入口彈性導角
    g.outlaneGuards.forEach((og, i) => {
      const pts: number[] = [];
      for (const p of og.points) pts.push(p[0], 0, p[1], p[0], og.height, p[1]);
      const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
      if (!hull) throw new Error(`outlane guard ${og.side} hull failed`);
      reg(this.world.createCollider(hull.setFriction(wm.friction).setRestitution(cfg.outlanes.guard.restitution), fixed), {
        kind: 'wall',
        id: `outlane-guard-${og.side}`,
        index: i,
        layer: 'lower',
      });
    });

    // 分流塊
    if (g.splitter) {
      const pts: number[] = [];
      for (const p of g.splitter.points) pts.push(p[0], 0, p[1], p[0], g.splitter.height, p[1]);
      const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
      if (!hull) throw new Error('splitter hull failed');
      reg(this.world.createCollider(hull.setRestitution(wm.restitution).setFriction(wm.friction), fixed), {
        kind: 'splitter',
        id: 'splitter',
        index: 0,
        layer: 'lower',
      });
    }

    // 高架：整條一個 trimesh（修正內部邊 + 有方向，可做點包含測試）；入口背面導流塊為凸包
    const rc = cfg.ramps;
    g.ramps.forEach((r, ri) => {
      const desc = RAPIER.ColliderDesc.trimesh(
        r.mesh.vertices,
        r.mesh.indices,
        RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES | RAPIER.TriMeshFlags.ORIENTED,
      );
      // 高架本體上下層都可能碰到（入口坡、回落段落地；薄板段下層球碰不到）
      reg(this.world.createCollider(desc.setFriction(rc.friction).setRestitution(rc.restitution), fixed), {
        kind: 'ramp',
        id: `ramp-${r.id}`,
        index: ri,
        layer: 'both',
      });
      if (r.deflector) {
        const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(r.deflector));
        if (!hull) throw new Error(`ramp ${r.id} deflector hull failed`);
        reg(this.world.createCollider(hull.setFriction(wm.friction).setRestitution(wm.restitution), fixed), {
          kind: 'wall',
          id: `ramp-${r.id}-deflector`,
          index: ri,
          layer: 'lower',
        });
      }
    });

    // 擋板：運動學剛體（位置驅動），角度由 Simulation 限速推進
    g.flippers.forEach((spec, i) => {
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(spec.pivot[0], 0, spec.pivot[1]).setRotation(yawQuat(-spec.restAngle)),
      );
      const hull = RAPIER.ColliderDesc.convexHull(flipperHullPoints(spec));
      if (!hull) throw new Error('flipper hull failed');
      const col = reg(this.world.createCollider(hull.setFriction(cfg.flipper.friction).setRestitution(cfg.flipper.restitution), body), {
        kind: 'flipper',
        id: `flipper-${spec.side}`,
        index: i,
        layer: 'lower',
      });
      this.flipperBodies.push(body);
      this.flipperColliders.push(col);
    });
  }

  /** 建立一顆鋼珠（動態球體 + CCD） */
  createBall(id: number, pos: V3, vel: V3 = { x: 0, y: 0, z: 0 }): { body: RAPIER.RigidBody; collider: RAPIER.Collider } {
    const bc = this.cfg.ball;
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setLinvel(vel.x, vel.y, vel.z)
        .setCcdEnabled(this.cfg.physics.ccd)
        .setLinearDamping(bc.linearDamping)
        .setAngularDamping(bc.angularDamping)
        .setCanSleep(false),
    );
    const collider = this.world.createCollider(
      RAPIER.ColliderDesc.ball(bc.radius).setDensity(bc.density).setFriction(bc.friction).setRestitution(bc.restitution),
      body,
    );
    this.info.set(collider.handle, { kind: 'ball', id: `ball-${id}`, index: id, layer: 'both' });
    return { body, collider };
  }

  removeBall(body: RAPIER.RigidBody, collider: RAPIER.Collider): void {
    this.info.delete(collider.handle);
    this.world.removeRigidBody(body);
  }

  setFlipperAngle(i: number, angle: number): void {
    this.flipperBodies[i].setNextKinematicRotation(yawQuat(-angle));
  }

  setGateEnabled(on: boolean): void {
    if (this.gateCollider.isEnabled() !== on) this.gateCollider.setEnabled(on);
  }

  setTargetEnabled(index: number, enabled: boolean): void {
    const tc = this.targetColliders[index];
    if (tc && tc.isEnabled() !== enabled) tc.setEnabled(enabled);
    const gc = this.targetGuardColliders[index];
    if (gc && gc.isEnabled() !== enabled) gc.setEnabled(enabled);
  }

  get gateEnabled(): boolean {
    return this.gateCollider.isEnabled();
  }

  /** 推進一步物理世界（接觸判定改由 fillTouching() 直接讀取 contactPairs） */
  step(): void {
    this.world.step();
  }

  /**
   * 這顆球目前「真的碰到」的碰撞體（接觸距離 ≤ touchDistance）。
   * Rapier 的碰撞事件也會被預測接觸（球還沒碰到、只是速度朝向它）觸發，所以不用事件判定計分。
   */
  touching(ball: RAPIER.Collider): number[] {
    const out: number[] = [];
    this.forEachTouching(ball, (handle) => out.push(handle));
    return out;
  }

  /** 無配置版本：清空並填入目前接觸中的碰撞體 handle，避免物理熱迴圈反覆建立陣列 */
  fillTouching(ball: RAPIER.Collider, out: Set<number>): void {
    out.clear();
    this.forEachTouching(ball, (handle) => out.add(handle));
  }

  private forEachTouching(ball: RAPIER.Collider, onHit: (handle: number) => void): void {
    const eps = this.cfg.ball.touchDistance;
    this.world.contactPairsWith(ball, (other) => {
      this.world.contactPair(ball, other, (m) => {
        for (let k = 0; k < m.numContacts(); k++) {
          if (m.contactDist(k) <= eps) {
            onHit(other.handle);
            return;
          }
        }
      });
    });
  }

  /**
   * 監測用：球心從 p0 移到 p1 的直線是否穿過任何固定碰撞體（不含擋板與其他球）。
   * 正常情況下球心永遠離表面至少約一個半徑，所以只要射線打到東西就是穿透。
   */
  sweepHit(p0: V3, p1: V3): ColliderInfo | null {
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const dz = p1.z - p0.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return null;
    const ray = new RAPIER.Ray(p0, { x: dx / len, y: dy / len, z: dz / len });
    const hit = this.world.castRay(ray, len, true, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC);
    return hit ? (this.info.get(hit.collider.handle) ?? null) : null;
  }

  /** 監測用：球心是否落在任何固定或運動學碰撞體內部 */
  pointInside(p: V3): ColliderInfo | null {
    let found: ColliderInfo | null = null;
    this.world.intersectionsWithPoint(
      p,
      (c) => {
        found = this.info.get(c.handle) ?? null;
        return false;
      },
      RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC,
    );
    return found;
  }

  debugLines(): { vertices: Float32Array; colors: Float32Array } {
    return this.world.debugRender();
  }

  get fixedBody(): RAPIER.RigidBody {
    return this.fixed;
  }

  free(): void {
    this.info.clear();
    this.world.free();
  }
}
