/**
 * gameRules：球輪、計分、目標燈、技巧路線、雙球，M3 的球保護、傾斜、高架連續、任務、加球、球輪結算，
 * 以及 M4 的轉輪、鎖球與三球、終極模式「重力風暴」。
 * 只吃 Simulation 的事件（和 Game 轉來的搖檯），透過 RulesHost 要求送球／放球，不碰物理細節、輸入或渲染。
 * 所有時間都用模擬時間（tick 累加），所以無頭測試與瀏覽器行為一致。
 */
import { tableConfig, type TableConfig } from '../tableConfig';
import type { GameEvent } from '../sim/simulation';

export interface RulesHost {
  /** 場上（含發射道）目前的球數 */
  ballsOnTable(): number;
  resetTargets(safe?: boolean): void;
  /** 在場上且不在發射道的球數 */
  ballsInPlay(): number;
  /** 安排 delay 秒後送下一顆球到發射道；armSkill = 這顆球可觸發技巧路線；autoLaunch = 是否由自動發球器擊發 */
  scheduleServe(delay: number, armSkill: boolean, autoLaunch?: boolean): void;
  /** 由側道放出一顆多球用的球（多次呼叫依序從左、右內回球道放出） */
  releaseExtraBall(): void;
  /** 鎖球：把這顆球從檯上收走，delay 秒後送一顆新球到發射道 */
  lockBall(ball: number, delay: number): void;
}

export type GameState = 'playing' | 'gameOver';

export type JackpotStage = 'idle' | 'ramp1' | 'ramp2' | 'targets';

export interface JackpotView {
  active: boolean;
  stage: JackpotStage;
  firstRamp: 'left' | 'right' | null;
  nextRamp: 'any' | 'left' | 'right' | null;
  targetsHit: readonly boolean[];
  loop: number;
  nextReward: number;
}

export type GuidePriority = 'none' | 'mission' | 'kickback' | 'lock' | 'multiball' | 'jackpot';

export interface TableGuideState {
  leftRamp: GuidePriority;
  rightRamp: GuidePriority;
  targets: GuidePriority;
  rollovers: GuidePriority;
  bumpers: GuidePriority;
  spinner: GuidePriority;
  kickbackNeedRecharge: boolean;
}

export interface ScorePopup {
  text: string;
  points: number;
  t: number;
}

/** 規則層產生的強型別事件（供音效、橫幅等表現層直接訂閱） */
export type RuleEvent =
  | { type: 'score'; source: GameEvent; base: number; multiplier: number; points: number }
  | { type: 'jackpot'; tier: 1 | 2 | 3; points: number; loop: number; source: GameEvent; banner: string }
  | { type: 'multiball'; balls: 2 | 3; banner: string }
  | { type: 'lockLit'; banner: string }
  | { type: 'lock'; locked: number; needed: number }
  | { type: 'combo'; combo: number }
  | { type: 'mission'; label: string; banner: string }
  | { type: 'extraBall'; banner: string }
  | { type: 'ballSave' }
  | { type: 'slingshot' }
  | { type: 'rollover'; index: number }
  | { type: 'rolloverClear'; banner: string }
  | { type: 'dropBankClear'; banner: string }
  | { type: 'kickback'; side: 'left' | 'right'; banner: string }
  | { type: 'kickbackLit'; banner: string }
  | { type: 'autoLaunch' }
  | { type: 'tiltWarn'; warnings: number }
  | { type: 'tilt'; banner: string }
  | { type: 'wizardStart'; banner: string }
  | { type: 'wizardEnd'; bonus: number }
  | { type: 'ballLost' }
  | { type: 'gameOver' };

export interface RulesStats {
  ballsLost: number;
  multiballStarts: number;
  rampCompletions: Record<string, number>;
  skillShots: number;
  targetHits: number;
  bumperHits: number;
  slingshotHits: number;
  rolloverHits: number;
  rolloverClears: number;
  dropBankClears: number;
  kickbacks: number;
  ballSaves: number;
  tiltWarnings: number;
  tilts: number;
  missionsCompleted: number;
  extraBalls: number;
  maxCombo: number;
  /** 球輪結算加過的總分 */
  bonusTotal: number;
  spins: number;
  locks: number;
  multiball3Starts: number;
  wizardStarts: number;
  /** 重力風暴結束時給的獎勵總分 */
  wizardBonus: number;
  jackpots: number;
  superJackpots: number;
  /** 本局累計實際遊玩秒數（僅 playing 狀態累計） */
  playSeconds: number;
}

/** 這個球輪累積、要在結算時計分的次數 */
interface RoundCounts {
  bumper: number;
  target: number;
  ramp: number;
  skillShot: number;
  spin: number;
  lock: number;
  slingshot: number;
  rollover: number;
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
  rolloverLights: boolean[];
  rolloverBonusX = 0;
  kickbacks: [boolean, boolean];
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
  // ---- M4 ----
  /** 往下一次鎖球燈累積的轉輪圈數 */
  spinsTowardLock = 0;
  lockLit = false;
  /** 目前鎖住（收走、等著放出）的球數；跨球輪保留 */
  locked = 0;
  /** 目前多球數（含待釋放，2＝雙球、3＝三球；沒有多球時 0） */
  multiballBalls = 0;
  /** 重力風暴結束時間（-1＝沒有） */
  wizardUntil = -1;
  /** 重力風暴期間得到的分數（結束獎勵用） */
  wizardScore = 0;
  /** 最近一次球輪結算（HUD 顯示用） */
  lastBonus: { base: number; x: number; total: number; t: number; tilted: boolean } | null = null;
  private jackpotStage: JackpotStage = 'idle';
  private jackpotFirstRamp: 'left' | 'right' | null = null;
  private jackpotTargets: boolean[];
  private jackpotLoop = 0;
  private ruleEvents: RuleEvent[] = [];

  constructor(cfg: TableConfig = tableConfig) {
    this.cfg = cfg;
    this.lights = cfg.targets.items.map(() => false);
    this.jackpotTargets = cfg.targets.items.map(() => false);
    this.rolloverLights = cfg.rollovers.labels.map(() => false);
    const kbOn = cfg.outlanes.kickback.enabled && cfg.outlanes.kickback.startArmed;
    this.kickbacks = [kbOn, kbOn];
  }

  private freshStats(): RulesStats {
    return {
      ballsLost: 0,
      multiballStarts: 0,
      rampCompletions: {},
      skillShots: 0,
      targetHits: 0,
      bumperHits: 0,
      slingshotHits: 0,
      rolloverHits: 0,
      rolloverClears: 0,
      dropBankClears: 0,
      kickbacks: 0,
      ballSaves: 0,
      tiltWarnings: 0,
      tilts: 0,
      missionsCompleted: 0,
      extraBalls: 0,
      maxCombo: 0,
      bonusTotal: 0,
      spins: 0,
      locks: 0,
      multiball3Starts: 0,
      wizardStarts: 0,
      wizardBonus: 0,
      jackpots: 0,
      superJackpots: 0,
      playSeconds: 0,
    };
  }

  private static freshRound(): RoundCounts {
    return { bumper: 0, target: 0, ramp: 0, skillShot: 0, spin: 0, lock: 0, slingshot: 0, rollover: 0 };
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

  get wizardActive(): boolean {
    return this.wizardUntil >= 0 && this.state === 'playing';
  }

  get wizardRemaining(): number {
    return this.wizardActive ? Math.max(0, this.wizardUntil - this.time) : 0;
  }

  /** 球保護是否有效中 */
  get saveActive(): boolean {
    return this.saveUntil >= 0 && this.time <= this.saveUntil && !this.tilted && this.state === 'playing';
  }

  /** 球保護剩餘秒數（0＝沒有） */
  get saveRemaining(): number {
    return this.saveActive ? this.saveUntil - this.time : 0;
  }

  /** 球輪結算倍率：1 + 本局完成的任務數 + Rollover 倍率，上限 maxBonusX */
  get bonusX(): number {
    return Math.min(this.cfg.rules.missions.maxBonusX, 1 + this.missionsDone + this.rolloverBonusX);
  }

  /** 目前這個球輪結算時會加的分數（未乘倍率前）；傾斜時 0 */
  get pendingBonusBase(): number {
    if (this.tilted) return 0;
    const b = this.cfg.rules.endBonus;
    const r = this.round;
    return (
      r.bumper * b.bumper +
      r.target * b.target +
      r.ramp * b.ramp +
      r.skillShot * b.skillShot +
      r.spin * b.spin +
      r.lock * b.lock +
      r.slingshot * b.slingshot +
      r.rollover * b.rollover
    );
  }

  get mission(): MissionView {
    const m = this.cfg.rules.missions.list[this.missionIndex];
    return { label: m.label, progress: Math.min(m.n, this.missionProgress()), n: m.n };
  }

  get jackpot(): JackpotView {
    const jp = this.cfg.rules.jackpot;
    const active = this.multiball && !this.tilted && this.state === 'playing' && jp.enabled && this.jackpotStage !== 'idle';
    const nextRamp: JackpotView['nextRamp'] = !active
      ? null
      : this.jackpotStage === 'ramp1'
        ? 'any'
        : this.jackpotStage === 'ramp2'
          ? this.jackpotFirstRamp === 'left'
            ? 'right'
            : 'left'
          : null;
    const tier: 1 | 2 | 3 = this.jackpotStage === 'targets' ? 3 : this.jackpotStage === 'ramp2' ? 2 : 1;
    return {
      active,
      stage: active ? this.jackpotStage : 'idle',
      firstRamp: active ? this.jackpotFirstRamp : null,
      nextRamp,
      targetsHit: this.jackpotTargets,
      loop: this.jackpotLoop,
      nextReward: active ? this.jackpotReward(tier) : 0,
    };
  }

  guideState(): TableGuideState {
    const empty: TableGuideState = {
      leftRamp: 'none',
      rightRamp: 'none',
      targets: 'none',
      rollovers: 'none',
      bumpers: 'none',
      spinner: 'none',
      kickbackNeedRecharge: false,
    };
    if (this.state !== 'playing' || this.tilted) return empty;

    let { leftRamp, rightRamp, targets, rollovers, bumpers, spinner } = empty;

    // 1) 一般對局任務目標導引（重力風暴中不限制特定任務物件）
    if (!this.wizardActive) {
      const m = this.cfg.rules.missions.list[this.missionIndex];
      switch (m.kind) {
        case 'ramps':
          if ((this.missionCounts['ramp:left'] ?? 0) < m.n) leftRamp = 'mission';
          if ((this.missionCounts['ramp:right'] ?? 0) < m.n) rightRamp = 'mission';
          break;
        case 'ramp:left':
          leftRamp = 'mission';
          break;
        case 'ramp:right':
          rightRamp = 'mission';
          break;
        case 'combo':
          leftRamp = 'mission';
          rightRamp = 'mission';
          break;
        case 'bumper':
          bumpers = 'mission';
          break;
        case 'target':
          targets = 'mission';
          break;
        case 'spin':
          spinner = 'mission';
          break;
      }
    }

    // 2) Outlane 護盾待充能導引
    const kickbackNeedRecharge = this.cfg.outlanes.kickback.enabled && (!this.kickbacks[0] || !this.kickbacks[1]);
    if (kickbackNeedRecharge) {
      if (this.cfg.outlanes.kickback.rechargeOnRollover) rollovers = 'kickback';
      if (targets === 'none') targets = 'kickback';
    }

    // 3) 鎖球與雙球高架啟動就緒
    if (this.lockLit && !this.multiball) leftRamp = 'lock';
    if (this.allLit && !this.multiball) rightRamp = 'multiball';

    // 4) 多球 Jackpot 最高優先權
    const jp = this.jackpot;
    if (jp.active) {
      if (jp.stage === 'ramp1') {
        leftRamp = 'jackpot';
        rightRamp = 'jackpot';
      } else if (jp.stage === 'ramp2') {
        if (jp.nextRamp === 'left') leftRamp = 'jackpot';
        else if (jp.nextRamp === 'right') rightRamp = 'jackpot';
      } else if (jp.stage === 'targets') {
        targets = 'jackpot';
      }
    }

    return { leftRamp, rightRamp, targets, rollovers, bumpers, spinner, kickbackNeedRecharge };
  }

  /** 新的一局（保留最高分） */
  reset(): void {
    this.state = 'playing';
    this.score = 0;
    this.ball = 1;
    this.lights = this.lights.map(() => false);
    this.rolloverLights = this.rolloverLights.map(() => false);
    this.rolloverBonusX = 0;
    this.multiball = false;
    this.popups = [];
    this.stats = this.freshStats();
    this.extraBalls = 0;
    this.missionIndex = 0;
    this.missionsDone = 0;
    this.lastBonus = null;
    this.spinsTowardLock = 0;
    this.lockLit = false;
    this.locked = 0;
    this.multiballBalls = 0;
    this.wizardUntil = -1;
    this.wizardScore = 0;
    this.resetJackpot();
    this.ruleEvents = [];
    this.startMission();
    this.resetRound();
  }

  /** 取出並清空目前累積的規則事件 */
  takeEvents(): RuleEvent[] {
    const out = this.ruleEvents;
    this.ruleEvents = [];
    return out;
  }

  /** Auto-Plunger 自動擊發時通知表現層 */
  notifyAutoLaunch(): void {
    this.emitRule({ type: 'autoLaunch' });
  }

  private emitRule(e: RuleEvent): void {
    this.ruleEvents.push(e);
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
    const kbOn = this.cfg.outlanes.kickback.enabled && this.cfg.outlanes.kickback.startArmed;
    this.kickbacks = [kbOn, kbOn];
    this.round = GameRules.freshRound();
  }

  private startMission(): void {
    this.missionCounts = {};
    this.missionMaxCombo = 0;
  }

  /** 多球倍率：多球中 3 顆在檯 ×3、2 顆 ×2 */
  multiballX(host: RulesHost): number {
    if (!this.multiball) return 1;
    const n = host.ballsInPlay();
    if (n >= 3) return this.cfg.rules.lock.multiball3Multiplier;
    return n >= 2 ? this.cfg.rules.multiballMultiplier : 1;
  }

  /** 目前倍率：多球倍率 × 重力風暴倍率 */
  multiplier(host: RulesHost): number {
    return this.multiballX(host) * (this.wizardActive ? this.cfg.rules.wizard.multiplier : 1);
  }

  private popup(text: string, points = 0): void {
    this.popups.push({ text, points, t: this.time });
    if (this.popups.length > 6) this.popups.shift();
  }

  /** 加分；有來源的擊球把實際入帳分數交給漂浮提示。傾斜或遊戲結束時不計分 */
  private award(base: number, label: string, host: RulesHost | null, source?: GameEvent): void {
    if (this.state !== 'playing' || this.tilted) return;
    const m = host ? this.multiplier(host) : 1;
    const pts = base * m;
    this.score += pts;
    if (source) this.emitRule({ type: 'score', source, base, multiplier: m, points: pts });
    if (this.wizardActive) this.wizardScore += pts;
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
        this.award(sc.bumper, '彈跳柱', host, e);
        if (live) {
          this.round.bumper++;
          this.count('bumper');
        }
        break;
      case 'target':
        this.stats.targetHits++;
        this.award(sc.target, `目標 ${e.index + 1}`, host, e);
        // 雙球期間不累積下一次啟動；傾斜時不亮燈
        if (!this.multiball && !this.tilted) this.lights[e.index] = true;
        if (live) {
          this.round.target++;
          this.count('target');
          if (this.jackpot.active && this.jackpotStage === 'targets' && !this.jackpotTargets[e.index]) {
            this.jackpotTargets[e.index] = true;
            if (this.jackpotTargets.every(Boolean)) {
              this.awardJackpot(3, e);
              this.jackpotLoop++;
              this.jackpotStage = 'ramp1';
              this.jackpotFirstRamp = null;
              this.jackpotTargets.fill(false);
            }
          }
        }
        break;
      case 'slingshot':
        this.stats.slingshotHits++;
        this.award(sc.slingshot, '主動彈射', host, e);
        if (live) {
          this.round.slingshot++;
          this.emitRule({ type: 'slingshot' });
        }
        break;
      case 'rollover':
        this.stats.rolloverHits++;
        this.award(sc.rollover, `通道 ${this.cfg.rollovers.labels[e.index] ?? e.index + 1}`, host, e);
        if (live) {
          this.round.rollover++;
          this.rolloverLights[e.index] = true;
          this.emitRule({ type: 'rollover', index: e.index });
          if (this.rolloverLights.length > 0 && this.rolloverLights.every(Boolean)) {
            this.stats.rolloverClears++;
            this.rolloverBonusX++;
            this.rolloverLights = this.rolloverLights.map(() => false);
            this.award(sc.rolloverClear, `ABC 全亮！結算 ×${this.bonusX}`, host);
            this.emitRule({ type: 'rolloverClear', banner: `ABC 全亮！結算 ×${this.bonusX}` });
            if (this.cfg.outlanes.kickback.rechargeOnRollover) this.rechargeKickbacks();
          }
        }
        break;
      case 'laneShift':
        if (live && this.rolloverLights.length > 1) {
          if (e.dir < 0) {
            const first = this.rolloverLights[0];
            for (let i = 0; i < this.rolloverLights.length - 1; i++) this.rolloverLights[i] = this.rolloverLights[i + 1];
            this.rolloverLights[this.rolloverLights.length - 1] = first;
          } else {
            const last = this.rolloverLights[this.rolloverLights.length - 1];
            for (let i = this.rolloverLights.length - 1; i > 0; i--) this.rolloverLights[i] = this.rolloverLights[i - 1];
            this.rolloverLights[0] = last;
          }
        }
        break;
      case 'dropBankClear':
        this.stats.dropBankClears++;
        this.award(sc.dropClear, '目標組全倒！', host);
        if (live) {
          this.emitRule({ type: 'dropBankClear', banner: '目標組全倒！' });
          this.rechargeKickbacks();
        }
        break;
      case 'kickback':
        this.kickbacks[e.index] = false;
        this.stats.kickbacks++;
        this.award(sc.kickback, e.side === 'left' ? '左側護盾回彈' : '右側護盾回彈', host, e);
        if (live) {
          this.emitRule({
            type: 'kickback',
            side: e.side,
            banner: e.side === 'left' ? '左側護盾回彈！' : '右側護盾回彈！',
          });
        }
        break;
      case 'skillShot':
        this.stats.skillShots++;
        this.award(sc.skillShot, '技巧路線', host, e);
        if (live) {
          this.round.skillShot++;
          this.count('skill');
        }
        break;
      case 'spinner':
        this.stats.spins += e.spins;
        this.award(sc.spinnerPerSpin * e.spins, `轉輪 ${e.spins} 圈`, host, e);
        if (live) {
          this.round.spin += e.spins;
          this.count('spin', e.spins);
          if (!this.lockLit) {
            this.spinsTowardLock += e.spins;
            if (this.spinsTowardLock >= this.cfg.rules.lock.spinsToLight) {
              this.lockLit = true;
              this.popup('鎖球燈亮：打左環形高架');
              this.emitRule({ type: 'lockLit', banner: '鎖球燈亮：打左環形高架' });
            }
          }
        }
        break;
      case 'ramp': {
        const wasMultiball = this.multiball;
        this.stats.rampCompletions[e.ramp] = (this.stats.rampCompletions[e.ramp] ?? 0) + 1;
        // 本次右坡照原倍率計分（在放出第二顆球之前）
        this.award(sc.ramp, e.ramp === 'left' ? '左環形高架' : '右直坡', host, e);
        if (live) {
          this.round.ramp++;
          this.onRampCombo(host);
          this.count(`ramp:${e.ramp}`);
          if (wasMultiball) this.advanceJackpotOnRamp(e, host);
        }
        if (e.ramp === 'right' && this.allLit && !this.multiball && live) {
          this.multiball = true;
          this.multiballBalls = 2;
          this.lights = this.lights.map(() => false);
          this.stats.multiballStarts++;
          this.startJackpot();
          this.popup('雙球！');
          this.emitRule({ type: 'multiball', balls: 2, banner: '雙球！' });
          host.releaseExtraBall();
        }
        if (e.ramp === 'left' && this.lockLit && !this.multiball && live) this.lockBall(e.ball, host);
        break;
      }
      case 'drain':
        this.onDrain(host);
        break;
    }
  }

  private jackpotReward(tier: 1 | 2 | 3): number {
    const jp = this.cfg.rules.jackpot;
    const base = jp.stageScores[tier - 1] ?? 0;
    const mult = Math.min(jp.maxLoopMultiplier, 1 + this.jackpotLoop * jp.loopBonusRate);
    return Math.round(base * mult);
  }

  private startJackpot(): void {
    if (!this.cfg.rules.jackpot.enabled) return;
    this.jackpotStage = 'ramp1';
    this.jackpotFirstRamp = null;
    this.jackpotTargets.fill(false);
    this.jackpotLoop = 0;
  }

  private resetJackpot(): void {
    this.jackpotStage = 'idle';
    this.jackpotFirstRamp = null;
    this.jackpotTargets.fill(false);
    this.jackpotLoop = 0;
  }

  private awardJackpot(tier: 1 | 2 | 3, source: GameEvent): number {
    const points = this.jackpotReward(tier);
    const title = tier === 3 ? 'SUPER JACKPOT' : tier === 2 ? 'DOUBLE JACKPOT' : 'JACKPOT';
    const banner = `${title}! +${points.toLocaleString()}`;
    this.stats.jackpots++;
    if (tier === 3) this.stats.superJackpots++;
    this.award(points, title, null);
    this.emitRule({ type: 'jackpot', tier, points, loop: this.jackpotLoop, source, banner });
    return points;
  }

  private advanceJackpotOnRamp(e: Extract<GameEvent, { type: 'ramp' }>, host: RulesHost): void {
    if (!this.jackpot.active) return;
    if (e.ramp !== 'left' && e.ramp !== 'right') return;
    if (this.jackpotStage === 'ramp1') {
      this.awardJackpot(1, e);
      this.jackpotFirstRamp = e.ramp;
      this.jackpotStage = 'ramp2';
    } else if (this.jackpotStage === 'ramp2' && e.ramp !== this.jackpotFirstRamp) {
      this.awardJackpot(2, e);
      this.jackpotStage = 'targets';
      this.jackpotTargets.fill(false);
      if (this.cfg.targets.dropEnabled) host.resetTargets(true);
    }
  }

  private rechargeKickbacks(): void {
    if (!this.cfg.outlanes.kickback.enabled) return;
    if (this.kickbacks[0] && this.kickbacks[1]) return;
    this.kickbacks = [true, true];
    this.popup('護盾回彈已充能');
    this.emitRule({ type: 'kickbackLit', banner: '護盾回彈已充能！' });
  }

  // ---- 鎖球／三球 ----
  private lockBall(ball: number, host: RulesHost): void {
    const L = this.cfg.rules.lock;
    this.lockLit = false;
    this.spinsTowardLock = 0;
    this.locked++;
    this.stats.locks++;
    this.round.lock++;
    this.award(this.cfg.rules.scores.lock, `鎖球 ${this.locked}/${L.locksForMultiball}`, host);
    if (this.locked >= L.locksForMultiball) {
      // 鎖滿：這顆球不收，放出被鎖的球 → 三球
      this.locked = 0;
      this.multiball = true;
      this.multiballBalls = 3;
      this.stats.multiball3Starts++;
      this.startJackpot();
      this.popup('三球！');
      this.emitRule({ type: 'multiball', balls: 3, banner: '三球！' });
      for (let i = 0; i < L.locksForMultiball; i++) host.releaseExtraBall();
    } else {
      this.emitRule({ type: 'lock', locked: this.locked, needed: L.locksForMultiball });
      host.lockBall(ball, L.serveDelay);
    }
  }

  // ---- 重力風暴 ----
  /** 開發用：直接開始 */
  devStartWizard(): void {
    if (this.state === 'playing' && !this.tilted && !this.wizardActive) this.startWizard();
  }

  private startWizard(): void {
    const W = this.cfg.rules.wizard;
    this.wizardUntil = this.time + W.seconds;
    this.wizardScore = 0;
    this.stats.wizardStarts++;
    // 全程球保護
    this.saveStarted = true;
    this.saveUntil = this.wizardUntil;
    const banner = `${W.label}！擊球 ×${W.multiplier}`;
    this.popup(banner);
    this.emitRule({ type: 'wizardStart', banner });
  }

  private endWizard(paid: boolean): void {
    if (this.wizardUntil < 0) return;
    this.wizardUntil = -1;
    if (paid) {
      const bonus = Math.round(this.wizardScore * this.cfg.rules.wizard.completionBonusRate);
      if (bonus > 0 && this.state === 'playing' && !this.tilted) {
        this.score += bonus;
        this.stats.wizardBonus += bonus;
        this.best = Math.max(this.best, this.score);
        this.popup(`${this.cfg.rules.wizard.label}結束`, bonus);
        this.emitRule({ type: 'wizardEnd', bonus });
      }
    }
    this.wizardScore = 0;
  }

  private onRampCombo(host: RulesHost): void {
    const c = this.cfg.rules.combo;
    this.combo = this.lastRampAt >= 0 && this.time - this.lastRampAt <= c.window ? this.combo + 1 : 1;
    this.lastRampAt = this.time;
    this.stats.maxCombo = Math.max(this.stats.maxCombo, this.combo);
    this.missionMaxCombo = Math.max(this.missionMaxCombo, this.combo);
    if (this.combo >= 2) {
      this.award(c.bonusPerStep * (this.combo - 1), `連續高架 ×${this.combo}`, host);
      this.emitRule({ type: 'combo', combo: this.combo });
    }
  }

  // ---- 任務 ----
  private count(key: string, amount = 1): void {
    this.missionCounts[key] = (this.missionCounts[key] ?? 0) + amount;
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
    const banner = `任務完成：${m.label}`;
    this.award(ms.reward, banner, null);
    this.emitRule({ type: 'mission', label: m.label, banner });
    const eb = this.cfg.rules.extraBall;
    if (this.missionsDone === eb.atMission && this.extraBalls < eb.maxPerGame) {
      this.extraBalls++;
      this.stats.extraBalls++;
      this.popup('加一球！');
      this.emitRule({ type: 'extraBall', banner: '加一球！' });
    }
    this.missionIndex = (this.missionIndex + 1) % ms.list.length;
    this.startMission();
    // 一輪任務全部完成 → 重力風暴
    if (this.missionsDone % ms.list.length === 0 && !this.wizardActive) this.startWizard();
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
      this.endWizard(false);
      this.resetJackpot();
      this.saveUntil = -1;
      this.combo = 0;
      this.popup('TILT 傾斜！');
      this.emitRule({ type: 'tilt', banner: 'TILT 傾斜！' });
    } else {
      this.tiltWarnings++;
      this.stats.tiltWarnings++;
      this.popup(`警告 ${this.tiltWarnings}/${t.warnings}`);
      this.emitRule({ type: 'tiltWarn', warnings: this.tiltWarnings });
    }
  }

  // ---- 落球 ----
  private onDrain(host: RulesHost): void {
    if (this.state !== 'playing') return;
    const left = host.ballsOnTable();
    if (left > 0) {
      // 還有球在檯上：不扣球輪；只剩一顆時多球結束、倍率回到 ×1
      if (left > 1 && this.multiball) this.multiballBalls = left;
      if (left <= 1) {
        this.multiball = false;
        this.multiballBalls = 0;
        this.resetJackpot();
      }
      return;
    }
    this.multiball = false;
    this.multiballBalls = 0;
    this.resetJackpot();
    if (this.saveActive) {
      // 球保護：不扣球輪，重新送球（不再有技巧路線；重力風暴中保護持續到結束）
      this.saveUntil = this.wizardActive ? this.wizardUntil : -1;
      this.stats.ballSaves++;
      this.combo = 0;
      this.lastRampAt = -1;
      this.popup('球保護！再來一次');
      this.emitRule({ type: 'ballSave' });
      host.scheduleServe(this.cfg.rules.ballSave.serveDelay, false, true);
      return;
    }
    // 最後一顆球也落下：球輪結算、扣一個球輪、清掉未完成的燈號
    const base = this.pendingBonusBase;
    const x = this.bonusX;
    const total = base * x;
    this.endWizard(true);
    this.lastBonus = { base, x, total, t: this.time, tilted: this.tilted };
    if (total > 0) {
      this.score += total;
      this.stats.bonusTotal += total;
      this.popup(`結算 ${base.toLocaleString()} ×${x}`, total);
    }
    this.best = Math.max(this.best, this.score);
    this.stats.ballsLost++;
    if (this.cfg.targets.dropEnabled) host.resetTargets();
    this.lights = this.lights.map(() => false);
    this.resetRound();
    if (this.ball >= this.totalBalls) {
      this.state = 'gameOver';
      this.emitRule({ type: 'gameOver' });
    } else {
      this.ball++;
      this.emitRule({ type: 'ballLost' });
      host.scheduleServe(this.cfg.drain.resetDelay, true);
    }
  }

  tick(dt: number): void {
    this.time += dt;
    if (this.state === 'playing' && dt > 0) this.stats.playSeconds += dt;
    this.tiltMeter = Math.max(0, this.tiltMeter - this.cfg.rules.tilt.decayPerSec * dt);
    if (this.saveUntil >= 0 && this.time > this.saveUntil) this.saveUntil = -1;
    if (this.wizardUntil >= 0 && this.time > this.wizardUntil) this.endWizard(true);
    this.popups = this.popups.filter((p) => this.time - p.t < 2.5);
  }
}
