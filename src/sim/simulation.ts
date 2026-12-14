/**
 * 模擬層：多顆鋼珠的流程（待發→發射道→場上→落球移除）、擋板限速驅動、蓄力發射、
 * 彈跳柱踢擊，以及「有效事件」判定（彈跳柱、目標、高架完成、技巧路線、落球）。
 * 每一步做穿透／出界／卡死／上層誤撞下層的監測。
 *
 * 只產生事件，不計分；計分、球輪、雙球由 gameRules 處理。與渲染、DOM 完全分離。
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import { deg, tableConfig, type TableConfig } from '../tableConfig';
import type { RampGate } from '../ramps';
import { PhysicsWorld, type ColliderInfo, type V3 } from './physics';

export interface Controls {
  left: boolean;
  right: boolean;
  /** 空白鍵是否按住 */
  launch: boolean;
}

export type BallPhase = 'ready' | 'lane' | 'play';

/** 給 gameRules 的遊戲事件 */
export type GameEvent =
  | { type: 'launch'; ball: number; speed: number }
  | { type: 'bumper'; ball: number; index: number }
  | { type: 'target'; ball: number; index: number; impact: number }
  | { type: 'slingshot'; ball: number; index: number }
  | { type: 'rollover'; ball: number; index: number }
  | { type: 'laneShift'; dir: -1 | 1 }
  | { type: 'dropBankClear'; ball: number }
  | { type: 'kickback'; ball: number; side: 'left' | 'right'; index: 0 | 1 }
  | { type: 'rampEnter'; ball: number; ramp: string }
  | { type: 'rampAbort'; ball: number; ramp: string }
  | { type: 'ramp'; ball: number; ramp: string }
  | { type: 'skillShot'; ball: number }
  /** 穿過轉輪：spins＝轉幾圈，dir＝-1 往上（遠離擋板）、+1 往下 */
  | { type: 'spinner'; ball: number; spins: number; dir: number }
  /** 球離開發射道進入主場（球保護從這裡起算） */
  | { type: 'enterPlay'; ball: number }
  | { type: 'drain'; ball: number; escaped: boolean };

export type SimEventType = GameEvent['type'] | 'exit-lane' | 'serve' | 'release' | 'tunnel' | 'penetration' | 'escape' | 'stuck' | 'layer';

export interface SimEvent {
  type: SimEventType;
  t: number;
  ball?: number;
  detail?: string;
}

export interface SimCounters {
  launches: number;
  drains: number;
  serves: number;
  bumperHits: number;
  targetHits: number;
  slingshotHits: number;
  rolloverHits: number;
  kickbacks: number;
  rampCompletions: number;
  flipperHits: number;
  tunnels: number;
  penetrations: number;
  escapes: number;
  stucks: number;
  layerHits: number;
  nudges: number;
  /** 轉輪累計圈數 */
  spins: number;
}

export interface Ball {
  id: number;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  phase: BallPhase;
  prevPos: V3;
  /** 渲染內插用的上一個物理步位置（於物理步進前寫入） */
  renderPrevPos: V3;
  prevVel: V3;
  stuckTimer: number;
  stuckReported: boolean;
  /** 每條高架的進度：0 未進入、1 已過入口、2 已過頂點 */
  rampStage: number[];
  /** 本次發球可觸發技巧路線（發球後尚未碰到任何計分物件或擋板） */
  skillArmed: boolean;
  launchedAt: number;
  bumperCd: number[];
  targetCd: number[];
  slingshotCd: number[];
  rolloverCd: number[];
  kickbackCd: number;
  /** 貼著每顆彈跳柱的累計時間（再踢用） */
  bumperTouch: number[];
  /** 貼著每個 Slingshot 的累計時間（再踢用） */
  slingshotTouch: number[];
  /** 上一步真的碰到的碰撞體 */
  touching: Set<number>;
  /** 本步暫存集合（與 touching 輪替使用，避免 120Hz 熱迴圈配置） */
  nextTouching: Set<number>;
  maxSpeed: number;
  /** 上次穿過轉輪的時間（冷卻用） */
  spinnerAt: number;
}

const NO_CONTROLS: Controls = { left: false, right: false, launch: false };
const VIOLATION_TYPES: SimEventType[] = ['tunnel', 'penetration', 'escape', 'stuck', 'layer'];

export class Simulation {
  readonly cfg: TableConfig;
  readonly phys: PhysicsWorld;
  readonly dt: number;
  time = 0;
  steps = 0;
  balls: Ball[] = [];
  /** 0..1 */
  charge = 0;
  flipperAngles: [number, number];
  flipperPressed: [boolean, boolean] = [false, false];
  maxSpeed = 0;
  counters: SimCounters = {
    launches: 0,
    drains: 0,
    serves: 0,
    bumperHits: 0,
    targetHits: 0,
    slingshotHits: 0,
    rolloverHits: 0,
    kickbacks: 0,
    rampCompletions: 0,
    flipperHits: 0,
    tunnels: 0,
    penetrations: 0,
    escapes: 0,
    stucks: 0,
    layerHits: 0,
    nudges: 0,
    spins: 0,
  };
  events: SimEvent[] = [];
  /** 獨立違規紀錄（不受 events 400 筆上限截斷），附帶全域事件序號 */
  readonly violationLog: (SimEvent & { seq: number })[] = [];
  /** 轉輪目前的角速度（圈/秒，畫面用；正＝往上轉） */
  spinnerRate = 0;
  /** 轉輪累計角度（圈，畫面用） */
  spinnerTurns = 0;
  /** 最後一次發射速度（cm/s） */
  lastLaunchSpeed = 0;
  /** Auto-Plunger 電磁充能進度（0..1，供畫面光效使用） */
  autoPlungerCharge = 0;
  /** Outlane 護盾回彈武裝狀態（由 Game 依規則同步；純 Simulation 測試預設 false） */
  kickbackArmed: [boolean, boolean] = [false, false];
  /** Drop Target 下沉狀態（true＝已擊倒） */
  targetDropped: boolean[];
  /** 下一顆送出的球是否可觸發技巧路線（gameRules 設定） */
  skillArmedOnServe = true;
  /** 是否在每步執行射線與點包含穿透監測（測試／開發模式開啟） */
  monitorEnabled = true;

  private gameEvents: GameEvent[] = [];
  private targetResetTimer = -1;
  private nextBallId = 1;
  private eventSeq = 0;
  private prevLaunchHeld = false;
  prevFlipperAngles: [number, number];

  constructor(cfg: TableConfig = tableConfig) {
    this.cfg = cfg;
    this.phys = new PhysicsWorld(cfg);
    this.dt = cfg.physics.fixedDt;
    const [l, r] = this.phys.geom.flippers;
    this.flipperAngles = [l.restAngle, r.restAngle];
    this.prevFlipperAngles = [l.restAngle, r.restAngle];
    this.targetDropped = this.phys.geom.targets.map(() => false);
  }

  /** 將所有可擊倒目標重置回直立狀態並啟用碰撞體 */
  resetTargets(): void {
    this.targetResetTimer = -1;
    for (let i = 0; i < this.targetDropped.length; i++) {
      this.targetDropped[i] = false;
      this.phys.setTargetEnabled(i, true);
    }
  }

  /** 安全升起已擊倒的目標：若目標上方尚有球，則排入延後升靶避免嵌入 */
  requestSafeTargetReset(): void {
    if (!this.cfg.targets.dropEnabled || !this.targetDropped.some(Boolean)) return;
    if (this.targetsClearOfBalls()) this.resetTargets();
    else this.targetResetTimer = 0;
  }

  get geom() {
    return this.phys.geom;
  }

  /** 第一顆球（M0 相容：單球情境用） */
  get ball(): Ball | undefined {
    return this.balls[0];
  }

  ballPos(b: Ball | undefined = this.balls[0]): V3 {
    return b ? b.body.translation() : { ...this.geom.ballRest };
  }

  ballVel(b: Ball | undefined = this.balls[0]): V3 {
    return b ? b.body.linvel() : { x: 0, y: 0, z: 0 };
  }

  ballSpeed(b: Ball | undefined = this.balls[0]): number {
    const v = this.ballVel(b);
    return Math.hypot(v.x, v.y, v.z);
  }

  get readyBall(): Ball | undefined {
    return this.balls.find((b) => b.phase === 'ready');
  }

  /** 取出並清空本步之後累積的遊戲事件 */
  takeGameEvents(): GameEvent[] {
    const e = this.gameEvents;
    this.gameEvents = [];
    return e;
  }

  get totalEvents(): number {
    return this.eventSeq;
  }

  private emit(e: GameEvent) {
    this.gameEvents.push(e);
    this.log(e.type, 'ball' in e ? e.ball : undefined);
  }

  private log(type: SimEventType, ball?: number, detail?: string) {
    const seq = this.eventSeq++;
    const ev: SimEvent = { type, t: this.time, ball, detail };
    this.events.push(ev);
    if (this.events.length > 400) this.events.splice(0, this.events.length - 400);
    if (VIOLATION_TYPES.includes(type)) {
      this.violationLog.push({ ...ev, seq });
    }
  }

  violations(since = 0): SimEvent[] {
    const out: SimEvent[] = [];
    for (const e of this.violationLog) {
      if (e.seq >= since) out.push({ type: e.type, t: e.t, ball: e.ball, detail: e.detail });
    }
    return out;
  }

  /** 發射速度（由蓄力 0..1 換算） */
  speedForCharge(charge: number): number {
    const p = this.cfg.plunger;
    const c = Math.min(1, Math.max(0, charge));
    return p.minSpeed + (p.maxSpeed - p.minSpeed) * c;
  }

  private addBall(pos: V3, vel: V3, phase: BallPhase): Ball {
    const id = this.nextBallId++;
    const { body, collider } = this.phys.createBall(id, pos, vel);
    const ball: Ball = {
      id,
      body,
      collider,
      phase,
      prevPos: { ...pos },
      renderPrevPos: { ...pos },
      prevVel: { ...vel },
      stuckTimer: 0,
      stuckReported: false,
      rampStage: this.geom.ramps.map(() => 0),
      skillArmed: false,
      launchedAt: -1,
      bumperCd: this.geom.bumpers.map(() => 0),
      targetCd: this.geom.targets.map(() => 0),
      slingshotCd: this.geom.slingshots.map(() => 0),
      rolloverCd: this.geom.rollovers.map(() => 0),
      kickbackCd: 0,
      bumperTouch: this.geom.bumpers.map(() => 0),
      slingshotTouch: this.geom.slingshots.map(() => 0),
      touching: new Set(),
      nextTouching: new Set(),
      maxSpeed: 0,
      spinnerAt: -Infinity,
    };
    this.balls.push(ball);
    this.updateGate();
    return ball;
  }

  removeBall(ball: Ball): void {
    const i = this.balls.indexOf(ball);
    if (i < 0) return;
    this.balls.splice(i, 1);
    this.phys.removeBall(ball.body, ball.collider);
    this.updateGate();
  }

  removeAllBalls(): void {
    for (const b of [...this.balls]) this.removeBall(b);
    this.charge = 0;
  }

  /** 送一顆新球到發射道待發（若已有球在待發或發射道上則不動作） */
  serveBall(): Ball {
    const existing = this.balls.find((b) => b.phase === 'ready' || b.phase === 'lane');
    if (existing) return existing;
    const b = this.addBall({ ...this.geom.ballRest }, { x: 0, y: 0, z: 0 }, 'ready');
    this.charge = 0;
    this.counters.serves++;
    this.log('serve', b.id);
    return b;
  }

  /** 開發用（M0 的 R 鍵）：清掉所有球，重新送一顆 */
  resetBall(): Ball {
    this.removeAllBalls();
    return this.serveBall();
  }

  /** 由「側道」直接放一顆球進場（雙球）；若出口被球擋住回傳 null，稍後再試 */
  releaseBall(at: readonly [number, number]): Ball | null {
    const r = this.cfg.ball.radius;
    const pos = { x: at[0], y: r, z: at[1] };
    for (const b of this.balls) {
      const p = b.body.translation();
      if (Math.hypot(p.x - pos.x, p.y - pos.y, p.z - pos.z) < r * 3) return null;
    }
    const b = this.addBall(pos, { x: 0, y: 0, z: 0 }, 'play');
    this.log('release', b.id);
    return b;
  }

  /** 以指定速度從發射道發球；沒有待發球時先送一顆 */
  launchWithSpeed(speed: number): Ball {
    let b = this.readyBall ?? this.balls.find((x) => x.phase === 'lane');
    if (!b) b = this.serveBall();
    b.body.setTranslation(this.geom.ballRest, true);
    b.body.setLinvel({ x: 0, y: 0, z: -speed }, true);
    b.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    b.prevPos = { ...this.geom.ballRest };
    b.renderPrevPos = { ...this.geom.ballRest };
    b.phase = 'lane';
    b.launchedAt = this.time;
    b.skillArmed = this.skillArmedOnServe;
    this.skillArmedOnServe = false;
    this.charge = 0;
    this.lastLaunchSpeed = speed;
    this.counters.launches++;
    this.updateGate();
    this.emit({ type: 'launch', ball: b.id, speed });
    return b;
  }

  /** 開發／測試用：清掉所有球，在指定位置放一顆場上的球 */
  placeInPlay(pos: V3, vel: V3): Ball {
    this.removeAllBalls();
    return this.addBall(pos, vel, 'play');
  }

  /** 開發／測試用：多加一顆場上的球（不清掉其他球） */
  addBallInPlay(pos: V3, vel: V3): Ball {
    return this.addBall(pos, vel, 'play');
  }

  /** 取消蓄力（失焦清鍵時呼叫：放開不等於發球） */
  /** 冷卻結束的時間（模擬時間） */
  private nudgeReadyAt = 0;
  /** 最近一次搖檯的時間（畫面晃動用） */
  lastNudgeAt = -Infinity;
  lastNudgeDir: readonly [number, number] = [0, 0];

  /**
   * 搖檯：對檯上（phase = play）的每顆球加 cfg.nudge[dir] 的速度變化。
   * 冷卻中或檯上沒有球時不動作，回傳是否有搖到。
   */
  nudge(dir: 'up' | 'left' | 'right'): boolean {
    if (this.time < this.nudgeReadyAt) return false;
    const targets = this.balls.filter((b) => b.phase === 'play');
    if (!targets.length) return false;
    const dv = this.cfg.nudge[dir];
    for (const b of targets) {
      const v = b.body.linvel();
      b.body.setLinvel({ x: v.x + dv[0], y: v.y, z: v.z + dv[1] }, true);
      b.stuckTimer = 0;
    }
    this.nudgeReadyAt = this.time + this.cfg.nudge.cooldown;
    this.lastNudgeAt = this.time;
    this.lastNudgeDir = dv;
    this.counters.nudges++;
    return true;
  }

  cancelCharge(): void {
    this.charge = 0;
    this.prevLaunchHeld = false;
  }

  /** 有球在發射道（待發或上行中）時關閉單向閘，其餘時間開啟 */
  private updateGate(): void {
    const inLane = this.balls.some((b) => b.phase === 'ready' || b.phase === 'lane');
    this.phys.setGateEnabled(!inLane && this.balls.length > 0);
  }

  step(controls: Controls = NO_CONTROLS): void {
    const dt = this.dt;
    const cfg = this.cfg;
    const g = this.geom;

    // 1) 擋板：受限角度、有限轉速
    const fl = cfg.flipper;
    const press: [boolean, boolean] = [controls.left, controls.right];
    const prevPressed: [boolean, boolean] = [this.flipperPressed[0], this.flipperPressed[1]];
    this.prevFlipperAngles = [this.flipperAngles[0], this.flipperAngles[1]];
    for (let i = 0; i < 2; i++) {
      const spec = g.flippers[i];
      this.flipperPressed[i] = press[i];
      if (press[i] && !prevPressed[i] && cfg.rollovers.enabled) {
        this.gameEvents.push({ type: 'laneShift', dir: i === 0 ? -1 : 1 });
      }
      const target = press[i] ? spec.activeAngle : spec.restAngle;
      const maxStep = deg(press[i] ? fl.upSpeedDeg : fl.downSpeedDeg) * dt;
      const cur = this.flipperAngles[i];
      const diff = target - cur;
      const next = Math.abs(diff) <= maxStep ? target : cur + Math.sign(diff) * maxStep;
      this.flipperAngles[i] = next;
      this.phys.setFlipperAngle(i, next);
    }

    // 2) 蓄力：只在有球待發時有效
    if (this.readyBall) {
      if (controls.launch) {
        this.charge = Math.min(1, this.charge + dt / cfg.plunger.chargeSeconds);
      } else if (this.prevLaunchHeld && this.charge > 0) {
        this.launchWithSpeed(this.speedForCharge(this.charge));
      }
    } else {
      this.charge = 0;
    }
    this.prevLaunchHeld = controls.launch;

    // 3) 物理一步（先記錄本步前球心位置供渲染層內插）
    for (const b of this.balls) {
      const p = b.body.translation();
      b.renderPrevPos.x = p.x;
      b.renderPrevPos.y = p.y;
      b.renderPrevPos.z = p.z;
    }
    this.phys.step();
    this.time += dt;
    this.steps++;
    if (this.spinnerRate !== 0) {
      this.spinnerTurns += this.spinnerRate * dt;
      this.spinnerRate *= Math.pow(this.cfg.spinner.spinDecay, dt);
      if (Math.abs(this.spinnerRate) < 0.05) this.spinnerRate = 0;
    }

    // 4) 真的碰到（接觸距離 ≤ touchDistance）且是「新開始」的接觸 → 有效事件
    for (const b of this.balls) {
      for (let i = 0; i < b.bumperCd.length; i++) b.bumperCd[i] = Math.max(0, b.bumperCd[i] - dt);
      for (let i = 0; i < b.targetCd.length; i++) b.targetCd[i] = Math.max(0, b.targetCd[i] - dt);
      for (let i = 0; i < b.slingshotCd.length; i++) b.slingshotCd[i] = Math.max(0, b.slingshotCd[i] - dt);
      for (let i = 0; i < b.rolloverCd.length; i++) b.rolloverCd[i] = Math.max(0, b.rolloverCd[i] - dt);
      if (b.kickbackCd > 0) b.kickbackCd = Math.max(0, b.kickbackCd - dt);
      this.phys.fillTouching(b.collider, b.nextTouching);
      const now = b.nextTouching;
      for (const h of now) {
        const info = this.phys.info.get(h);
        if (!info || info.kind === 'ball') continue;
        const began = !b.touching.has(h);
        if (info.kind === 'bumper') {
          b.bumperTouch[info.index] = began ? 0 : b.bumperTouch[info.index] + dt;
          if (!began && b.bumperTouch[info.index] >= cfg.bumpers.rekickAfter) {
            // 一直貼著柱子：再踢一次（不計分）
            b.bumperTouch[info.index] = 0;
            this.kickFromBumper(b, info.index);
          }
        } else if (info.kind === 'slingshot') {
          b.slingshotTouch[info.index] = began ? 0 : b.slingshotTouch[info.index] + dt;
          if (!began && b.slingshotTouch[info.index] >= cfg.slingshots.rekickAfter) {
            b.slingshotTouch[info.index] = 0;
            this.kickFromSlingshot(b, info.index);
          }
        }
        if (began) this.onTouchBegin(b, info);
      }
      b.nextTouching = b.touching;
      b.touching = now;
    }

    // 5) 每顆球：監測、路線判定、流程
    for (const b of [...this.balls]) {
      const pos = b.body.translation();
      const vel = b.body.linvel();
      const speed = Math.hypot(vel.x, vel.y, vel.z);
      this.maxSpeed = Math.max(this.maxSpeed, speed);
      b.maxSpeed = Math.max(b.maxSpeed, speed);

      if (this.monitorEnabled) this.monitor(b, b.prevPos, pos);
      this.trackRoutes(b, b.prevPos, pos);

      const lane = cfg.launchLane;
      if (b.phase === 'lane') {
        if (pos.x < lane.exitX && pos.z < lane.exitZ) {
          b.phase = 'play';
          this.updateGate();
          this.log('exit-lane', b.id);
          this.emit({ type: 'enterPlay', ball: b.id });
        } else if (pos.x > g.separatorX && pos.z > g.ballRest.z - 2.5 && speed < cfg.plunger.readySpeed) {
          // 力道不足、滾回柱塞：重新待發（技巧路線仍可用）
          b.phase = 'ready';
          this.skillArmedOnServe = this.skillArmedOnServe || b.skillArmed;
          b.skillArmed = false;
          this.updateGate();
        }
      }
      if (b.skillArmed && this.time - b.launchedAt > cfg.skillShot.windowSeconds) b.skillArmed = false;

      // 落球
      if (b.phase === 'play' && pos.z > cfg.drain.lineZ && pos.x < g.playfieldRightX) {
        this.counters.drains++;
        this.removeBall(b);
        this.emit({ type: 'drain', ball: b.id, escaped: false });
        continue;
      }
      // 出界保護：記違規，並當成落球處理，讓遊戲繼續
      if (this.isOutOfBounds(pos)) {
        this.counters.escapes++;
        this.log('escape', b.id, fmt(pos));
        this.counters.drains++;
        this.removeBall(b);
        this.emit({ type: 'drain', ball: b.id, escaped: true });
        continue;
      }
      // 卡死偵測（按住擋板托球不算）
      if (b.phase === 'play' && speed < cfg.ball.stuckSpeed && !controls.left && !controls.right) {
        b.stuckTimer += dt;
        if (b.stuckTimer >= cfg.ball.stuckSeconds && !b.stuckReported) {
          b.stuckReported = true;
          this.counters.stucks++;
          this.log('stuck', b.id, fmt(pos));
        }
      } else {
        b.stuckTimer = 0;
        b.stuckReported = false;
      }

      b.prevPos = { x: pos.x, y: pos.y, z: pos.z };
      b.prevVel = { x: vel.x, y: vel.y, z: vel.z };
    }

    // 6) Drop Targets 延遲安全重置（確認無球佔據目標位置後才升起，杜絕嵌入）
    if (this.targetResetTimer >= 0) {
      this.targetResetTimer -= dt;
      if (this.targetResetTimer < 0) {
        if (this.targetsClearOfBalls()) {
          this.resetTargets();
        } else {
          this.targetResetTimer = 0; // 下一步繼續等待球離開
        }
      }
    }
  }

  private onTouchBegin(b: Ball, info: ColliderInfo): void {
    const cfg = this.cfg;
    // 上層（高架上）的球真的碰到只屬下層的物件 → 違規
    if (b.prevPos.y > cfg.ball.upperLayerY && info.layer === 'lower') {
      this.counters.layerHits++;
      this.log('layer', b.id, `${info.id} @${fmt(b.prevPos)}`);
    }
    switch (info.kind) {
      case 'bumper':
        b.skillArmed = false;
        this.kickFromBumper(b, info.index);
        if (b.bumperCd[info.index] <= 0) {
          b.bumperCd[info.index] = cfg.bumpers.cooldown;
          this.counters.bumperHits++;
          this.emit({ type: 'bumper', ball: b.id, index: info.index });
        }
        break;
      case 'target': {
        b.skillArmed = false;
        const t = this.geom.targets[info.index];
        // 用碰撞前一步的速度算撞擊法向分量
        const impact = -(b.prevVel.x * t.nx + b.prevVel.z * t.nz);
        if (impact >= cfg.targets.minImpactSpeed && b.targetCd[info.index] <= 0) {
          b.targetCd[info.index] = cfg.targets.cooldown;
          this.counters.targetHits++;
          this.emit({ type: 'target', ball: b.id, index: info.index, impact });
          if (cfg.targets.dropEnabled && !this.targetDropped[info.index]) {
            this.targetDropped[info.index] = true;
            this.phys.setTargetEnabled(info.index, false);
            if (this.targetDropped.every(Boolean)) {
              this.targetResetTimer = cfg.targets.resetDelay;
              this.emit({ type: 'dropBankClear', ball: b.id });
            }
          }
        }
        break;
      }
      case 'slingshot': {
        b.skillArmed = false;
        if (this.kickFromSlingshot(b, info.index) && b.slingshotCd[info.index] <= 0) {
          b.slingshotCd[info.index] = cfg.slingshots.cooldown;
          this.counters.slingshotHits++;
          this.emit({ type: 'slingshot', ball: b.id, index: info.index });
        }
        break;
      }
      case 'flipper':
        b.skillArmed = false;
        this.counters.flipperHits++;
        break;
      case 'ramp':
        b.skillArmed = false;
        break;
    }
  }

  /** 高架入口／頂點／出口閘門與技巧路線閘門 */
  private trackRoutes(b: Ball, p0: V3, p1: V3): void {
    const g = this.geom;
    g.ramps.forEach((r, ri) => {
      const dir = (gate: RampGate) => crossGate(gate, p0, p1);
      const e = dir(r.entry);
      if (e > 0 && b.rampStage[ri] === 0) {
        b.rampStage[ri] = 1;
        this.emit({ type: 'rampEnter', ball: b.id, ramp: r.id });
      } else if (e < 0 && b.rampStage[ri] > 0) {
        b.rampStage[ri] = 0;
        this.emit({ type: 'rampAbort', ball: b.id, ramp: r.id });
      }
      const m = dir(r.mid);
      if (m > 0 && b.rampStage[ri] === 1) b.rampStage[ri] = 2;
      else if (m < 0 && b.rampStage[ri] === 2) b.rampStage[ri] = 1;
      const x = dir(r.exit);
      if (x > 0 && b.rampStage[ri] === 2) {
        b.rampStage[ri] = 0;
        this.counters.rampCompletions++;
        this.emit({ type: 'ramp', ball: b.id, ramp: r.id });
      }
    });
    // 轉輪：下層球穿過轉片線段（不分方向）
    const sp = this.cfg.spinner;
    if (
      b.phase === 'play' &&
      p1.y < sp.maxBallY &&
      p0.y < sp.maxBallY &&
      this.time - b.spinnerAt >= sp.cooldown &&
      segmentsIntersect(p0.x, p0.z, p1.x, p1.z, sp.x0, sp.z, sp.x1, sp.z)
    ) {
      b.spinnerAt = this.time;
      const vz = (p1.z - p0.z) / this.dt;
      const spins = Math.max(1, Math.min(sp.maxSpins, Math.round(Math.abs(vz) / sp.speedPerSpin)));
      const dir = vz < 0 ? -1 : 1;
      this.counters.spins += spins;
      // 畫面：讓轉片在約 1 秒內轉完這些圈（指數衰減的初速 ≈ 圈數 × -ln(decay)）
      this.spinnerRate = -dir * spins * -Math.log(sp.spinDecay);
      this.emit({ type: 'spinner', ball: b.id, spins, dir });
    }
    if (b.skillArmed && b.phase === 'play') {
      const sg = g.skillGate;
      if (p1.z > p0.z && segmentsIntersect(p0.x, p0.z, p1.x, p1.z, sg.a[0], sg.a[1], sg.b[0], sg.b[1]) && p1.y < 3) {
        b.skillArmed = false;
        this.emit({ type: 'skillShot', ball: b.id });
      }
    }
    if (this.cfg.rollovers.enabled && b.phase === 'play') {
      const ro = this.cfg.rollovers;
      if (p0.y < ro.maxBallY && p1.y < ro.maxBallY) {
        for (const r of g.rollovers) {
          if (b.rolloverCd[r.index] <= 0 && segmentsIntersect(p0.x, p0.z, p1.x, p1.z, r.a[0], r.a[1], r.b[0], r.b[1])) {
            b.rolloverCd[r.index] = ro.cooldown;
            this.counters.rolloverHits++;
            this.emit({ type: 'rollover', ball: b.id, index: r.index });
          }
        }
      }
    }
    if (this.cfg.slingshots.enabled && b.phase === 'play' && p1.y < this.cfg.slingshots.height + 1) {
      const band = this.cfg.ball.radius + 0.26;
      for (let i = 0; i < g.slingshots.length; i++) {
        if (b.slingshotCd[i] > 0) continue;
        const s = g.slingshots[i];
        const dx = s.kickB[0] - s.kickA[0];
        const dz = s.kickB[1] - s.kickA[1];
        const len = Math.hypot(dx, dz) || 1;
        const along = ((p1.x - s.kickA[0]) * dx + (p1.z - s.kickA[1]) * dz) / len;
        if (along < 0.1 || along > len - 0.1) continue;
        const d1 = (p1.x - s.kickA[0]) * s.nx + (p1.z - s.kickA[1]) * s.nz;
        if (d1 > 0 && d1 <= band) {
          b.skillArmed = false;
          if (this.kickFromSlingshot(b, i)) {
            b.slingshotCd[i] = this.cfg.slingshots.cooldown;
            this.counters.slingshotHits++;
            this.emit({ type: 'slingshot', ball: b.id, index: i });
          }
        }
      }
    }
    if (this.cfg.outlanes.kickback.enabled && b.phase === 'play' && p1.y < 3 && p1.z > p0.z && b.kickbackCd <= 0) {
      const kbCfg = this.cfg.outlanes.kickback;
      for (const kb of g.kickbacks) {
        if (!this.kickbackArmed[kb.index]) continue;
        if (segmentsIntersect(p0.x, p0.z, p1.x, p1.z, kb.a[0], kb.a[1], kb.b[0], kb.b[1])) {
          this.kickbackArmed[kb.index] = false;
          b.kickbackCd = kbCfg.cooldown;
          b.skillArmed = false;
          this.counters.kickbacks++;
          b.body.setLinvel({ x: kb.signX * kbCfg.kickVx, y: 0, z: kbCfg.kickVz }, true);
          this.emit({ type: 'kickback', ball: b.id, side: kb.side, index: kb.index });
          break;
        }
      }
    }
  }

  /** 若球撞擊的是 Slingshot 主動彈射邊前側則踢擊並回傳 true */
  private kickFromSlingshot(b: Ball, index: number): boolean {
    const s = this.geom.slingshots[index];
    if (!s) return false;
    const p = b.body.translation();
    const dx = s.kickB[0] - s.kickA[0];
    const dz = s.kickB[1] - s.kickA[1];
    const len = Math.hypot(dx, dz) || 1;
    const tx = dx / len;
    const tz = dz / len;
    const rx = p.x - s.kickA[0];
    const rz = p.z - s.kickA[1];
    const along = rx * tx + rz * tz;
    const normalDist = rx * s.nx + rz * s.nz;
    // 僅主動彈射面（非兩側直角壁／底壁）才觸發電磁踢擊
    if (along < -0.5 || along > len + 0.5 || normalDist <= 0.1 || normalDist > this.cfg.ball.radius + 1.4) {
      return false;
    }
    const v = b.body.linvel();
    const vn = v.x * s.nx + v.z * s.nz;
    const kick = this.cfg.slingshots.kickSpeed;
    if (vn < kick) {
      const add = kick - vn;
      b.body.setLinvel({ x: v.x + s.nx * add, y: v.y, z: v.z + s.nz * add }, true);
    }
    return true;
  }

  private targetsClearOfBalls(): boolean {
    const clearR = this.cfg.targets.resetClearRadius;
    for (const b of this.balls) {
      const p = b.body.translation();
      if (p.y > 4) continue;
      for (const t of this.geom.targets) {
        if (Math.hypot(p.x - t.x, p.z - t.z) < clearR) return false;
      }
    }
    return true;
  }

  private kickFromBumper(b: Ball, index: number): void {
    const bp = this.geom.bumpers[index];
    const p = b.body.translation();
    const v = b.body.linvel();
    let nx = p.x - bp.x;
    let nz = p.z - bp.z;
    const len = Math.hypot(nx, nz) || 1;
    nx /= len;
    nz /= len;
    const radial = v.x * nx + v.z * nz;
    const kick = this.cfg.bumpers.kickSpeed;
    if (radial < kick) {
      const add = kick - radial;
      b.body.setLinvel({ x: v.x + nx * add, y: v.y, z: v.z + nz * add }, true);
    }
  }

  private isOutOfBounds(p: V3): boolean {
    const g = this.geom;
    const m = 0.25;
    return (
      p.x < -g.halfW - m ||
      p.x > g.halfW + m ||
      p.z < -g.halfL - m ||
      p.z > g.halfL + m ||
      p.y < -0.5 ||
      p.y > this.cfg.table.glassHeight + 0.5 ||
      !Number.isFinite(p.x + p.y + p.z)
    );
  }

  /**
   * 穿透監測：
   *  - 固定物（牆、高架、彈跳柱、目標…）：球心本步位移射線打到任何固定碰撞體 → tunnel；
   *    球心落在任何固定或運動學碰撞體內 → penetration。
   *  - 擋板（會動，射線不適用）：在擋板局部座標，球心由一側換到另一側（都在長度範圍內）→ tunnel。
   */
  private monitor(b: Ball, p0: V3, p1: V3): void {
    const hit = this.phys.sweepHit(p0, p1);
    if (hit) {
      this.counters.tunnels++;
      this.log('tunnel', b.id, `${hit.id} ${fmt(p0)}→${fmt(p1)}`);
      return;
    }
    const inside = this.phys.pointInside(p1);
    if (inside) {
      this.counters.penetrations++;
      this.log('penetration', b.id, `${inside.id} ${fmt(p1)}`);
      return;
    }
    if (p1.y > this.cfg.flipper.height + 1 && p0.y > this.cfg.flipper.height + 1) return;
    for (let i = 0; i < 2; i++) {
      const spec = this.geom.flippers[i];
      const a0 = toLocal(p0, spec.pivot, this.prevFlipperAngles[i]);
      const a1 = toLocal(p1, spec.pivot, this.flipperAngles[i]);
      const inSpan = (u: number) => u > 0 && u < spec.length;
      if (inSpan(a0.u) && inSpan(a1.u) && Math.sign(a0.v) !== Math.sign(a1.v) && a0.v !== 0) {
        this.counters.tunnels++;
        this.log('tunnel', b.id, `flipper-${spec.side} ${fmt(p0)}→${fmt(p1)}`);
        return;
      }
    }
  }
}

/** 球心本步是否穿過閘門：+1 順向、-1 逆向、0 沒穿過 */
function crossGate(gate: RampGate, p0: V3, p1: V3): number {
  const yMid = (p0.y + p1.y) / 2;
  if (yMid < gate.y - 0.6 || yMid > gate.y + 4) return 0;
  if (!segmentsIntersect(p0.x, p0.z, p1.x, p1.z, gate.a[0], gate.a[1], gate.b[0], gate.b[1])) return 0;
  const d = (p1.x - p0.x) * gate.tx + (p1.z - p0.z) * gate.tz;
  return d > 0 ? 1 : d < 0 ? -1 : 0;
}

function fmt(p: V3): string {
  return `(${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)})`;
}

function toLocal(p: V3, pivot: readonly [number, number], angle: number): { u: number; v: number } {
  const dx = p.x - pivot[0];
  const dz = p.z - pivot[1];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { u: dx * c + dz * s, v: -dx * s + dz * c };
}

export function segmentsIntersect(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): boolean {
  const d1 = cross(cx, cz, dx, dz, ax, az);
  const d2 = cross(cx, cz, dx, dz, bx, bz);
  const d3 = cross(ax, az, bx, bz, cx, cz);
  const d4 = cross(ax, az, bx, bz, dx, dz);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function cross(ax: number, az: number, bx: number, bz: number, px: number, pz: number): number {
  return (bx - ax) * (pz - az) - (bz - az) * (px - ax);
}
