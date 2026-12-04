/**
 * 可重現的高速球測試：固定高速發球，連續跑 N 次（同一個世界，落球後重新送球銜接），
 * 擋板由確定性的自動機器人操作（每次延遲略不同，讓擋板以不同相位擊球）。
 * 瀏覽器開發入口（B 鍵）與 vitest 共用同一份程式。
 */
import { tableConfig, type TableConfig } from '../tableConfig';
import { Simulation, type Controls, type SimCounters, type SimEvent } from './simulation';

export interface RunResult {
  run: number;
  drained: boolean;
  seconds: number;
  maxSpeed: number;
  flipperHits: number;
  bumperHits: number;
  rampCompletions: number;
  serves: number;
  violations: SimEvent[];
  passed: boolean;
}

export interface BatchResult {
  runs: RunResult[];
  passed: boolean;
  totals: SimCounters;
  launchSpeed: number;
  ms: number;
}

/**
 * 確定性擋板機器人：有球進入擋板區且往下掉時按下對應擋板一小段時間。
 * reactionDelay 讓每一輪的擊球相位不同；both = 兩擋板同按。
 */
export class FlipperBot {
  private holdLeft = 0;
  private holdRight = 0;
  private armedAt = -1;
  constructor(
    private readonly sim: Simulation,
    private readonly reactionDelay: number,
    private readonly both: boolean,
    /** 機器人只在這麼多秒內出手，之後放手讓球落下 */
    private readonly activeSeconds: number,
    private readonly startTime: number,
  ) {}

  controls(): Controls {
    const sim = this.sim;
    const dt = sim.dt;
    this.holdLeft = Math.max(0, this.holdLeft - dt);
    this.holdRight = Math.max(0, this.holdRight - dt);
    const active = sim.time - this.startTime < this.activeSeconds;
    const ball = sim.balls.find((b) => {
      if (b.phase !== 'play') return false;
      const p = b.body.translation();
      const v = b.body.linvel();
      return p.z > 31 && p.z < 44 && v.z > 0 && p.y < 3;
    });
    const inZone = active && !!ball;
    if (inZone && this.holdLeft <= 0 && this.holdRight <= 0) {
      if (this.armedAt < 0) this.armedAt = sim.time;
      if (sim.time - this.armedAt >= this.reactionDelay) {
        const left = ball!.body.translation().x < sim.geom.centerX;
        if (this.both || left) this.holdLeft = 0.18;
        if (this.both || !left) this.holdRight = 0.18;
        this.armedAt = -1;
      }
    } else if (!inZone) {
      this.armedAt = -1;
    }
    return { left: this.holdLeft > 0, right: this.holdRight > 0, launch: false };
  }
}

export function runHighSpeedBatch(
  opts: { runs?: number; secondsPerRun?: number; launchSpeed?: number; cfg?: TableConfig } = {},
): BatchResult {
  const cfg = opts.cfg ?? tableConfig;
  const runs = opts.runs ?? cfg.dev.batchRuns;
  const seconds = opts.secondsPerRun ?? cfg.dev.batchSecondsPerRun;
  const launchSpeed = opts.launchSpeed ?? cfg.dev.highSpeedLaunch;
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const sim = new Simulation(cfg);
  const results: RunResult[] = [];
  try {
    sim.serveBall();
    for (let r = 0; r < runs; r++) {
      // 讓擋板回到靜止
      for (let i = 0; i < 30; i++) sim.step();
      const evStart = sim.events.length;
      const c0 = { ...sim.counters };
      sim.maxSpeed = 0;
      sim.launchWithSpeed(launchSpeed);
      const bot = new FlipperBot(sim, 0.004 * (r % 10), r % 3 === 0, cfg.dev.botActiveSeconds, sim.time);
      const maxSteps = Math.round(seconds / sim.dt);
      const tStart = sim.time;
      let drained = false;
      for (let s = 0; s < maxSteps; s++) {
        sim.step(bot.controls());
        if (sim.counters.drains > c0.drains) {
          drained = true;
          break;
        }
      }
      // 若時間到還沒落球，清掉再繼續下一輪
      if (!drained) sim.removeAllBalls();
      const violations = sim.violations(evStart);
      results.push({
        run: r + 1,
        drained,
        seconds: sim.time - tStart,
        maxSpeed: sim.maxSpeed,
        flipperHits: sim.counters.flipperHits - c0.flipperHits,
        bumperHits: sim.counters.bumperHits - c0.bumperHits,
        rampCompletions: sim.counters.rampCompletions - c0.rampCompletions,
        serves: sim.counters.serves - c0.serves,
        violations,
        passed: violations.length === 0 && sim.balls.length === 0,
      });
      sim.serveBall();
    }
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      runs: results,
      passed: results.every((r) => r.passed),
      totals: { ...sim.counters },
      launchSpeed,
      ms: t1 - t0,
    };
  } finally {
    sim.phys.free();
  }
}
