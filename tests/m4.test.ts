/**
 * M4 檯面新內容：轉輪、鎖球→三球、終極模式「重力風暴」。
 * 規則單元用假 host 餵事件；物理部分用真的 Game 確認轉輪判定、鎖球收球、三球放球與依序落球。
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { tableConfig as cfg } from '../src/tableConfig';
import { GameRules, type RulesHost } from '../src/game/rules';
import { Game } from '../src/game/game';
import { initRapier } from '../src/sim/physics';
import type { GameEvent } from '../src/sim/simulation';
import { violations } from './helpers';

const games: Game[] = [];
beforeAll(async () => {
  await initRapier();
});
afterEach(() => {
  for (const g of games.splice(0)) g.sim.phys.free();
});
const newGame = () => {
  const g = new Game();
  games.push(g);
  return g;
};

class Host implements RulesHost {
  onTable = 1;
  inPlay = 1;
  serves = 0;
  releases = 0;
  locks: { ball: number; delay: number }[] = [];
  ballsOnTable() {
    return this.onTable;
  }
  ballsInPlay() {
    return this.inPlay;
  }
  resetTargets() {}
  scheduleServe() {
    this.serves++;
  }
  releaseExtraBall() {
    this.releases++;
    this.onTable++;
    this.inPlay++;
  }
  lockBall(ball: number, delay: number) {
    this.locks.push({ ball, delay });
  }
}

const R = cfg.rules;
const ev = {
  spin: (spins: number) => ({ type: 'spinner', ball: 1, spins, dir: -1 }) as GameEvent,
  ramp: (r: string, ball = 1) => ({ type: 'ramp', ball, ramp: r }) as GameEvent,
  bumper: { type: 'bumper', ball: 1, index: 0 } as GameEvent,
  drain: { type: 'drain', ball: 1, escaped: false } as GameEvent,
  enter: { type: 'enterPlay', ball: 1 } as GameEvent,
};
const tickFor = (r: GameRules, s: number) => {
  for (let t = 0; t < s - 1e-9; t += 1 / 120) r.tick(1 / 120);
};
/** 讓 M3 的任務不干擾計分：停在彈跳柱任務、且不觸發連續 */
const quiet = () => {
  const r = new GameRules();
  r.missionIndex = R.missions.list.findIndex((m) => m.kind === 'bumper');
  return r;
};

describe('轉輪', () => {
  it('每圈計分；累積到門檻點亮鎖球燈；計入任務與結算', () => {
    const r = new GameRules();
    const h = new Host();
    r.missionIndex = R.missions.list.findIndex((m) => m.kind === 'spin');
    r.handle(ev.spin(4), h);
    expect(r.score).toBe(4 * R.scores.spinnerPerSpin);
    expect(r.stats.spins).toBe(4);
    expect(r.mission.progress).toBe(4);
    expect(r.lockLit).toBe(false);
    r.handle(ev.spin(R.lock.spinsToLight - 4), h);
    expect(r.lockLit).toBe(true);
    expect(r.pendingBonusBase).toBe(R.lock.spinsToLight * R.endBonus.spin);
  });
});

describe('鎖球與三球', () => {
  it('燈亮時完成左環形高架 → 鎖球（收走、送新球）、燈熄、要重新轉滿；右坡或燈沒亮不鎖', () => {
    const r = quiet();
    const h = new Host();
    r.handle(ev.ramp('left'), h);
    expect(h.locks).toHaveLength(0);
    r.lockLit = true;
    r.handle(ev.ramp('right'), h);
    expect(h.locks).toHaveLength(0);
    tickFor(r, R.combo.window + 1);
    const s = r.score;
    r.handle(ev.ramp('left', 7), h);
    expect(h.locks).toEqual([{ ball: 7, delay: R.lock.serveDelay }]);
    expect(r.locked).toBe(1);
    expect(r.lockLit).toBe(false);
    expect(r.spinsTowardLock).toBe(0);
    expect(r.score - s).toBe(R.scores.ramp + R.scores.lock);
    // 球輪結束後鎖住的球仍保留
    h.onTable = 0;
    r.handle(ev.drain, h);
    expect(r.ball).toBe(2);
    expect(r.locked).toBe(1);
  });

  it('第 2 次鎖球 → 不收球、放出 2 顆 → 三球：3 顆在檯 ×3、2 顆 ×2；落到剩 1 顆才結束、不扣球輪', () => {
    const r = quiet();
    const h = new Host();
    r.locked = R.lock.locksForMultiball - 1;
    r.lockLit = true;
    r.handle(ev.ramp('left'), h);
    expect(h.locks).toHaveLength(0);
    expect(h.releases).toBe(2);
    expect(r.multiball).toBe(true);
    expect(r.multiballBalls).toBe(3);
    expect(r.locked).toBe(0);
    expect(r.stats.multiball3Starts).toBe(1);
    // 3 顆在檯
    let s = r.score;
    r.handle(ev.bumper, h);
    expect(r.score - s).toBe(R.scores.bumper * 3);
    // 落一顆：剩 2 顆，仍是多球 ×2
    h.onTable = 2;
    h.inPlay = 2;
    r.handle(ev.drain, h);
    expect(r.multiballBalls).toBe(2);
    expect(r.multiball).toBe(true);
    s = r.score;
    r.handle(ev.bumper, h);
    expect(r.score - s).toBe(R.scores.bumper * 2);
    // 再落一顆：剩 1 顆，多球結束
    h.onTable = 1;
    h.inPlay = 1;
    r.handle(ev.drain, h);
    expect(r.multiball).toBe(false);
    expect(r.ball).toBe(1);
    expect(r.stats.ballsLost).toBe(0);
    // 多球中不能鎖
    r.multiball = true;
    r.lockLit = true;
    r.handle(ev.ramp('left'), h);
    expect(h.locks).toHaveLength(0);
    expect(r.lockLit).toBe(true);
  });

  it('重玩清掉鎖球狀態', () => {
    const r = new GameRules();
    r.locked = 1;
    r.lockLit = true;
    r.spinsTowardLock = 9;
    r.reset();
    expect([r.locked, r.lockLit, r.spinsTowardLock]).toEqual([0, false, 0]);
  });
});

describe('重力風暴（終極模式）', () => {
  const startByMissions = () => {
    const r = new GameRules();
    const h = new Host();
    const n = R.missions.list.length;
    r.missionsDone = n - 1;
    r.missionIndex = R.missions.list.findIndex((m) => m.kind === 'bumper');
    for (let i = 0; i < 10; i++) r.handle(ev.bumper, h);
    return { r, h };
  };

  it('完成一整輪任務 → 開始：得分 ×3、全程球保護（落球不扣、保護持續）、時間到依期間得分給獎勵', () => {
    const { r, h } = startByMissions();
    expect(r.wizardActive).toBe(true);
    expect(r.stats.wizardStarts).toBe(1);
    expect(r.saveActive).toBe(true);
    const s = r.score;
    r.handle(ev.bumper, h);
    expect(r.score - s).toBe(R.scores.bumper * R.wizard.multiplier);
    // 期間落球：保護、保護持續到結束
    tickFor(r, 10);
    h.onTable = 0;
    r.handle(ev.drain, h);
    expect(r.ball).toBe(1);
    expect(r.saveActive).toBe(true);
    h.onTable = 1;
    r.handle(ev.bumper, h);
    const earned = r.wizardScore;
    expect(earned).toBe(2 * R.scores.bumper * R.wizard.multiplier);
    const s2 = r.score;
    tickFor(r, R.wizard.seconds);
    expect(r.wizardActive).toBe(false);
    expect(r.score - s2).toBe(Math.round(earned * R.wizard.completionBonusRate));
    expect(r.stats.wizardBonus).toBe(Math.round(earned * R.wizard.completionBonusRate));
    // 結束後回到 ×1、保護結束
    const s3 = r.score;
    r.handle(ev.bumper, h);
    expect(r.score - s3).toBe(R.scores.bumper);
    expect(r.saveActive).toBe(false);
  });

  it('多球中再疊重力風暴：倍率相乘；傾斜 → 風暴立刻結束、沒有獎勵', () => {
    const { r, h } = startByMissions();
    r.multiball = true;
    h.inPlay = 2;
    expect(r.multiplier(h)).toBe(2 * R.wizard.multiplier);
    r.tiltWarnings = R.tilt.warnings;
    r.onNudge();
    r.onNudge();
    expect(r.tilted).toBe(true);
    expect(r.wizardActive).toBe(false);
    expect(r.stats.wizardBonus).toBe(0);
  });
});

describe('接到真的遊戲（物理）', () => {
  it('球往上穿過轉輪 → 轉輪事件（圈數隨速度）；從轉輪旁邊經過不算', () => {
    const game = newGame();
    const sp = cfg.spinner;
    const cx = (sp.x0 + sp.x1) / 2;
    game.devPlace([cx, sp.z + 6], [0, -220]);
    for (let i = 0; i < 60; i++) game.step();
    // 往上穿過一次；球打到上方目標彈回來時可能再往下穿過一次（也算）
    const spinEv = game.history.filter((e) => e.type === 'spinner') as Extract<GameEvent, { type: 'spinner' }>[];
    expect(spinEv.length).toBeGreaterThanOrEqual(1);
    const e = spinEv[0];
    expect(e.dir).toBe(-1);
    expect(e.spins).toBeGreaterThanOrEqual(6);
    expect(game.rules.stats.spins).toBe(spinEv.reduce((a, x) => a + x.spins, 0));
    expect(game.sim.spinnerRate).not.toBe(0);
    // 從轉輪右側外面往上（只看 0.1 秒：已越過轉輪那條線，還沒碰到上方目標彈回）
    const g2 = newGame();
    g2.devPlace([sp.x1 + 2.5, sp.z + 6], [0, -220]);
    for (let i = 0; i < 12; i++) g2.step();
    expect(g2.sim.ballPos().z).toBeLessThan(sp.z - 3);
    expect(g2.history.some((x) => x.type === 'spinner')).toBe(false);
    expect(violations(game.sim) + violations(g2.sim)).toBe(0);
  });

  it('鎖球燈亮 → 左環形高架測試球完成 → 球被收走、送新球到發射道、不算落球', () => {
    const game = newGame();
    game.devLightLock();
    const sh = cfg.dev.rampShots.left;
    game.devPlace(sh.pos, sh.vel);
    let t = 0;
    while (game.rules.locked === 0 && t < 8) {
      game.step();
      t += game.sim.dt;
    }
    expect(game.rules.locked).toBe(1);
    expect(game.sim.balls.length).toBe(0);
    for (let i = 0; i < 180; i++) game.step();
    expect(game.sim.balls.length).toBe(1);
    expect(game.sim.balls[0].phase).toBe('ready');
    expect(game.sim.counters.drains).toBe(0);
    expect(game.rules.ball).toBe(1);
    expect(violations(game.sim)).toBe(0);
  });

  it('第 2 次鎖球 → 三顆球在檯（左右內回球道放出）→ 依序落下只扣一個球輪', () => {
    const game = newGame();
    game.rules.locked = cfg.rules.lock.locksForMultiball - 1;
    game.devLightLock();
    const sh = cfg.dev.rampShots.left;
    game.devPlace(sh.pos, sh.vel);
    let t = 0;
    let maxBalls = 0;
    while (t < 30 && !(game.rules.ball === 2 && game.sim.balls.length > 0)) {
      game.step();
      t += game.sim.dt;
      maxBalls = Math.max(maxBalls, game.sim.balls.filter((b) => b.phase === 'play').length);
    }
    expect(game.rules.stats.multiball3Starts).toBe(1);
    expect(maxBalls).toBe(3);
    expect(game.sim.counters.drains).toBe(3);
    expect(game.rules.stats.ballsLost).toBe(1);
    expect(game.rules.ball).toBe(2);
    expect(game.rules.multiball).toBe(false);
    expect(violations(game.sim)).toBe(0);
  });
});

describe('v0.9.2 計分事件', () => {
  it('同幀啟動雙球的右坡為原分，後續撞擊才加倍，傾斜後不再產生分數', () => {
    const r = quiet();
    const h = new Host();
    r.lights.fill(true);
    r.handle(ev.ramp('right'), h);
    r.handle(ev.bumper, h);
    r.tilted = true;
    r.handle(ev.bumper, h);
    const scores = r.takeEvents().filter((e) => e.type === 'score');
    expect(scores).toMatchObject([
      { source: { type: 'ramp' }, multiplier: 1, points: R.scores.ramp },
      { source: { type: 'bumper' }, multiplier: 2, points: R.scores.bumper * 2 },
    ]);
    expect(scores.reduce((sum, e) => sum + e.points, 0)).toBe(r.score);
  });

  it('風暴中的任務給固定獎勵，計入風暴結束獎勵基數', () => {
    const r = quiet();
    const h = new Host();
    const n = r.mission.n;
    r.devStartWizard();
    for (let i = 0; i < n; i++) r.handle(ev.bumper, h);
    const earned = n * R.scores.bumper * R.wizard.multiplier + R.missions.reward;
    expect(r.score).toBe(earned);
    expect(r.wizardScore).toBe(earned);
    r.tick(R.wizard.seconds);
    expect(r.stats.wizardBonus).toBe(0);
    r.tick(cfg.physics.fixedDt);
    expect(r.wizardActive).toBe(false);
    expect(r.stats.wizardBonus).toBe(Math.round(earned * R.wizard.completionBonusRate));
  });
});
