/**
 * gameRules：球輪、計分、目標燈、技巧路線、雙球，以及 M3 的球保護、傾斜、高架連續、任務、加球、球輪結算。
 * 只吃 Simulation 的事件（和 Game 轉來的搖檯），透過 RulesHost 要求送球／放球，不碰物理細節、輸入或渲染。
 * 所有時間都用模擬時間（tick 累加），所以無頭測試與瀏覽器行為一致。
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
  ballSaves: number;
  tiltWarnings: number;
  tilts: number;
  missionsCompleted: number;
  extraBalls: number;
  maxCombo: number;
  /** 球輪結算加過的總分 */
  bonusTotal: number;
}

/** 這個球輪累積、要在結算時計分的次數 */
interface RoundCounts {
  bumper: number;
  target: number;
  ramp: number;
  skillShot: number;
}

export interface MissionView {
  label: string;
  progress: number;
  n: number;
}

export class GameRules {
  readonly cfg: TableConfig;
  state: GameState = 'playing';
  score = 0;
  best = 0;
  /** 目前第幾球（1..totalBalls） */
  ball = 1;
  lights: boolean[];
  multiball = false;
  popups: ScorePopup[] = [];
  stats: RulesStats = this.freshStats();
  time = 0;

  // ---- M3 ----
  /** 本局拿到的加球數 */
  extraBalls = 0;
  /** 球保護到期的時間（-1＝沒有在保護） */
  saveUntil = -1;
  /** 本球輪的球保護已經開始過（或用掉了） */
  private saveStarted = false;
  tiltMeter = 0;
  /** 本球輪的傾斜警告次數 */
  tiltWarnings = 0;
  tilted = false;
  combo = 0;
  private lastRampAt = -1;
  missionIndex = 0;
  /** 本局完成的任務數（決定結算倍率與加球） */
  missionsDone = 0;
  private missionCounts: Record<string, number> = {};
  private missionMaxCombo = 0;
  private round: RoundCounts = GameRules.freshRound();
  /** 最近一次球輪結算（HUD 顯示用） */
  lastBonus: { base: number; x: number; total: number; t: number; tilted: boolean } | null = null;

  constructor(cfg: TableConfig = tableConfig) {
    this.cfg = cfg;
    this.lights = cfg.targets.items.map(() => false);
  }

  private freshStats(): RulesStats {
    return {
      ballsLost: 0,
      multiballStarts: 0,
      rampCompletions: {},
      skillShots: 0,
      targetHits: 0,
      bumperHits: 0,
      ballSaves: 0,
      tiltWarnings: 0,
      tilts: 0,
      missionsCompleted: 0,
      extraBalls: 0,
      maxCombo: 0,
      bonusTotal: 0,
    };
  }

  private static freshRound(): RoundCounts {
    return { bumper: 0, target: 0, ramp: 0, skillShot: 0 };
  }

  get ballsPerGame(): number {
    return this.cfg.rules.ballsPerGame;
  }

  /** 本局總球輪數（含加球） */
  get totalBalls(): number {
    return this.ballsPerGame + this.extraBalls;
  }

  get ballsLeft(): number {
    return this.state === 'gameOver' ? 0 : this.totalBalls - this.ball + 1;
  }

  get allLit(): boolean {
    return this.lights.every(Boolean);
  }

  /** 球保護是否有效中 */
  get saveActive(): boolean {
    return this.saveUntil >= 0 && this.time <= this.saveUntil && !this.tilted && this.state === 'playing';
  }

  /** 球保護剩餘秒數（0＝沒有） */
  get saveRemaining(): number {
    return this.saveActive ? this.saveUntil - this.time : 0;
  }

  /** 球輪結算倍率：1 + 本局完成的任務數，上限 maxBonusX */
  get bonusX(): number {
    return Math.min(this.cfg.rules.missions.maxBonusX, 1 + this.missionsDone);
  }

  /** 目前這個球輪結算時會加的分數（未乘倍率前）；傾斜時 0 */
  get pendingBonusBase(): number {
    if (this.tilted) return 0;
    const b = this.cfg.rules.endBonus;
    const r = this.round;
    return r.bumper * b.bumper + r.target * b.target + r.ramp * b.ramp + r.skillShot * b.skillShot;
  }

  get mission(): MissionView {
    const m = this.cfg.rules.missions.list[this.missionIndex];
    return { label: m.label, progress: Math.min(m.n, this.missionProgress()), n: m.n };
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
    this.extraBalls = 0;
    this.missionIndex = 0;
    this.missionsDone = 0;
    this.lastBonus = null;
    this.startMission();
    this.resetRound();
  }

  /** 每個球輪開始時清掉的狀態 */
  private resetRound(): void {
    this.saveUntil = -1;
    this.saveStarted = false;
    this.tiltMeter = 0;
    this.tiltWarnings = 0;
    this.tilted = false;
    this.combo = 0;
    this.lastRampAt = -1;
    this.round = GameRules.freshRound();
  }

  private startMission(): void {
    this.missionCounts = {};
    this.missionMaxCombo = 0;
  }

  /** 目前倍率：雙球啟動後、兩顆球都在檯上時 ×2 */
  multiplier(host: RulesHost): number {
    return this.multiball && host.ballsInPlay() >= 2 ? this.cfg.rules.multiballMultiplier : 1;
  }

  private popup(text: string, points = 0): void {
    this.popups.push({ text, points, t: this.time });
    if (this.popups.length > 6) this.popups.shift();
  }

  /** 加分；multiplied＝套用雙球倍率。傾斜或遊戲結束時不計分 */
  private award(base: number, label: string, host: RulesHost | null, multiplied = true): void {
    if (this.state !== 'playing' || this.tilted) return;
    const m = multiplied && host ? this.multiplier(host) : 1;
    const pts = base * m;
    this.score += pts;
    this.best = Math.max(this.best, this.score);
    this.popup(m > 1 ? `${label} ×${m}` : label, pts);
  }

  handle(e: GameEvent, host: RulesHost): void {
    const sc = this.cfg.rules.scores;
    const live = this.state === 'playing' && !this.tilted;
    switch (e.type) {
      case 'enterPlay':
        // 每個球輪第一次進場時開始球保護
        if (this.state === 'playing' && !this.saveStarted && !this.tilted) {
          this.saveStarted = true;
          this.saveUntil = this.time + this.cfg.rules.ballSave.seconds;
        }
        break;
      case 'bumper':
        this.stats.bumperHits++;
        this.award(sc.bumper, '彈跳柱', host);
        if (live) {
          this.round.bumper++;
          this.count('bumper');
        }
        break;
      case 'target':
        this.stats.targetHits++;
        this.award(sc.target, `目標 ${e.index + 1}`, host);
        // 雙球期間不累積下一次啟動；傾斜時不亮燈
        if (!this.multiball && !this.tilted) this.lights[e.index] = true;
        if (live) {
          this.round.target++;
          this.count('target');
        }
        break;
      case 'skillShot':
        this.stats.skillShots++;
        this.award(sc.skillShot, '技巧路線', host);
        if (live) {
          this.round.skillShot++;
          this.count('skill');
        }
        break;
      case 'ramp': {
        this.stats.rampCompletions[e.ramp] = (this.stats.rampCompletions[e.ramp] ?? 0) + 1;
        // 本次右坡照原倍率計分（在放出第二顆球之前）
        this.award(sc.ramp, e.ramp === 'left' ? '左環形高架' : '右直坡', host);
        if (live) {
          this.round.ramp++;
          this.onRampCombo(host);
          this.count(`ramp:${e.ramp}`);
        }
        if (e.ramp === 'right' && this.allLit && !this.multiball && live) {
          this.multiball = true;
          this.lights = this.lights.map(() => false);
          this.stats.multiballStarts++;
          this.popup('雙球！');
          host.releaseExtraBall();
        }
        break;
      }
      case 'drain':
        this.onDrain(host);
        break;
    }
  }

  private onRampCombo(host: RulesHost): void {
    const c = this.cfg.rules.combo;
    this.combo = this.lastRampAt >= 0 && this.time - this.lastRampAt <= c.window ? this.combo + 1 : 1;
    this.lastRampAt = this.time;
    this.stats.maxCombo = Math.max(this.stats.maxCombo, this.combo);
    this.missionMaxCombo = Math.max(this.missionMaxCombo, this.combo);
    if (this.combo >= 2) this.award(c.bonusPerStep * (this.combo - 1), `連續高架 ×${this.combo}`, host);
  }

  // ---- 任務 ----
  private count(key: string): void {
    this.missionCounts[key] = (this.missionCounts[key] ?? 0) + 1;
    this.checkMission();
  }

  private missionProgress(): number {
    const m = this.cfg.rules.missions.list[this.missionIndex];
    const c = this.missionCounts;
    switch (m.kind) {
      case 'ramps':
        return Math.min(c['ramp:left'] ?? 0, c['ramp:right'] ?? 0);
      case 'combo':
        return this.missionMaxCombo;
      default:
        return c[m.kind] ?? 0;
    }
  }

  private checkMission(): void {
    const ms = this.cfg.rules.missions;
    const m = ms.list[this.missionIndex];
    if (this.missionProgress() < m.n) return;
    this.missionsDone++;
    this.stats.missionsCompleted++;
    this.award(ms.reward, `任務完成：${m.label}`, null, false);
    const eb = this.cfg.rules.extraBall;
    if (this.missionsDone === eb.atMission && this.extraBalls < eb.maxPerGame) {
      this.extraBalls++;
      this.stats.extraBalls++;
      this.popup('加一球！');
    }
    this.missionIndex = (this.missionIndex + 1) % ms.list.length;
    this.startMission();
  }

  // ---- 搖檯／傾斜 ----
  /** Game 在搖檯真的生效後呼叫 */
  onNudge(): void {
    if (this.state !== 'playing' || this.tilted) return;
    const t = this.cfg.rules.tilt;
    this.tiltMeter += t.perNudge;
    if (this.tiltMeter < t.warnAt) return;
    if (this.tiltWarnings >= t.warnings) {
      this.tilted = true;
      this.stats.tilts++;
      this.saveUntil = -1;
      this.combo = 0;
      this.popup('TILT 傾斜！');
    } else {
      this.tiltWarnings++;
      this.stats.tiltWarnings++;
      this.popup(`警告 ${this.tiltWarnings}/${t.warnings}`);
    }
  }

  // ---- 落球 ----
  private onDrain(host: RulesHost): void {
    if (this.state !== 'playing') return;
    if (host.ballsOnTable() > 0) {
      // 還有球在檯上：雙球結束、倍率回到 ×1，不扣球輪
      this.multiball = false;
      return;
    }
    this.multiball = false;
    if (this.saveActive) {
      // 球保護：不扣球輪，重新送球（不再有技巧路線，也不再保護）
      this.saveUntil = -1;
      this.stats.ballSaves++;
      this.combo = 0;
      this.lastRampAt = -1;
      this.popup('球保護！再來一次');
      host.scheduleServe(this.cfg.rules.ballSave.serveDelay, false);
      return;
    }
    // 最後一顆球也落下：球輪結算、扣一個球輪、清掉未完成的燈號
    const base = this.pendingBonusBase;
    const x = this.bonusX;
    const total = base * x;
    this.lastBonus = { base, x, total, t: this.time, tilted: this.tilted };
    if (total > 0) {
      this.score += total;
      this.stats.bonusTotal += total;
      this.popup(`結算 ${base.toLocaleString()} ×${x}`, total);
    }
    this.best = Math.max(this.best, this.score);
    this.stats.ballsLost++;
    this.lights = this.lights.map(() => false);
    this.resetRound();
    if (this.ball >= this.totalBalls) {
      this.state = 'gameOver';
    } else {
      this.ball++;
      host.scheduleServe(this.cfg.drain.resetDelay, true);
    }
  }

  tick(dt: number): void {
    this.time += dt;
    this.tiltMeter = Math.max(0, this.tiltMeter - this.cfg.rules.tilt.decayPerSec * dt);
    if (this.saveUntil >= 0 && this.time > this.saveUntil) this.saveUntil = -1;
    this.popups = this.popups.filter((p) => this.time - p.t < 2.5);
  }
}
