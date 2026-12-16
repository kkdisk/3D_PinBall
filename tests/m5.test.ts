/**
 * M5 / Phase 2（v0.9.0）自動化測試：
 * 雙檯面設定、Slingshots、Inlane/Outlane 分道、Drop Targets、ABC Rollover、Auto-Plunger、
 * Synthwave 音場／震動安全降級，以及 T09-04 物理安全回歸（卡球搜尋 + 50 連高速批次）。
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Game } from '../src/game/game';
import { GameRules, type RulesHost } from '../src/game/rules';
import { Sfx } from '../src/platform/audio';
import { Haptics } from '../src/platform/haptics';
import { LocalPrefs, type KeyValueStore } from '../src/platform/storage';
import { runHighSpeedBatch } from '../src/sim/highSpeedBatch';
import { runBalanceSuite } from '../src/sim/balance';
import { initRapier } from '../src/sim/physics';
import { Simulation, type GameEvent } from '../src/sim/simulation';
import { DIFFICULTIES, getTableConfig, modernTableConfig as mCfg, parseDifficulty, tableConfig as cCfg } from '../src/tableConfig';
import { IDLE, stepFor, violations } from './helpers';

let games: Game[] = [];
let sims: Simulation[] = [];

const trackGame = (g: Game) => {
  games.push(g);
  return g;
};
const trackSim = (s: Simulation) => {
  sims.push(s);
  return s;
};

beforeAll(async () => {
  await initRapier();
});

afterEach(() => {
  for (const g of games.splice(0)) g.dispose();
  for (const s of sims.splice(0)) s.phys.free();
});

describe('雙檯面設定與本機持久化', () => {
  it('classic 與 modern 設定互不干擾且可切換', () => {
    expect(getTableConfig('classic').preset).toBe('classic');
    expect(getTableConfig('classic').slingshots.enabled).toBe(false);
    expect(getTableConfig('modern').preset).toBe('modern');
    expect(getTableConfig('modern').slingshots.enabled).toBe(true);
    expect(getTableConfig('modern').outlanes.enabled).toBe(true);
    expect(getTableConfig('modern').rollovers.enabled).toBe(true);
    expect(getTableConfig('modern').targets.dropEnabled).toBe(true);
    expect(getTableConfig('modern').autoPlunger.enabled).toBe(true);
  });

  it('LocalPrefs 支援雙檯面獨立最高分與舊版 best 自動遷移', () => {
    const store = new Map<string, string>();
    const kv: KeyValueStore = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
    };
    kv.setItem('gravity-station.v1', JSON.stringify({ best: 8800, muted: false, volume: 0.8 }));
    const p1 = new LocalPrefs(kv);
    expect(p1.tablePreset).toBe('modern');
    expect(p1.bestFor('classic')).toBe(8800);
    expect(p1.bestFor('modern')).toBe(0);
    expect(p1.bgmVolume).toBeCloseTo(0.55, 2);
    expect(p1.haptics).toBe(true);

    p1.setTablePreset('classic');
    p1.offerBestFor('modern', 12500);
    p1.setBgmVolume(0.3);
    p1.setHaptics(false);

    const p2 = new LocalPrefs(kv);
    expect(p2.tablePreset).toBe('classic');
    expect(p2.bestFor('classic')).toBe(8800);
    expect(p2.bestFor('modern')).toBe(12500);
    expect(p2.bgmVolume).toBeCloseTo(0.3, 2);
    expect(p2.haptics).toBe(false);
  });
});

describe('T09-01：Slingshots 與 Inlane / Outlane 分道', () => {
  it('球撞擊 Slingshot 主動斜邊時觸發反彈、計分與 slingshot 事件', () => {
    const game = trackGame(new Game(mCfg));
    const sl = game.sim.geom.slingshots[0];
    const mx = (sl.kickA[0] + sl.kickB[0]) / 2;
    const mz = (sl.kickA[1] + sl.kickB[1]) / 2;
    game.devPlace([mx + sl.nx * 3.0, mz + sl.nz * 3.0], [-sl.nx * 90, -sl.nz * 90]);
    for (let i = 0; i < 60; i++) game.step();
    expect(game.sim.counters.slingshotHits).toBeGreaterThanOrEqual(1);
    expect(game.rules.stats.slingshotHits).toBeGreaterThanOrEqual(1);
    expect(game.rules.score).toBeGreaterThanOrEqual(mCfg.rules.scores.slingshot);
    expect(violations(game.sim)).toBe(0);
  });

  it('高架在 modern 檯面回落時安全進入 Inlane，不會掉入 Outlane', () => {
    for (const side of ['left', 'right'] as const) {
      const game = trackGame(new Game(mCfg));
      const sh = mCfg.dev.rampShots[side];
      game.devPlace(sh.pos, sh.vel);
      let inlaneCrossX: number | null = null;
      for (let i = 0; i < 6 * 120 && game.sim.balls.length > 0; i++) {
        game.step();
        const b = game.sim.balls[0];
        if (!b) break;
        const p = b.body.translation();
        if (inlaneCrossX === null && p.y < 1.8 && p.z > 24 && p.z < 34) {
          inlaneCrossX = p.x;
        }
      }
      expect(game.rules.stats.rampCompletions[side]).toBe(1);
      expect(inlaneCrossX).not.toBeNull();
      if (side === 'left') {
        expect(inlaneCrossX!).toBeGreaterThan(mCfg.outlanes.dividerX);
      } else {
        const rightDiv = 2 * game.sim.geom.centerX - mCfg.outlanes.dividerX;
        expect(inlaneCrossX!).toBeLessThan(rightDiv);
      }
      expect(violations(game.sim)).toBe(0);
    }
  });

  it('Outlane 外側球路未武裝護盾時落入落球口不卡球；側牆內導斜擋可導回主場；Kickback 啟用時自動回彈救球與充能', () => {
    // 1) 純 Simulation 預設無護盾武裝：直接進入 Outlane 應順暢落球
    const sim = trackSim(new Simulation(mCfg));
    const b = sim.placeInPlay({ x: -24.2, y: mCfg.ball.radius, z: 29 }, { x: 0, y: 0, z: 40 });
    stepFor(sim, 3, IDLE);
    expect(sim.balls.includes(b)).toBe(false);
    expect(sim.counters.drains).toBe(1);
    expect(violations(sim)).toBe(0);

    // 2) 上段沿左牆與高架下方滾落的球會被外牆三角導塊／高架單向帽導進主場中央（不進 Outlane、不卡球）
    for (const startPos of [
      [-24.8, -8],
      [-20.5, -2],
    ] as const) {
      const defGame = trackGame(new Game(mCfg));
      defGame.devPlace([startPos[0], startPos[1]], [0, 70]);
      for (let i = 0; i < 120; i++) defGame.step();
      expect(defGame.rules.stats.kickbacks).toBe(0);
      expect(defGame.sim.counters.drains).toBe(0);
      expect(defGame.sim.ballPos().x).toBeGreaterThan(-19.5);
      expect(violations(defGame.sim)).toBe(0);
    }

    // 3) 完整 Game：開局雙側護盾預設充能，第一次掉入左 Outlane 會穿過外圈跑道彈回主場中上方、消耗左護盾並加分
    const game = trackGame(new Game(mCfg));
    expect(game.rules.kickbacks).toEqual([true, true]);
    game.devPlace([-24.2, 31], [0, 80]);
    let minZ = Infinity;
    for (let i = 0; i < 150; i++) {
      game.step();
      if (game.sim.balls.length > 0) minZ = Math.min(minZ, game.sim.ballPos().z);
    }
    expect(minZ).toBeLessThan(-5);
    expect(game.rules.stats.kickbacks).toBe(1);
    expect(game.rules.kickbacks).toEqual([false, true]);
    expect(game.rules.score).toBeGreaterThanOrEqual(mCfg.rules.scores.kickback);
    expect(game.sim.counters.drains).toBe(0);
    expect(violations(game.sim)).toBe(0);

    // 4) 完成 Drop Targets 全倒可重新充能已消耗的護盾
    const ts = game.sim.geom.targets;
    for (let idx = 0; idx < ts.length; idx++) {
      const t = ts[idx];
      game.devPlace([t.x + t.nx * 3.5, t.z + t.nz * 3.5], [-t.nx * 140, -t.nz * 140]);
      for (let k = 0; k < 20; k++) game.step();
    }
    expect(game.rules.kickbacks).toEqual([true, true]);
    expect(violations(game.sim)).toBe(0);
  });
});

describe('T09-02：ABC Rollover（含擋板切燈）與 Drop Targets 可擊倒目標組', () => {
  it('球穿過頂部 A/B/C 通道計分亮燈，按左右擋板可循環切燈，三燈全亮提升倍率', () => {
    const game = trackGame(new Game(mCfg));
    const ros = game.sim.geom.rollovers;
    expect(ros.length).toBe(3);

    // 穿過 A 通道
    game.devPlace([ros[0].cx, ros[0].z - 3], [0, 90]);
    for (let i = 0; i < 20; i++) game.step();
    expect(game.rules.rolloverLights).toEqual([true, false, false]);
    expect(game.rules.stats.rolloverHits).toBe(1);

    // 按右擋板往右切燈：[true, false, false] -> [false, true, false]
    game.step({ left: false, right: true, launch: false });
    expect(game.rules.rolloverLights).toEqual([false, true, false]);

    // 按左擋板往左切回：[false, true, false] -> [true, false, false]
    game.step({ left: true, right: false, launch: false });
    expect(game.rules.rolloverLights).toEqual([true, false, false]);

    // 再穿過 B、C 通道觸發全亮結算倍率 +1
    const bonusBefore = game.rules.bonusX;
    game.devPlace([ros[1].cx, ros[1].z - 3], [0, 90]);
    for (let i = 0; i < 20; i++) game.step();
    game.devPlace([ros[2].cx, ros[2].z - 3], [0, 90]);
    for (let i = 0; i < 20; i++) game.step();

    expect(game.rules.stats.rolloverClears).toBe(1);
    expect(game.rules.bonusX).toBe(bonusBefore + 1);
    expect(game.rules.rolloverLights).toEqual([false, false, false]);
  });

  it('Drop Targets 擊倒後下沉不再阻擋球體；全倒後延後升起，且球占據上方時不嵌入', () => {
    const game = trackGame(new Game(mCfg));
    const ts = game.sim.geom.targets;

    // 依序擊倒第 0 與第 1 顆立靶
    for (const idx of [0, 1]) {
      const t = ts[idx];
      game.devPlace([t.x + t.nx * 3.5, t.z + t.nz * 3.5], [-t.nx * 140, -t.nz * 140]);
      for (let i = 0; i < 20; i++) game.step();
      expect(game.sim.targetDropped[idx]).toBe(true);
    }

    // 確認第 0 顆已關閉碰撞：球從正面直射過去不會被反彈（z 會穿過 t.z）
    const t0 = ts[0];
    const passBall = game.sim.placeInPlay({ x: t0.x, y: mCfg.ball.radius, z: t0.z + 3.0 }, { x: 0, y: 0, z: -120 });
    for (let i = 0; i < 10; i++) game.step();
    expect(passBall.body.translation().z).toBeLessThan(t0.z - 1.0);
    expect(violations(game.sim)).toBe(0);

    // 擊倒最後第 2 顆：觸發全倒獎勵；隨後在 t0 上方靜置一顆球擋住升起
    const t2 = ts[2];
    game.devPlace([t2.x + t2.nx * 3.5, t2.z + t2.nz * 3.5], [-t2.nx * 140, -t2.nz * 140]);
    for (let i = 0; i < 20; i++) game.step();
    expect(game.rules.stats.dropBankClears).toBe(1);
    expect(game.sim.targetDropped).toEqual([true, true, true]);

    // 在 t0 正上方靜置球體撐過 resetDelay，目標必須繼續保持下沉且 0 嵌入違規
    game.devPlace([t0.x, t0.z], [0, 0]);
    for (let i = 0; i < Math.round((mCfg.targets.resetDelay + 0.3) / game.sim.dt); i++) {
      game.sim.balls[0]?.body.setTranslation({ x: t0.x, y: mCfg.ball.radius, z: t0.z }, true);
      game.sim.balls[0]?.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      game.step();
    }
    expect(game.sim.targetDropped).toEqual([true, true, true]);
    expect(violations(game.sim)).toBe(0);

    // 移開球後立刻安全重置升起
    game.sim.removeAllBalls();
    for (let i = 0; i < 5; i++) game.step();
    expect(game.sim.targetDropped).toEqual([false, false, false]);
    expect(violations(game.sim)).toBe(0);
  });
});

describe('T09-03：Auto-Plunger 自動發球器', () => {
  it('球保護重發時自動蓄能並將球擊發進場，且不誤判技巧路線', () => {
    const game = trackGame(new Game(mCfg));
    // 先手發開局進入保護期
    game.sim.launchWithSpeed(260);
    for (let i = 0; i < 180 && game.sim.balls[0]?.phase !== 'play'; i++) game.step();
    expect(game.rules.saveActive).toBe(true);

    // 落球觸發球保護
    game.devPlace([-2.6, 40], [0, 60]);
    for (let i = 0; i < 360 && game.rules.stats.ballSaves === 0; i++) game.step();
    expect(game.rules.stats.ballSaves).toBe(1);

    // 等候 serveDelay + autoPlunger.delay 後自動擊發進場
    let autoLaunched = false;
    for (let i = 0; i < 600; i++) {
      game.step();
      if (game.sim.autoPlungerCharge > 0) autoLaunched = true;
      if (game.sim.balls[0]?.phase === 'play') break;
    }
    expect(autoLaunched).toBe(true);
    expect(game.sim.balls[0]?.phase).toBe('play');
    expect(game.rules.stats.skillShots).toBe(0);
    expect(violations(game.sim)).toBe(0);
  });
});

describe('T09-06 / T09-07：音場與觸覺無環境 API 時安全降級', () => {
  it('無 AudioContext 時 updateAmbience / setBgmVolume 不拋錯；無 vibrate 時 Haptics 安全無操作', () => {
    const sfx = new Sfx(false, 0.9, 0.5);
    sfx.setBgmVolume(0.75);
    expect(sfx.bgmVolume).toBeCloseTo(0.75, 2);
    expect(() => sfx.updateAmbience(1 / 60, { active: true, intensity: 'wizard', ballSpeed: 180 })).not.toThrow();
    sfx.play('slingshot');
    sfx.play('rollover');
    sfx.play('autoLaunch');
    sfx.dispose();

    const h = new Haptics(true);
    expect(h.pulse('flipper')).toBe(false);
    expect(h.pulse('major')).toBe(false);
  });
});

describe('T09-04：modern 檯面物理安全回歸（卡球搜尋 ＋ 50 連高速測試）', () => {
  it('在 modern 檯面全場放球：任何位置皆不卡死，且 classic 基準配置維持完整', () => {
    expect(cCfg.preset).toBe('classic');
    const stuck: string[] = [];
    let runs = 0;
    const ol = mCfg.outlanes;
    for (let z = -48; z <= 40; z += 4) {
      for (let x = -24; x <= 19; x += 2.5) {
        // 避開與 Slingshot 內部幾何明顯重疊的區域；交給 sim.step() + violations 篩除起點嵌入
        for (const vx of [-40, 40]) {
          const sim = new Simulation(mCfg);
          const b = sim.placeInPlay({ x, y: mCfg.ball.radius + 0.01, z }, { x: vx, y: 0, z: 0 });
          sim.step();
          if (violations(sim)) {
            sim.phys.free();
            continue;
          }
          runs++;
          let slow = 0;
          for (let i = 0; i < 6 * 120; i++) {
            sim.step();
            if (!sim.balls.includes(b)) break;
            const p = b.body.translation();
            if (p.y > 3) break;
            slow = sim.ballSpeed(b) < 2 ? slow + 1 : 0;
            if (slow > 240) {
              stuck.push(`(${x},${z})→(${p.x.toFixed(1)},${p.z.toFixed(1)})`);
              break;
            }
          }
          sim.phys.free();
        }
      }
    }
    console.log(`modern trap search (divX=${ol.dividerX}): ${runs} drops, stuck ${stuck.length} ${stuck.slice(0, 8).join(' ')}`);
    expect(stuck).toEqual([]);
  });

  it('modern 檯面連續 50 次固定高速發球：0 穿牆／嵌入／出界／卡死／上下層誤撞', () => {
    const res = runHighSpeedBatch({ runs: 50, cfg: mCfg });
    console.log('modern 50-run batch:', res.totals, `ms=${res.ms.toFixed(0)}`);
    expect(res.passed).toBe(true);
    expect(res.totals.flipperHits).toBeGreaterThan(100);
    expect(res.totals.tunnels).toBe(0);
    expect(res.totals.penetrations).toBe(0);
    expect(res.totals.escapes).toBe(0);
    expect(res.totals.stucks).toBe(0);
    expect(res.totals.layerHits).toBe(0);
  });
});

describe('v0.9.2 倒靶與球輪', () => {
  function hitFirst(game: Game) {
    const t = game.sim.geom.targets[0];
    game.devPlace([t.x + t.nx * 3.5, t.z + t.nz * 3.5], [-t.nx * 140, -t.nz * 140]);
    for (let i = 0; i < 20; i++) game.step();
    expect(game.sim.targetDropped[0]).toBe(true);
    expect(game.rules.lights[0]).toBe(true);
  }

  it('扣輪重置靶與燈，下一輪能實際擊中同一靶', () => {
    const game = trackGame(new Game(mCfg));
    hitFirst(game);
    game.devPlace([0, mCfg.drain.lineZ + 0.5], [0, 40]);
    for (let i = 0; i < 240 && !game.sim.readyBall; i++) game.step();
    expect(game.rules.ball).toBe(2);
    expect(game.sim.readyBall).toBeTruthy();
    expect(game.rules.lights.some(Boolean)).toBe(false);
    expect(game.sim.targetDropped.some(Boolean)).toBe(false);
    hitFirst(game);
    expect(game.rules.stats.targetHits).toBe(2);
  });

  it.each(['save', 'lock', 'multiball'])('%s 同輪保留靶與燈', (mode) => {
    const game = trackGame(new Game(mCfg));
    hitFirst(game);
    const r = game.rules;
    if (mode === 'lock') {
      game.devLightLock();
      r.handle({ type: 'ramp', ball: game.sim.balls[0].id, ramp: 'left' }, game);
      expect(r.locked).toBe(1);
    } else {
      game.devPlace([0, mCfg.drain.lineZ + 0.5], [0, 40]);
      if (mode === 'save') r.handle({ type: 'enterPlay', ball: game.sim.balls[0].id }, game);
      else {
        r.multiball = true;
        game.releaseExtraBall();
      }
      game.step();
      expect(game.sim.counters.drains).toBe(1);
    }
    if (mode !== 'multiball') {
      for (let i = 0; i < 240 && !game.sim.readyBall; i++) game.step();
      expect(game.sim.readyBall).toBeTruthy();
    } else expect(game.ballsInPlay()).toBe(1);
    expect(r.ball).toBe(1);
    expect(r.lights[0]).toBe(true);
    expect(game.sim.targetDropped[0]).toBe(true);
  });
});

describe('v0.9.3 Jackpot 與動態引導燈', () => {
  class FakeHost implements RulesHost {
    onTable = 1;
    inPlay = 1;
    resetCalls: boolean[] = [];
    ballsOnTable() {
      return this.onTable;
    }
    ballsInPlay() {
      return this.inPlay;
    }
    resetTargets(safe = false) {
      this.resetCalls.push(safe);
    }
    scheduleServe() {}
    releaseExtraBall() {
      this.onTable++;
      this.inPlay++;
    }
    lockBall() {}
  }

  const ev = {
    ramp: (ramp: 'left' | 'right'): GameEvent => ({ type: 'ramp', ball: 1, ramp }),
    target: (index: number): GameEvent => ({ type: 'target', ball: 1, index, impact: 120 }),
    bumper: { type: 'bumper', ball: 1, index: 0 } as GameEvent,
    drain: { type: 'drain', ball: 1, escaped: false } as GameEvent,
    kickback: { type: 'kickback', ball: 1, side: 'left', index: 0 } as GameEvent,
  };

  it('雙球啟動進入 ramp1，左→右→整組目標依序頒發 5,000 / 10,000 / 30,000，重複高架不推進且不污染目標燈', () => {
    const r = new GameRules(mCfg);
    const h = new FakeHost();
    r.lights.fill(true);

    // 啟動雙球的那趟右坡照原分計，不提前領 Jackpot
    r.handle(ev.ramp('right'), h);
    expect(r.multiball).toBe(true);
    expect(r.jackpot.active).toBe(true);
    expect(r.jackpot.stage).toBe('ramp1');
    expect(r.stats.jackpots).toBe(0);

    // 階段 1：左高架 → 5,000（先等 combo 視窗過期；另完成任務 0「左右高架各一次」+3,000）
    r.tick(mCfg.rules.combo.window + 1);
    r.takeEvents();
    let s = r.score;
    r.handle(ev.ramp('left'), h);
    expect(r.score - s).toBe(mCfg.rules.scores.ramp * 2 + 5000 + mCfg.rules.missions.reward);
    expect(r.takeEvents().find((e) => e.type === 'jackpot')).toMatchObject({ tier: 1, points: 5000, loop: 0 });
    expect(r.jackpot.stage).toBe('ramp2');
    expect(r.jackpot.nextRamp).toBe('right');

    // 重複再打左高架不推進階段 2
    r.handle(ev.ramp('left'), h);
    expect(r.jackpot.stage).toBe('ramp2');

    // 階段 2：右高架 → 10,000，進入 targets 並要求安全升靶
    r.tick(mCfg.rules.combo.window + 1);
    r.takeEvents();
    s = r.score;
    r.handle(ev.ramp('right'), h);
    expect(r.score - s).toBe(mCfg.rules.scores.ramp * 2 + 10000);
    expect(r.takeEvents().find((e) => e.type === 'jackpot')).toMatchObject({ tier: 2, points: 10000, loop: 0 });
    expect(r.jackpot.stage).toBe('targets');
    expect(h.resetCalls).toEqual([true]);

    // 階段 3：依序擊中 3 顆目標（可重複打同一顆，須全中才拿 Super Jackpot）
    r.handle(ev.target(0), h);
    r.handle(ev.target(0), h);
    r.handle(ev.target(1), h);
    expect(r.jackpot.targetsHit).toEqual([true, true, false]);
    expect(r.lights.some(Boolean)).toBe(false);

    r.takeEvents();
    s = r.score;
    r.handle(ev.target(2), h);
    expect(r.score - s).toBe(mCfg.rules.scores.target * 2 + 30000);
    expect(r.takeEvents().find((e) => e.type === 'jackpot')).toMatchObject({ tier: 3, points: 30000, loop: 0 });
    expect(r.stats.jackpots).toBe(3);
    expect(r.stats.superJackpots).toBe(1);
    expect(r.jackpot.loop).toBe(1);
    expect(r.jackpot.stage).toBe('ramp1');
    expect(r.jackpot.nextReward).toBe(6000);
    expect(r.lights.some(Boolean)).toBe(false);
  });

  it('三球啟動與迴圈 +20% 獎金累進（含上限），風暴中固定不乘風暴倍率但計入風暴基數', () => {
    const r = new GameRules(mCfg);
    const h = new FakeHost();
    r.takeEvents();

    // 鎖滿 2 顆啟動三球
    r.lockLit = true;
    r.handle(ev.ramp('left'), h);
    r.lockLit = true;
    r.handle(ev.ramp('left'), h);
    expect(r.multiball).toBe(true);
    expect(h.inPlay).toBe(3);
    expect(r.jackpot.stage).toBe('ramp1');

    // 完成第 1 輪後進入第 2 輪，並開啟重力風暴驗證不乘風暴倍率但列入 wizardScore
    r.handle(ev.ramp('left'), h);
    r.handle(ev.ramp('right'), h);
    for (let i = 0; i < 3; i++) r.handle(ev.target(i), h);
    expect(r.jackpot.loop).toBe(1);

    r.tick(mCfg.rules.combo.window + 1);
    r.devStartWizard();
    r.takeEvents();
    const s = r.score;
    r.handle(ev.ramp('right'), h);
    // 高架擊球 ×3（三球）×3（風暴）+ Jackpot 階段 1 固定 6,000（5000 * 1.2）
    expect(r.takeEvents().find((e) => e.type === 'jackpot')).toMatchObject({ tier: 1, points: 6000, loop: 1 });
    expect(r.score - s).toBe(mCfg.rules.scores.ramp * 9 + 6000);
    expect(r.wizardScore).toBe(mCfg.rules.scores.ramp * 9 + 6000);

    // 驗證第 30 輪仍受 maxLoopMultiplier 上限保護
    r.handle(ev.ramp('left'), h);
    for (let i = 0; i < 3; i++) r.handle(ev.target(i), h);
    const maxMult = mCfg.rules.jackpot.maxLoopMultiplier;
    for (let k = 0; k < 20; k++) {
      r.handle(ev.ramp('left'), h);
      r.handle(ev.ramp('right'), h);
      for (let i = 0; i < 3; i++) r.handle(ev.target(i), h);
    }
    expect(r.jackpot.nextReward).toBe(Math.round(mCfg.rules.jackpot.stageScores[0] * maxMult));
  });

  it('多球結束或 TILT 清除 Jackpot 進度，TILT 期間不發 Jackpot', () => {
    const r = new GameRules(mCfg);
    const h = new FakeHost();
    r.lights.fill(true);
    r.handle(ev.ramp('right'), h);
    r.handle(ev.ramp('left'), h);
    expect(r.jackpot.stage).toBe('ramp2');

    // 落球剩下 1 顆結束多球 → Jackpot 重置為 idle
    h.onTable = 1;
    h.inPlay = 1;
    r.handle(ev.drain, h);
    expect(r.multiball).toBe(false);
    expect(r.jackpot.active).toBe(false);
    expect(r.jackpot.stage).toBe('idle');

    // 重新啟動雙球並進入 targets，TILT 立即重置且不給獎
    r.lights.fill(true);
    r.handle(ev.ramp('right'), h);
    r.handle(ev.ramp('left'), h);
    r.handle(ev.ramp('right'), h);
    expect(r.jackpot.stage).toBe('targets');
    const t = mCfg.rules.tilt;
    for (let i = 0; i <= t.warnings + 1; i++) r.onNudge();
    expect(r.tilted).toBe(true);
    expect(r.jackpot.active).toBe(false);
    const beforeTiltScore = r.score;
    for (let i = 0; i < 3; i++) r.handle(ev.target(i), h);
    expect(r.score).toBe(beforeTiltScore);
  });

  it('guideState() 正確輸出任務、護盾再充能、鎖球／多球與 Jackpot 優先權，TILT 全滅', () => {
    const r = new GameRules(mCfg);
    const h = new FakeHost();
    // 任務 0：左右高架各一次
    expect(r.guideState().leftRamp).toBe('mission');
    expect(r.guideState().rightRamp).toBe('mission');
    r.handle(ev.ramp('left'), h);
    expect(r.guideState().leftRamp).toBe('none');
    expect(r.guideState().rightRamp).toBe('mission');

    // 完成任務 0 → 任務 1：彈跳柱 10 次
    r.handle(ev.ramp('right'), h);
    expect(r.guideState().bumpers).toBe('mission');
    for (let i = 0; i < 10; i++) r.handle(ev.bumper, h);
    // 任務 2：連續高架 ×2
    expect(r.guideState().leftRamp).toBe('mission');
    expect(r.guideState().rightRamp).toBe('mission');

    // 護盾消耗 → rollovers 與 targets 亮起 kickback 引導
    r.handle(ev.kickback, h);
    expect(r.guideState().kickbackNeedRecharge).toBe(true);
    expect(r.guideState().rollovers).toBe('kickback');
    expect(r.guideState().targets).toBe('kickback');

    // 鎖球燈亮、三燈全亮分別覆寫左右高架為 lock 與 multiball
    r.lockLit = true;
    r.lights.fill(true);
    expect(r.guideState().leftRamp).toBe('lock');
    expect(r.guideState().rightRamp).toBe('multiball');

    // 進入雙球 → Jackpot 最高優先權覆蓋
    r.handle(ev.ramp('right'), h);
    expect(r.guideState().leftRamp).toBe('jackpot');
    expect(r.guideState().rightRamp).toBe('jackpot');
    r.handle(ev.ramp('right'), h);
    expect(r.guideState().leftRamp).toBe('jackpot');
    expect(r.guideState().rightRamp).toBe('none');
    r.handle(ev.ramp('left'), h);
    expect(r.guideState().targets).toBe('jackpot');

    // TILT 全滅
    const t = mCfg.rules.tilt;
    for (let i = 0; i <= t.warnings + 1; i++) r.onNudge();
    expect(r.guideState()).toEqual({
      leftRamp: 'none',
      rightRamp: 'none',
      targets: 'none',
      rollovers: 'none',
      bumpers: 'none',
      spinner: 'none',
      kickbackNeedRecharge: false,
    });
  });

  it('進化版物理整合：雙球期間先擊倒靶，完成兩側高架進入 targets 時安全升靶且 0 穿透，能完整領取 Super Jackpot', () => {
    const game = trackGame(new Game(mCfg));
    game.devLightAll();
    const shR = mCfg.dev.rampShots.right;
    const shL = mCfg.dev.rampShots.left;
    // 以發射高架啟動雙球
    game.devPlace([shR.pos[0], shR.pos[1]], [shR.vel[0], shR.vel[1]]);
    for (let i = 0; i < 180 && !game.rules.multiball; i++) game.step();
    expect(game.rules.multiball).toBe(true);
    expect(game.rules.jackpot.stage).toBe('ramp1');

    // 先擊倒 1 顆 Drop Target（此時還在 ramp1，尚未計入 Super Jackpot）
    const t0 = game.sim.geom.targets[0];
    game.sim.addBallInPlay(
      { x: t0.x + t0.nx * 3.5, y: mCfg.ball.radius, z: t0.z + t0.nz * 3.5 },
      { x: -t0.nx * 140, y: 0, z: -t0.nz * 140 },
    );
    for (let i = 0; i < 20; i++) game.step();
    expect(game.sim.targetDropped[0]).toBe(true);

    // 經由規則／模擬推進完成左、右高架進入 targets 階段 → 應觸發安全升靶且 0 違規
    const bid = game.sim.balls[0].id;
    game.rules.handle({ type: 'ramp', ball: bid, ramp: 'left' }, game);
    game.rules.handle({ type: 'ramp', ball: bid, ramp: 'right' }, game);
    for (let i = 0; i < 10; i++) game.step();
    expect(game.rules.jackpot.stage).toBe('targets');
    expect(game.sim.targetDropped.some(Boolean)).toBe(false);

    // 逐一擊倒 3 顆直立靶領取 Super Jackpot
    for (const t of game.sim.geom.targets) {
      game.sim.addBallInPlay({ x: t.x + t.nx * 3.5, y: mCfg.ball.radius, z: t.z + t.nz * 3.5 }, { x: -t.nx * 140, y: 0, z: -t.nz * 140 });
      for (let i = 0; i < 20; i++) game.step();
    }
    expect(game.rules.stats.superJackpots).toBe(1);
    expect(game.rules.jackpot.loop).toBe(1);
    expect(violations(game.sim)).toBe(0);
    // 只保留參考檢查 shL 存在
    expect(shL.pos.length).toBe(2);
  });
});

describe('v0.9.4 難度分級與平衡測試', () => {
  it('三種難度設定正確且 100% 沿用物理與幾何參數', () => {
    expect(parseDifficulty('casual')).toBe('casual');
    expect(parseDifficulty('standard')).toBe('standard');
    expect(parseDifficulty('expert')).toBe('expert');
    expect(parseDifficulty('hard')).toBeNull();
    expect(DIFFICULTIES.casual.label).toBe('休閒');

    const stdModern = getTableConfig('modern', 'standard');
    const casModern = getTableConfig('modern', 'casual');
    const expModern = getTableConfig('modern', 'expert');

    // 標準難度直接回傳基準設定參照，確保零變動
    expect(stdModern).toBe(mCfg);
    expect(getTableConfig('classic', 'standard')).toBe(cCfg);

    expect(casModern.difficulty).toBe('casual');
    expect(casModern.rules.ballsPerGame).toBe(5);
    expect(casModern.rules.ballSave.seconds).toBe(15);
    expect(casModern.outlanes.kickback.startArmed).toBe(true);
    expect(casModern.outlanes.kickback.rechargeOnRollover).toBe(true);

    expect(expModern.difficulty).toBe('expert');
    expect(expModern.rules.ballsPerGame).toBe(3);
    expect(expModern.rules.ballSave.seconds).toBe(5);
    expect(expModern.outlanes.kickback.startArmed).toBe(false);
    expect(expModern.outlanes.kickback.rechargeOnRollover).toBe(false);

    // 物理與幾何參數維持完全一致
    for (const c of [casModern, expModern]) {
      expect(c.table).toBe(mCfg.table);
      expect(c.physics).toBe(mCfg.physics);
      expect(c.flipper).toBe(mCfg.flipper);
      expect(c.plunger).toBe(mCfg.plunger);
      expect(c.slingshots).toBe(mCfg.slingshots);
      expect(c.ramps).toBe(mCfg.ramps);
      expect(c.outlanes.dividerX).toBe(mCfg.outlanes.dividerX);
    }
  });

  it('專家模式開輪無護盾、ABC 不回充護盾、引導燈不誤指 ABC，僅 Drop Targets 全倒可回充', () => {
    const expCfg = getTableConfig('modern', 'expert');
    const game = trackGame(new Game(expCfg));
    const r = game.rules;
    const bid = game.sim.balls[0].id;

    // 開輪無護盾，Simulation step 亦不武裝 kickback
    expect(r.kickbacks).toEqual([false, false]);
    game.step();
    expect(game.sim.kickbackArmed).toEqual([false, false]);

    // 引導燈在未啟用 rollover 回充時不得指派 ABC 為 kickback，只能指 targets
    const g0 = r.guideState();
    expect(g0.kickbackNeedRecharge).toBe(true);
    expect(g0.rollovers).toBe('none');
    expect(g0.targets).toBe('kickback');

    // 完成 ABC 全亮：加分與結算倍率照常提升，但不回充護盾
    const scoreBefore = r.score;
    for (let i = 0; i < 3; i++) r.handle({ type: 'rollover', ball: bid, index: i }, game);
    expect(r.score).toBeGreaterThan(scoreBefore + expCfg.rules.scores.rolloverClear);
    expect(r.bonusX).toBe(2);
    expect(r.kickbacks).toEqual([false, false]);

    // 完成 Drop Targets 全倒後雙側護盾回充，並在下一 step 同步給 sim
    r.handle({ type: 'dropBankClear', ball: bid }, game);
    expect(r.kickbacks).toEqual([true, true]);
    game.step();
    expect(game.sim.kickbackArmed).toEqual([true, true]);
    expect(r.guideState().kickbackNeedRecharge).toBe(false);
  });

  it('LocalPrefs 依「檯面 × 難度」分榜保存並自動遷移舊版 bestByTable', () => {
    const store = new Map<string, string>();
    const kv: KeyValueStore = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
    };
    kv.setItem('gravity-station.v1', JSON.stringify({ best: 25000, bestByTable: { classic: 9500, modern: 25000 }, tablePreset: 'modern' }));
    const p1 = new LocalPrefs(kv);
    expect(p1.difficulty).toBe('standard');
    expect(p1.bestFor('classic')).toBe(9500);
    expect(p1.bestFor('classic', 'standard')).toBe(9500);
    expect(p1.bestFor('modern', 'standard')).toBe(25000);
    expect(p1.bestFor('modern', 'expert')).toBe(0);

    p1.setDifficulty('expert');
    p1.offerBestFor('modern', 14200, 'expert');
    p1.offerBestFor('modern', 31000, 'casual');

    const p2 = new LocalPrefs(kv);
    expect(p2.difficulty).toBe('expert');
    expect(p2.bestFor('modern', 'standard')).toBe(25000);
    expect(p2.bestFor('modern', 'expert')).toBe(14200);
    expect(p2.bestFor('modern', 'casual')).toBe(31000);
    expect(p2.best).toBe(31000);
  });

  it('runBalanceSuite 以固定種子執行具確定性且無致命物理違規', () => {
    const a = runBalanceSuite({
      preset: 'modern',
      difficulty: 'standard',
      runs: 6,
      seed: 20261216,
      maxSecondsPerBall: 20,
      botActiveSeconds: 10,
    });
    const b = runBalanceSuite({
      preset: 'modern',
      difficulty: 'standard',
      runs: 6,
      seed: 20261216,
      maxSecondsPerBall: 20,
      botActiveSeconds: 10,
    });
    expect(a.passed).toBe(true);
    expect(a.violations.criticalTotal).toBe(0);
    expect(a.violations.staticTunnels).toBe(0);
    expect(a.violations.staticPenetrations).toBe(0);
    expect(a.violations.stucks).toBe(0);
    expect(a.avgScore).toBe(b.avgScore);
    expect(a.totalDrains).toBe(b.totalDrains);
    expect(a.leftOutlaneDrains).toBe(b.leftOutlaneDrains);
    expect(a.rightOutlaneDrains).toBe(b.rightOutlaneDrains);

    const exp = runBalanceSuite({
      preset: 'modern',
      difficulty: 'expert',
      runs: 6,
      seed: 20261216,
      maxSecondsPerBall: 20,
      botActiveSeconds: 10,
    });
    expect(exp.passed).toBe(true);
    expect(exp.violations.criticalTotal).toBe(0);
    expect(exp.violations.staticTunnels).toBe(0);
    expect(exp.violations.staticPenetrations).toBe(0);
    expect(exp.violations.stucks).toBe(0);
    expect(typeof exp.kickbackTriggers).toBe('number');
  });
});
