/**
 * 無頭遊戲平衡測試系統：
 * 以確定性 PRNG 與貼近真人節奏的擋板機器人模擬大量球輪，統計左右 Outlane 落球率、
 * 球保護／護盾回彈救球表現、存活時間與得分分佈，並如實分類檢查物理安全性。
 */
import { Game } from '../game/game';
import { getTableConfig, type Difficulty, type TablePreset } from '../tableConfig';
import type { Controls } from './simulation';

export interface BalanceOptions {
  preset: TablePreset;
  difficulty?: Difficulty;
  runs?: number;
  seed?: number;
  maxSecondsPerBall?: number;
  botActiveSeconds?: number;
}

export interface BalanceMetrics {
  preset: TablePreset;
  difficulty: Difficulty;
  runs: number;
  seed: number;
  ms: number;
  totalDrains: number;
  finalDrains: number;
  timeouts: number;
  leftOutlaneDrains: number;
  rightOutlaneDrains: number;
  centerDrains: number;
  leftOutlaneRate: number;
  rightOutlaneRate: number;
  outlaneRate: number;
  centerRate: number;
  ballSaves: number;
  ballSaveRate: number;
  kickbackTriggers: number;
  kickbackSaves: number;
  kickbackSuccessRate: number | null;
  avgSurvivalSeconds: number;
  medianSurvivalSeconds: number;
  avgFlipperHits: number;
  avgScore: number;
  medianScore: number;
  multiballStarts: number;
  violations: {
    tunnels: number;
    staticTunnels: number;
    flipperTunnels: number;
    penetrations: number;
    staticPenetrations: number;
    flipperPenetrations: number;
    escapes: number;
    stucks: number;
    layerHits: number;
    criticalTotal: number;
    total: number;
  };
  passed: boolean;
}

/** 確定性 32 位元 PRNG（mulberry32），保證同種子每次結果一致 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

class BalanceBot {
  private holdLeft = 0;
  private holdRight = 0;
  private cooldownLeft = 0;
  private cooldownRight = 0;
  private armedAt = -1;
  private readonly stallTimers = new Map<number, number>();

  constructor(
    private readonly game: Game,
    private readonly reactionDelay: number,
    private readonly bothChance: number,
    private readonly activeSeconds: number,
    private readonly startTime: number,
    private readonly rng: () => number,
  ) {}

  controls(): Controls {
    const sim = this.game.sim;
    const dt = sim.dt;

    const prevLeft = this.holdLeft > 0;
    const prevRight = this.holdRight > 0;
    this.holdLeft = Math.max(0, this.holdLeft - dt);
    this.holdRight = Math.max(0, this.holdRight - dt);
    if (prevLeft && this.holdLeft === 0) this.cooldownLeft = 0.08;
    else this.cooldownLeft = Math.max(0, this.cooldownLeft - dt);
    if (prevRight && this.holdRight === 0) this.cooldownRight = 0.08;
    else this.cooldownRight = Math.max(0, this.cooldownRight - dt);

    // 1) 若任一球停在擋板樞軸區低速逾 1.0 秒，無論是否超過主動期都輕拍解除假性靜平衡
    const liveIds = new Set<number>();
    for (const b of sim.balls) {
      if (b.phase !== 'play') continue;
      liveIds.add(b.id);
      const p = b.body.translation();
      const v = b.body.linvel();
      const horizSpeed = Math.hypot(v.x, v.z);
      if (p.z > 35.0 && p.z < 43.0 && p.y < 3 && horizSpeed < 2.5) {
        const nextStall = (this.stallTimers.get(b.id) ?? 0) + dt;
        if (nextStall >= 1.0) {
          const isLeft = p.x < sim.geom.centerX;
          if (isLeft && this.holdLeft <= 0 && this.cooldownLeft <= 0) {
            this.holdLeft = 0.08;
            this.stallTimers.set(b.id, 0);
          } else if (!isLeft && this.holdRight <= 0 && this.cooldownRight <= 0) {
            this.holdRight = 0.08;
            this.stallTimers.set(b.id, 0);
          } else {
            this.stallTimers.set(b.id, nextStall);
          }
        } else {
          this.stallTimers.set(b.id, nextStall);
        }
      } else {
        this.stallTimers.delete(b.id);
      }
    }
    for (const id of this.stallTimers.keys()) {
      if (!liveIds.has(id)) this.stallTimers.delete(id);
    }

    // 2) 主動期內偵測進入擋板擊球區的下降球並觸發揮拍（含鬆開後 0.08s 冷卻）
    const active = sim.time - this.startTime < this.activeSeconds;
    const ball = active
      ? sim.balls.find((b) => {
          if (b.phase !== 'play') return false;
          const p = b.body.translation();
          const v = b.body.linvel();
          return p.z > 34.5 && p.z < 44.0 && v.z > 0 && p.y < 3;
        })
      : undefined;

    if (ball && this.holdLeft <= 0 && this.holdRight <= 0) {
      if (this.armedAt < 0) this.armedAt = sim.time;
      if (sim.time - this.armedAt >= this.reactionDelay) {
        const left = ball.body.translation().x < sim.geom.centerX;
        const both = this.rng() < this.bothChance;
        const hold = 0.14 + this.rng() * 0.08;
        if ((both || left) && this.cooldownLeft <= 0) this.holdLeft = hold;
        if ((both || !left) && this.cooldownRight <= 0) this.holdRight = hold;
        this.armedAt = -1;
      }
    } else if (!ball) {
      this.armedAt = -1;
    }

    return { left: this.holdLeft > 0, right: this.holdRight > 0, launch: false };
  }
}

export function runBalanceSuite(opts: BalanceOptions): BalanceMetrics {
  const preset = opts.preset;
  const difficulty = opts.difficulty ?? 'standard';
  const runs = opts.runs ?? 200;
  const seed = opts.seed ?? 20261216;
  const maxSecondsPerBall = opts.maxSecondsPerBall ?? 35;
  const botActiveSeconds = opts.botActiveSeconds ?? 20;

  const cfg = getTableConfig(preset, difficulty);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const game = new Game(cfg);

  let totalDrains = 0;
  let finalDrains = 0;
  let timeouts = 0;
  let leftOutlaneDrains = 0;
  let rightOutlaneDrains = 0;
  let centerDrains = 0;
  let ballSaves = 0;
  let kickbackTriggers = 0;
  let kickbackSaves = 0;
  let totalFlipperHits = 0;
  let multiballStarts = 0;
  const survivals: number[] = [];
  const scores: number[] = [];

  try {
    const outlanesOn = cfg.outlanes.enabled;
    const leftDivX = cfg.outlanes.dividerX;
    const rightDivX = 2 * game.sim.geom.centerX - cfg.outlanes.dividerX;
    const divTopZ = cfg.outlanes.dividerTopZ;
    const maxSteps = Math.round(maxSecondsPerBall / game.sim.dt);

    for (let r = 0; r < runs; r++) {
      const rng = mulberry32(seed + r * 7919 + 17);
      game.newGame();
      game.takeRuleEvents();
      game.sim.takeGameEvents();
      for (let i = 0; i < 10; i++) game.step();

      const c0 = { ...game.sim.counters };
      const tStart = game.sim.time;
      const laneTag = new Map<number, 'left' | 'right' | 'center'>();
      const pendingKickback = new Map<number, number>();
      let roundEnded = false;

      // 以 0.58..0.98 蓄力範圍確定性開球，涵蓋中段技巧路線與高速路徑
      const firstCharge = 0.58 + rng() * 0.4;
      game.sim.launchWithSpeed(game.sim.speedForCharge(firstCharge));
      let lastLaunchAt = game.sim.time;

      const bot = new BalanceBot(game, 0.004 + rng() * 0.036, 0.18 + rng() * 0.15, botActiveSeconds, tStart, rng);

      for (let s = 0; s < maxSteps; s++) {
        // 若無 Auto-Plunger（classic）或球沒過頂退回待發區，由機器人補發球
        if (game.sim.readyBall) {
          const waited = game.sim.time - lastLaunchAt;
          const needManualServe = !cfg.autoPlunger.enabled || waited > cfg.autoPlunger.delay + 1.5;
          if (needManualServe && waited > 0.35) {
            const charge = 0.72 + rng() * 0.28;
            game.sim.launchWithSpeed(game.sim.speedForCharge(charge));
            lastLaunchAt = game.sim.time;
          }
        }

        const events = game.step(bot.controls());
        const ruleEvents = game.takeRuleEvents();

        for (const b of game.sim.balls) {
          if (b.phase !== 'play') continue;
          const p = b.body.translation();
          if (outlanesOn && p.z >= divTopZ && p.y < 3) {
            if (p.x < leftDivX) laneTag.set(b.id, 'left');
            else if (p.x > rightDivX) laneTag.set(b.id, 'right');
            else if (p.x >= leftDivX + 1.5 && p.x <= rightDivX - 1.5) laneTag.set(b.id, 'center');
          } else if (p.z < divTopZ - 1.5) {
            laneTag.set(b.id, 'center');
          }

          const kbAt = pendingKickback.get(b.id);
          if (kbAt !== undefined && game.sim.time - kbAt > 0.05) {
            if (p.z < divTopZ - 1.0 || game.sim.time - kbAt >= 2.0) {
              kickbackSaves++;
              pendingKickback.delete(b.id);
            }
          }
        }

        for (const e of events) {
          if (e.type === 'kickback') {
            kickbackTriggers++;
            pendingKickback.set(e.ball, e.t);
          } else if (e.type === 'drain') {
            totalDrains++;
            const zone = laneTag.get(e.ball) ?? 'center';
            if (zone === 'left') leftOutlaneDrains++;
            else if (zone === 'right') rightOutlaneDrains++;
            else centerDrains++;
            laneTag.delete(e.ball);
            pendingKickback.delete(e.ball);
          }
        }

        for (const re of ruleEvents) {
          if (re.type === 'ballSave') ballSaves++;
          else if (re.type === 'multiball') multiballStarts++;
          else if (re.type === 'ballLost' || re.type === 'gameOver') roundEnded = true;
        }

        if (roundEnded) break;
      }

      if (roundEnded) finalDrains++;
      else timeouts++;
      survivals.push(game.sim.time - tStart);
      totalFlipperHits += game.sim.counters.flipperHits - c0.flipperHits;
      scores.push(game.rules.score);
    }

    let flipperTunnels = 0;
    let staticTunnels = 0;
    let flipperPenetrations = 0;
    let staticPenetrations = 0;
    for (const ev of game.sim.violationLog) {
      const isFlipper = ev.detail?.startsWith('flipper-') ?? false;
      if (ev.type === 'tunnel') {
        if (isFlipper) flipperTunnels++;
        else staticTunnels++;
      } else if (ev.type === 'penetration') {
        if (isFlipper) flipperPenetrations++;
        else staticPenetrations++;
      }
    }

    const v = game.sim.counters;
    const criticalTotal = staticTunnels + staticPenetrations + v.escapes + v.stucks + v.layerHits;
    const totalViolations = v.tunnels + v.penetrations + v.escapes + v.stucks + v.layerHits;
    const drainDenom = Math.max(1, totalDrains);
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    return {
      preset,
      difficulty,
      runs,
      seed,
      ms: t1 - t0,
      totalDrains,
      finalDrains,
      timeouts,
      leftOutlaneDrains,
      rightOutlaneDrains,
      centerDrains,
      leftOutlaneRate: leftOutlaneDrains / drainDenom,
      rightOutlaneRate: rightOutlaneDrains / drainDenom,
      outlaneRate: (leftOutlaneDrains + rightOutlaneDrains) / drainDenom,
      centerRate: centerDrains / drainDenom,
      ballSaves,
      ballSaveRate: ballSaves / runs,
      kickbackTriggers,
      kickbackSaves,
      kickbackSuccessRate: kickbackTriggers > 0 ? kickbackSaves / kickbackTriggers : null,
      avgSurvivalSeconds: survivals.reduce((a, b) => a + b, 0) / runs,
      medianSurvivalSeconds: median(survivals),
      avgFlipperHits: totalFlipperHits / runs,
      avgScore: scores.reduce((a, b) => a + b, 0) / runs,
      medianScore: median(scores),
      multiballStarts,
      violations: {
        tunnels: v.tunnels,
        staticTunnels,
        flipperTunnels,
        penetrations: v.penetrations,
        staticPenetrations,
        flipperPenetrations,
        escapes: v.escapes,
        stucks: v.stucks,
        layerHits: v.layerHits,
        criticalTotal,
        total: totalViolations,
      },
      passed: criticalTotal === 0,
    };
  } finally {
    game.dispose();
  }
}
