/**
 * gameRules：球輪、計分、目標燈、技巧路線、雙球。只吃 Simulation 的事件，
 * 透過 RulesHost 要求送球／放球，不碰物理細節、輸入或渲染。
 */
import { tableConfig, type TableConfig } from '../tableConfig';
import type { GameEvent } from '../sim/simulation';

export interface RulesHost {
  /** 場上（含發射道）目前的球數 */
  ballsOnTable(): number;
  /** 在場上且不在發射道的球數 */
  ballsInPlay(): number;
  /** 安排 delay 秒後送下一顆球到發射道；armSkill = 這顆球可觸發技巧路線 */
  scheduleServe(delay: number, armSkill: boolean): void;
  /** 由側道放出雙球的第二顆球 */
  releaseExtraBall(): void;
}

export type GameState = 'playing' | 'gameOver';

export interface ScorePopup {
  text: string;
  points: number;
  t: number;
}

export interface RulesStats {
  ballsLost: number;
  multiballStarts: number;
  rampCompletions: Record<string, number>;
  skillShots: number;
  targetHits: number;
  bumperHits: number;
}

export class GameRules {
  readonly cfg: TableConfig;
  state: GameState = 'playing';
  score = 0;
  best = 0;
  /** 目前第幾球（1..ballsPerGame） */
  ball = 1;
  lights: boolean[];
  multiball = false;
  popups: ScorePopup[] = [];
  stats: RulesStats = this.freshStats();
  time = 0;

  constructor(cfg: TableConfig = tableConfig) {
    this.cfg = cfg;
    this.lights = cfg.targets.items.map(() => false);
  }

  private freshStats(): RulesStats {
    return { ballsLost: 0, multiballStarts: 0, rampCompletions: {}, skillShots: 0, targetHits: 0, bumperHits: 0 };
  }

  get ballsPerGame(): number {
    return this.cfg.rules.ballsPerGame;
  }

  get ballsLeft(): number {
    return this.state === 'gameOver' ? 0 : this.ballsPerGame - this.ball + 1;
  }

  get allLit(): boolean {
    return this.lights.every(Boolean);
  }

  /** 新的一局（保留最高分） */
  reset(): void {
    this.state = 'playing';
    this.score = 0;
    this.ball = 1;
    this.lights = this.lights.map(() => false);
    this.multiball = false;
    this.popups = [];
    this.stats = this.freshStats();
  }

  /** 目前倍率：雙球啟動後、兩顆球都在檯上時 ×2 */
  multiplier(host: RulesHost): number {
    return this.multiball && host.ballsInPlay() >= 2 ? this.cfg.rules.multiballMultiplier : 1;
  }

  private award(base: number, label: string, host: RulesHost): void {
    if (this.state !== 'playing') return;
    const m = this.multiplier(host);
    const pts = base * m;
    this.score += pts;
    this.best = Math.max(this.best, this.score);
    this.popups.push({ text: m > 1 ? `${label} ×${m}` : label, points: pts, t: this.time });
    if (this.popups.length > 6) this.popups.shift();
  }

  handle(e: GameEvent, host: RulesHost): void {
    const sc = this.cfg.rules.scores;
    switch (e.type) {
      case 'bumper':
        this.stats.bumperHits++;
        this.award(sc.bumper, '彈跳柱', host);
        break;
      case 'target':
        this.stats.targetHits++;
        this.award(sc.target, `目標 ${e.index + 1}`, host);
        // 雙球期間不累積下一次啟動
        if (!this.multiball) this.lights[e.index] = true;
        break;
      case 'skillShot':
        this.stats.skillShots++;
        this.award(sc.skillShot, '技巧路線', host);
        break;
      case 'ramp': {
        this.stats.rampCompletions[e.ramp] = (this.stats.rampCompletions[e.ramp] ?? 0) + 1;
        // 本次右坡照原倍率計分（在放出第二顆球之前）
        this.award(sc.ramp, e.ramp === 'left' ? '左環形高架' : '右直坡', host);
        if (e.ramp === 'right' && this.allLit && !this.multiball && this.state === 'playing') {
          this.multiball = true;
          this.lights = this.lights.map(() => false);
          this.stats.multiballStarts++;
          this.popups.push({ text: '雙球！', points: 0, t: this.time });
          host.releaseExtraBall();
        }
        break;
      }
      case 'drain':
        this.onDrain(host);
        break;
    }
  }

  private onDrain(host: RulesHost): void {
    if (this.state !== 'playing') return;
    if (host.ballsOnTable() > 0) {
      // 還有球在檯上：雙球結束、倍率回到 ×1，不扣球輪
      this.multiball = false;
      return;
    }
    // 最後一顆球也落下：扣一個球輪，清掉未完成的燈號
    this.stats.ballsLost++;
    this.multiball = false;
    this.lights = this.lights.map(() => false);
    if (this.ball >= this.ballsPerGame) {
      this.state = 'gameOver';
      this.best = Math.max(this.best, this.score);
    } else {
      this.ball++;
      host.scheduleServe(this.cfg.drain.resetDelay, true);
    }
  }

  tick(dt: number): void {
    this.time += dt;
    this.popups = this.popups.filter((p) => this.time - p.t < 2.5);
  }
}
