/**
 * Game：把 Simulation（物理與事件）和 GameRules（計分與球輪）接起來的薄殼。
 * main.ts、測試、開發入口都透過它推進一局。
 */
import { tableConfig, type TableConfig } from '../tableConfig';
import { Simulation, type Controls, type GameEvent } from '../sim/simulation';
import { GameRules, type RuleEvent, type RulesHost } from './rules';

export type { RuleEvent };

const IDLE: Controls = { left: false, right: false, launch: false };

export class Game implements RulesHost {
  readonly sim: Simulation;
  readonly rules: GameRules;
  /** 最近處理過的遊戲事件（測試與 HUD 用） */
  history: (GameEvent & { t: number })[] = [];
  private serveTimer = -1;
  private pendingReleases = 0;
  /** 多球放球次數（輪流用 multiballReleases 的位置） */
  private releaseCount = 0;
  private pendingAutoLaunch = false;
  private autoPlungerTimer = 0;

  constructor(cfg: TableConfig = tableConfig) {
    this.sim = new Simulation(cfg);
    this.rules = new GameRules(cfg);
    this.sim.skillArmedOnServe = true;
    this.sim.serveBall();
  }

  get cfg(): TableConfig {
    return this.sim.cfg;
  }

  takeRuleEvents(): RuleEvent[] {
    return this.rules.takeEvents();
  }

  // ---- RulesHost ----
  ballsOnTable(): number {
    return this.sim.balls.length + this.pendingReleases + (this.serveTimer >= 0 ? 1 : 0);
  }

  resetTargets(safe = false): void {
    if (safe) this.sim.requestSafeTargetReset();
    else this.sim.resetTargets();
  }

  ballsInPlay(): number {
    return this.sim.balls.filter((b) => b.phase === 'play').length;
  }

  scheduleServe(delay: number, armSkill: boolean, autoLaunch = false): void {
    this.serveTimer = delay;
    this.sim.skillArmedOnServe = armSkill;
    this.pendingAutoLaunch = autoLaunch && this.cfg.autoPlunger.enabled;
    this.autoPlungerTimer = 0;
    this.sim.autoPlungerCharge = 0;
  }

  releaseExtraBall(): void {
    this.pendingReleases++;
    this.tryRelease();
  }

  lockBall(ball: number, delay: number): void {
    const b = this.sim.balls.find((x) => x.id === ball);
    if (b) this.sim.removeBall(b);
    this.scheduleServe(delay, false, true);
  }

  private tryRelease(): void {
    const at = this.cfg.rules.multiballReleases;
    while (this.pendingReleases > 0) {
      if (!this.sim.releaseBall(at[this.releaseCount % at.length])) return;
      this.releaseCount++;
      this.pendingReleases--;
    }
  }

  /** 新的一局 */
  newGame(): void {
    this.sim.removeAllBalls();
    this.sim.resetTargets();
    this.rules.reset();
    this.serveTimer = -1;
    this.pendingReleases = 0;
    this.releaseCount = 0;
    this.pendingAutoLaunch = false;
    this.autoPlungerTimer = 0;
    this.sim.autoPlungerCharge = 0;
    this.history = [];
    this.sim.skillArmedOnServe = true;
    this.sim.serveBall();
  }

  /** 開發用：把球重設回發射道，不扣球輪、不動分數 */
  devResetBall(): void {
    this.sim.removeAllBalls();
    this.sim.resetTargets();
    this.pendingReleases = 0;
    this.serveTimer = -1;
    this.pendingAutoLaunch = false;
    this.autoPlungerTimer = 0;
    this.sim.autoPlungerCharge = 0;
    this.rules.multiball = false;
    this.sim.serveBall();
  }

  /** 搖檯（遊戲結束後、傾斜後無效）；生效時累積傾斜計量 */
  nudge(dir: 'up' | 'left' | 'right'): boolean {
    if (this.rules.state !== 'playing' || this.rules.tilted) return false;
    if (!this.sim.nudge(dir)) return false;
    this.rules.onNudge();
    return true;
  }

  /** 開發用：清掉場上的球，在指定位置放一顆場上的球（不扣球輪；分數照常計） */
  devPlace(pos: readonly [number, number], vel: readonly [number, number]): void {
    this.pendingReleases = 0;
    this.serveTimer = -1;
    this.pendingAutoLaunch = false;
    this.autoPlungerTimer = 0;
    this.sim.autoPlungerCharge = 0;
    this.rules.multiball = false;
    const r = this.cfg.ball.radius;
    this.sim.placeInPlay({ x: pos[0], y: r, z: pos[1] }, { x: vel[0], y: 0, z: vel[1] });
  }

  dispose(): void {
    this.sim.phys.free();
  }

  /** 開發用：點亮鎖球燈 */
  devLightLock(): void {
    this.rules.lockLit = true;
  }

  /** 開發用：直接開始重力風暴 */
  devWizard(): void {
    this.rules.devStartWizard();
  }

  /** 開發用：三個目標燈全亮（雙球中不動作） */
  devLightAll(): void {
    if (!this.rules.multiball) this.rules.lights = this.rules.lights.map(() => true);
  }

  step(controls: Controls = IDLE): (GameEvent & { t: number })[] {
    let c = controls;
    if (this.rules.state === 'gameOver') c = { ...c, launch: false };
    // 傾斜：擋板失效，直到這個球輪的球全部落下
    if (this.rules.tilted) c = { ...c, left: false, right: false };
    const kbLive = this.rules.state === 'playing' && !this.rules.tilted;
    this.sim.kickbackArmed[0] = kbLive && this.rules.kickbacks[0];
    this.sim.kickbackArmed[1] = kbLive && this.rules.kickbacks[1];
    this.sim.step(c);
    const emitted: (GameEvent & { t: number })[] = [];
    for (const e of this.sim.takeGameEvents()) {
      const stamped = { ...e, t: this.sim.time };
      emitted.push(stamped);
      this.history.push(stamped);
      if (this.history.length > 500) this.history.shift();
      this.rules.handle(e, this);
    }
    if (this.pendingReleases > 0) this.tryRelease();
    if (this.serveTimer >= 0) {
      this.serveTimer -= this.sim.dt;
      if (this.serveTimer < 0) {
        this.serveTimer = -1;
        if (this.rules.state === 'playing') this.sim.serveBall();
      }
    }
    if (this.pendingAutoLaunch && this.rules.state === 'playing' && this.sim.readyBall) {
      if (c.launch || this.sim.charge > 0) {
        this.pendingAutoLaunch = false;
        this.autoPlungerTimer = 0;
        this.sim.autoPlungerCharge = 0;
      } else {
        const ap = this.cfg.autoPlunger;
        this.autoPlungerTimer += this.sim.dt;
        this.sim.autoPlungerCharge = ap.delay > 0 ? Math.min(1, this.autoPlungerTimer / ap.delay) : 1;
        if (this.autoPlungerTimer >= ap.delay) {
          this.pendingAutoLaunch = false;
          this.autoPlungerTimer = 0;
          this.sim.autoPlungerCharge = 0;
          this.sim.launchWithSpeed(ap.speed);
          this.rules.notifyAutoLaunch();
        }
      }
    } else if (!this.pendingAutoLaunch && this.sim.autoPlungerCharge !== 0) {
      this.sim.autoPlungerCharge = 0;
    }
    this.rules.tick(this.sim.dt);
    return emitted;
  }
}
