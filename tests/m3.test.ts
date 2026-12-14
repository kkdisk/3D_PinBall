/**
 * M3 規則：球保護、傾斜、高架連續、任務、加球、球輪結算。
 * 規則單元用假 host 餵事件；最後兩項用真的 Game（物理）確認球保護與傾斜接在正確的地方。
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { tableConfig as cfg } from '../src/tableConfig';
import { GameRules, type RulesHost } from '../src/game/rules';
import { Game } from '../src/game/game';
import { initRapier } from '../src/sim/physics';
import type { GameEvent } from '../src/sim/simulation';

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
  onTable = 0;
  inPlay = 0;
  serves: { delay: number; arm: boolean }[] = [];
  releases = 0;
  ballsOnTable() {
    return this.onTable;
  }
  ballsInPlay() {
    return this.inPlay;
  }
  resetTargets() {}
  scheduleServe(delay: number, arm: boolean) {
    this.serves.push({ delay, arm });
  }
  locks: number[] = [];
  lockBall(ball: number) {
    this.locks.push(ball);
  }
  releaseExtraBall() {
    this.releases++;
  }
}

const ev = {
  enter: { type: 'enterPlay', ball: 1 } as GameEvent,
  bumper: { type: 'bumper', ball: 1, index: 0 } as GameEvent,
  target: (i: number) => ({ type: 'target', ball: 1, index: i, impact: 100 }) as GameEvent,
  ramp: (r: string) => ({ type: 'ramp', ball: 1, ramp: r }) as GameEvent,
  skill: { type: 'skillShot', ball: 1 } as GameEvent,
  drain: { type: 'drain', ball: 1, escaped: false } as GameEvent,
};
const R = cfg.rules;
const tickFor = (r: GameRules, s: number) => {
  for (let t = 0; t < s - 1e-9; t += 1 / 120) r.tick(1 / 120);
};

describe('球保護', () => {
  it('進場後保護時間內落球：不扣球輪、重新送球（不帶技巧路線），每球輪只保護一次', () => {
    const r = new GameRules();
    const h = new Host();
    r.handle(ev.enter, h);
    expect(r.saveActive).toBe(true);
    tickFor(r, R.ballSave.seconds * 0.5);
    r.handle(ev.drain, h);
    expect(r.ball).toBe(1);
    expect(r.stats.ballSaves).toBe(1);
    expect(r.stats.ballsLost).toBe(0);
    expect(h.serves).toEqual([{ delay: R.ballSave.serveDelay, arm: false }]);
    // 重新送出的球進場：不再保護，落下就扣球輪
    r.handle(ev.enter, h);
    expect(r.saveActive).toBe(false);
    tickFor(r, 1);
    r.handle(ev.drain, h);
    expect(r.ball).toBe(2);
    expect(r.stats.ballsLost).toBe(1);
  });

  it('超過保護時間才落球 → 照常扣球輪；新球輪重新有保護', () => {
    const r = new GameRules();
    const h = new Host();
    r.handle(ev.enter, h);
    tickFor(r, R.ballSave.seconds + 0.2);
    expect(r.saveActive).toBe(false);
    r.handle(ev.drain, h);
    expect(r.ball).toBe(2);
    r.handle(ev.enter, h);
    expect(r.saveActive).toBe(true);
  });

  it('雙球中先落一顆不動用保護；保護期間還沒進場（球在發射道）不算', () => {
    const r = new GameRules();
    const h = new Host();
    expect(r.saveActive).toBe(false); // 還沒進場
    r.handle(ev.enter, h);
    h.onTable = 1; // 另一顆還在檯上
    r.handle(ev.drain, h);
    expect(r.stats.ballSaves).toBe(0);
    expect(r.saveActive).toBe(true);
  });
});

describe('傾斜', () => {
  it('間隔夠長的搖檯不警告；連續快搖 → 警告 → 超過次數傾斜：不得分、沒有結算，下一球輪恢復', () => {
    const r = new GameRules();
    const h = new Host();
    r.handle(ev.enter, h);
    tickFor(r, R.ballSave.seconds + 1); // 保護過期
    for (let i = 0; i < 4; i++) {
      r.onNudge();
      tickFor(r, 3);
    }
    expect(r.tiltWarnings).toBe(0);
    // 0.6 秒（搖檯冷卻）連搖
    r.onNudge();
    tickFor(r, 0.6);
    r.onNudge();
    expect(r.tiltWarnings).toBe(1);
    tickFor(r, 0.6);
    r.onNudge();
    expect(r.tiltWarnings).toBe(2);
    expect(r.tilted).toBe(false);
    tickFor(r, 0.6);
    r.onNudge();
    expect(r.tilted).toBe(true);
    expect(r.stats.tilts).toBe(1);
    // 傾斜中：不得分、不亮燈、不算任務、沒有結算
    const s = r.score;
    r.handle(ev.bumper, h);
    r.handle(ev.target(0), h);
    r.handle(ev.ramp('left'), h);
    expect(r.score).toBe(s);
    expect(r.lights[0]).toBe(false);
    expect(r.pendingBonusBase).toBe(0);
    r.handle(ev.drain, h);
    expect(r.score).toBe(s);
    expect(r.lastBonus?.tilted).toBe(true);
    expect(r.ball).toBe(2);
    // 新球輪：傾斜與警告清掉
    expect(r.tilted).toBe(false);
    expect(r.tiltWarnings).toBe(0);
    r.handle(ev.bumper, h);
    expect(r.score).toBe(s + R.scores.bumper);
  });

  it('傾斜時保護失效：落球照扣球輪', () => {
    const r = new GameRules();
    const h = new Host();
    r.handle(ev.enter, h);
    r.tiltWarnings = R.tilt.warnings;
    r.onNudge();
    r.onNudge();
    expect(r.tilted).toBe(true);
    expect(r.saveActive).toBe(false);
    r.handle(ev.drain, h);
    expect(r.ball).toBe(2);
    expect(r.stats.ballSaves).toBe(0);
  });
});

describe('高架連續', () => {
  it('時間窗內連續完成高架：第 2 趟 +500、第 3 趟 +1000；超過時間窗重新算', () => {
    const r = new GameRules();
    const h = new Host();
    h.onTable = 1;
    r.missionIndex = 1; // 彈跳柱任務：避免混入任務獎勵
    r.handle(ev.ramp('left'), h);
    expect(r.score).toBe(R.scores.ramp);
    tickFor(r, R.combo.window - 1);
    let s = r.score;
    r.handle(ev.ramp('right'), h);
    expect(r.score - s).toBe(R.scores.ramp + R.combo.bonusPerStep);
    expect(r.combo).toBe(2);
    tickFor(r, 1);
    s = r.score;
    r.handle(ev.ramp('left'), h);
    expect(r.score - s).toBe(R.scores.ramp + 2 * R.combo.bonusPerStep);
    tickFor(r, R.combo.window + 0.5);
    s = r.score;
    r.handle(ev.ramp('left'), h);
    expect(r.combo).toBe(1);
    expect(r.score - s).toBe(R.scores.ramp);
    expect(r.stats.maxCombo).toBe(3);
  });
});

describe('任務、加球、結算', () => {
  it('依序完成任務：得獎勵、結算倍率 +1；第 2 個任務給加球（每局一次），進度跨球輪保留', () => {
    const r = new GameRules();
    const h = new Host();
    h.onTable = 1;
    expect(r.mission.label).toBe(R.missions.list[0].label);
    expect(r.bonusX).toBe(1);
    // 任務 1：左右高架各一次（間隔超過連續時間窗，避免混入連續加分）
    r.handle(ev.ramp('left'), h);
    r.handle(ev.ramp('left'), h); // 同一邊再走不算完成
    expect(r.missionsDone).toBe(0);
    expect(r.mission.progress).toBe(0);
    tickFor(r, R.combo.window + 1);
    let s = r.score;
    r.handle(ev.ramp('right'), h);
    expect(r.missionsDone).toBe(1);
    expect(r.score - s).toBe(R.scores.ramp + R.missions.reward);
    expect(r.bonusX).toBe(2);
    expect(r.mission.label).toBe(R.missions.list[1].label);
    // 任務 2：彈跳柱 10 次，跨球輪累積
    for (let i = 0; i < 6; i++) r.handle(ev.bumper, h);
    expect(r.mission.progress).toBe(6);
    h.onTable = 0;
    r.handle(ev.drain, h);
    expect(r.ball).toBe(2);
    expect(r.mission.progress).toBe(6);
    h.onTable = 1;
    for (let i = 0; i < 4; i++) r.handle(ev.bumper, h);
    expect(r.missionsDone).toBe(2);
    expect(r.extraBalls).toBe(1);
    expect(r.totalBalls).toBe(R.ballsPerGame + 1);
    // 任務 3：連續高架 ×2
    expect(r.mission.label).toBe(R.missions.list[2].label);
    tickFor(r, R.combo.window + 1);
    r.handle(ev.ramp('left'), h);
    tickFor(r, 1);
    s = r.score;
    r.handle(ev.ramp('left'), h);
    expect(r.missionsDone).toBe(3);
    expect(r.score - s).toBe(R.scores.ramp + R.combo.bonusPerStep + R.missions.reward);
    expect(r.extraBalls).toBe(1); // 加球每局只給一次
    // 4 個球輪才結束
    h.onTable = 0;
    for (let i = 0; i < 2; i++) r.handle(ev.drain, h);
    expect(r.state).toBe('playing');
    expect(r.ball).toBe(4);
    r.handle(ev.drain, h);
    expect(r.state).toBe('gameOver');
  });

  it('球輪結算：本球輪的次數 × 結算加分 × 倍率；結算後次數歸零', () => {
    const r = new GameRules();
    const h = new Host();
    h.onTable = 1;
    r.missionsDone = 2; // 結算倍率 ×3
    r.handle(ev.bumper, h);
    r.handle(ev.bumper, h);
    r.handle(ev.target(1), h);
    r.handle(ev.skill, h);
    tickFor(r, R.combo.window + 1);
    r.handle(ev.ramp('left'), h);
    const b = R.endBonus;
    const base = 2 * b.bumper + b.target + b.skillShot + b.ramp;
    expect(r.pendingBonusBase).toBe(base);
    const s = r.score;
    h.onTable = 0;
    r.handle(ev.drain, h);
    expect(r.score - s).toBe(base * 3);
    expect(r.lastBonus).toMatchObject({ base, x: 3, total: base * 3, tilted: false });
    expect(r.stats.bonusTotal).toBe(base * 3);
    expect(r.pendingBonusBase).toBe(0);
  });

  it('重玩清掉任務、加球、傾斜、保護；保留最高分', () => {
    const r = new GameRules();
    const h = new Host();
    r.handle(ev.enter, h);
    r.missionsDone = 3;
    r.missionIndex = 2;
    r.extraBalls = 1;
    r.tilted = true;
    r.score = 5000;
    r.best = 5000;
    r.reset();
    expect(r.missionsDone).toBe(0);
    expect(r.missionIndex).toBe(0);
    expect(r.extraBalls).toBe(0);
    expect(r.tilted).toBe(false);
    expect(r.saveActive).toBe(false);
    expect(r.best).toBe(5000);
  });
});

describe('接到真的遊戲（物理）', () => {
  it('發球進場觸發球保護；保護中真的落球 → 不扣球輪、送一顆新球到發射道', () => {
    const game = newGame();
    // 中力發球
    for (let i = 0; i < 40; i++) game.step({ left: false, right: false, launch: true });
    let t = 0;
    while (!game.history.some((e) => e.type === 'enterPlay') && t < 6) {
      game.step();
      t += game.sim.dt;
    }
    expect(game.history.some((e) => e.type === 'enterPlay')).toBe(true);
    expect(game.rules.saveActive).toBe(true);
    // 把球放到落球口正上方往下滾
    game.devPlace([-2.6, 40], [0, 60]);
    t = 0;
    while (game.sim.counters.drains === 0 && t < 5) {
      game.step();
      t += game.sim.dt;
    }
    expect(game.sim.counters.drains).toBe(1);
    expect(game.rules.ball).toBe(1);
    expect(game.rules.stats.ballSaves).toBe(1);
    for (let i = 0; i < 240; i++) game.step();
    expect(game.sim.balls.length).toBe(1);
    expect(game.sim.balls[0].phase).toBe('ready');
  });

  it('傾斜後擋板按了不動、搖檯無效', () => {
    const game = newGame();
    game.rules.tilted = true;
    for (let i = 0; i < 30; i++) game.step({ left: true, right: true, launch: false });
    expect(game.sim.flipperPressed).toEqual([false, false]);
    expect(game.nudge('up')).toBe(false);
    game.rules.tilted = false;
    for (let i = 0; i < 30; i++) game.step({ left: true, right: false, launch: false });
    expect(game.sim.flipperPressed[0]).toBe(true);
  });
});
