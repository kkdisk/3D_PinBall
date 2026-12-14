/**
 * M1 驗收自動化：高架（實體 3D、回到正確側、上下層分離、一趟只計一次）、目標、技巧路線、
 * 雙球（只啟動一次、依序落球只扣一個球輪）、三球一局與重玩。
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Game } from '../src/game/game';
import { GameRules, type RulesHost } from '../src/game/rules';
import { rampSurfaceAt } from '../src/ramps';
import { initRapier } from '../src/sim/physics';
import { Simulation, type Controls, type GameEvent } from '../src/sim/simulation';
import { tableConfig as cfg } from '../src/tableConfig';
import { IDLE, violations } from './helpers';

let sims: Simulation[] = [];
const track = <T extends Simulation>(s: T) => {
  sims.push(s);
  return s;
};

beforeAll(async () => {
  await initRapier();
});
afterEach(() => {
  for (const s of sims) s.phys.free();
  sims = [];
});

/** 記錄每顆球完成高架後回到桌面（內回球道）時的 x，以及高架上的最高點 */
interface Trip {
  ball: number;
  ramp: string;
  returnX: number | null;
}

function runAndTrack(sim: Simulation, seconds: number, controlsAt: (t: number) => Controls = () => IDLE) {
  const events: GameEvent[] = [];
  const trips: Trip[] = [];
  const pending = new Map<number, Trip>();
  let maxY = 0;
  const n = Math.round(seconds / sim.dt);
  for (let i = 0; i < n && sim.balls.length; i++) {
    sim.step(controlsAt(i * sim.dt));
    for (const e of sim.takeGameEvents()) {
      events.push(e);
      if (e.type === 'ramp') {
        const t: Trip = { ball: e.ball, ramp: e.ramp, returnX: null };
        trips.push(t);
        pending.set(e.ball, t);
      }
    }
    for (const b of sim.balls) {
      const p = b.body.translation();
      maxY = Math.max(maxY, p.y);
      const t = pending.get(b.id);
      if (t && p.y < 2 && p.z > 20) {
        t.returnX = p.x;
        pending.delete(b.id);
      }
    }
  }
  return { events, trips, maxY };
}

const count = (ev: GameEvent[], type: GameEvent['type']) => ev.filter((e) => e.type === type).length;

describe('高架：實體 3D 路面、回到預期側、上下層分離', () => {
  const sim0 = () => new Simulation();

  it('兩條高架都是真的有高度的路面（最高點 > 5 cm，薄板底面高於下層球頂）', () => {
    const sim = track(sim0());
    for (const r of sim.geom.ramps) {
      const top = Math.max(...r.samples.map((s) => s.y));
      expect(top).toBeGreaterThan(5);
      // 中點（迴轉處）的路面
      const mid = r.samples[r.mid.index];
      expect(rampSurfaceAt(r, mid.x, mid.z)).toBeCloseTo(mid.y, 1);
      expect(mid.y - cfg.ramps.slabThickness).toBeGreaterThan(cfg.ball.radius * 2 + 0.5);
    }
  });

  for (const side of ['left', 'right'] as const) {
    it(`${side === 'left' ? '左環形高架' : '右直坡'}：開發測試球完成一趟、只計一次、回到${side === 'left' ? '左' : '右'}內回球道`, () => {
      const sim = track(sim0());
      const sh = cfg.dev.rampShots[side];
      sim.placeInPlay({ x: sh.pos[0], y: cfg.ball.radius, z: sh.pos[1] }, { x: sh.vel[0], y: 0, z: sh.vel[1] });
      const r = runAndTrack(sim, 6);
      console.log(`${side} ramp shot: maxY ${r.maxY.toFixed(2)} trips ${JSON.stringify(r.trips)}`);
      expect(count(r.events, 'ramp')).toBe(1);
      expect(r.trips[0].ramp).toBe(side);
      expect(r.maxY).toBeGreaterThan(cfg.ball.upperLayerY + 2);
      const rx = r.trips[0].returnX!;
      expect(rx).not.toBeNull();
      if (side === 'left') expect(rx).toBeLessThan(cfg.inlanes.left.innerX);
      else expect(rx).toBeGreaterThan(cfg.inlanes.right.innerX);
      expect(violations(sim)).toBe(0);
    });
  }

  it('擋板打得上兩條高架：由內回球道送球、掃描按鍵時機，兩條都有完成且回到正確側，全程無上下層誤撞', () => {
    const results: Record<string, number> = { left: 0, right: 0 };
    let wrongSide = 0;
    let bad = 0;
    let runs = 0;
    for (const feed of ['left', 'right'] as const) {
      for (const flip of ['left', 'right'] as const) {
        for (let t = 0.8; t <= 1.3; t += 0.02) {
          const sim = track(new Simulation());
          const f = cfg.dev.feed[feed];
          sim.placeInPlay({ x: f[0], y: cfg.ball.radius, z: f[1] }, { x: 0, y: 0, z: 0 });
          const r = runAndTrack(sim, 6, (tt) => {
            const press = tt >= t && tt < t + 0.35;
            return { left: flip === 'left' && press, right: flip === 'right' && press, launch: false };
          });
          for (const trip of r.trips) {
            results[trip.ramp]++;
            if (trip.returnX !== null) {
              const ok = trip.ramp === 'left' ? trip.returnX < cfg.inlanes.left.innerX : trip.returnX > cfg.inlanes.right.innerX;
              if (!ok) wrongSide++;
            }
          }
          bad += violations(sim);
          runs++;
          sim.phys.free();
          sims.pop();
        }
      }
    }
    console.log(`flipper sweep (${runs} runs): ramp completions ${JSON.stringify(results)}, wrong side ${wrongSide}, violations ${bad}`);
    expect(results.left).toBeGreaterThan(0);
    expect(results.right).toBeGreaterThan(0);
    expect(wrongSide).toBe(0);
    expect(bad).toBe(0);
  });

  it('速度窗：200–300 cm/s 順入口射入兩條高架都完成；過慢會滾回來、不計分', () => {
    for (const side of ['left', 'right'] as const) {
      const sh = cfg.dev.rampShots[side];
      const sp = Math.hypot(sh.vel[0], sh.vel[1]);
      const done: number[] = [];
      for (const v of [120, 200, 250, 300]) {
        const sim = track(new Simulation());
        sim.placeInPlay({ x: sh.pos[0], y: cfg.ball.radius, z: sh.pos[1] }, { x: (sh.vel[0] / sp) * v, y: 0, z: (sh.vel[1] / sp) * v });
        const r = runAndTrack(sim, 6);
        if (count(r.events, 'ramp')) done.push(v);
        expect(violations(sim)).toBe(0);
      }
      console.log(`${side} ramp completes at ${done.join(', ')} cm/s`);
      expect(done).toEqual([200, 250, 300]);
    }
  });

  it('兩顆球同時各走一條高架：進出配對各算各的', () => {
    const sim = track(new Simulation());
    const L = cfg.dev.rampShots.left;
    const R = cfg.dev.rampShots.right;
    sim.placeInPlay({ x: L.pos[0], y: cfg.ball.radius, z: L.pos[1] }, { x: L.vel[0], y: 0, z: L.vel[1] });
    sim.addBallInPlay({ x: R.pos[0], y: cfg.ball.radius, z: R.pos[1] }, { x: R.vel[0], y: 0, z: R.vel[1] });
    const r = runAndTrack(sim, 6);
    const ramps = r.events.filter((e): e is Extract<GameEvent, { type: 'ramp' }> => e.type === 'ramp');
    expect(ramps.map((e) => e.ramp).sort()).toEqual(['left', 'right']);
    expect(new Set(ramps.map((e) => e.ball)).size).toBe(2);
    expect(violations(sim)).toBe(0);
  });

  it('反向走高架（從出口往上衝）或只擦過出口：不計分', () => {
    for (const r of new Simulation().geom.ramps) {
      // 反向：從回落段底部往上（逆著路徑）射
      const ex = r.samples[r.exit.index + 3];
      const sim = track(new Simulation());
      sim.placeInPlay({ x: ex.x, y: cfg.ball.radius + 0.2, z: ex.z }, { x: -ex.tx * 320, y: 0, z: -ex.tz * 320 });
      const back = runAndTrack(sim, 5);
      expect(count(back.events, 'ramp')).toBe(0);
      // 擦過出口：在出口判定線附近順向滾過，但從沒進過入口
      const sim2 = track(new Simulation());
      const g = r.samples[r.exit.index - 2];
      sim2.placeInPlay({ x: g.x, y: g.y + cfg.ball.radius + 0.1, z: g.z }, { x: g.tx * 60, y: 0, z: g.tz * 60 });
      const graze = runAndTrack(sim2, 3);
      expect(count(graze.events, 'ramp')).toBe(0);
      console.log(
        `${r.id}: reverse events ${back.events.map((e) => e.type).join(',') || '-'}; graze ${graze.events.map((e) => e.type).join(',') || '-'}`,
      );
    }
  });

  it('下層球從高架薄板段下方通過：不碰到高架、不算上下層違規', () => {
    for (const x of [-23, 18]) {
      const sim = track(new Simulation());
      sim.placeInPlay({ x, y: cfg.ball.radius, z: -12 }, { x: 0, y: 0, z: -260 });
      const touched = new Set<string>();
      // 一路往上穿過回落段與迴轉段的下方，直到頂部
      for (let i = 0; i < 240 && sim.balls.length && sim.balls[0].body.translation().z > -40; i++) {
        sim.step();
        for (const h of sim.balls[0].touching) touched.add(sim.phys.info.get(h)!.id);
      }
      expect(sim.balls[0].body.translation().z).toBeLessThanOrEqual(-40);
      expect([...touched].filter((id) => id.startsWith('ramp-'))).toEqual([]);
      expect(violations(sim)).toBe(0);
    }
  });
});

describe('目標與彈跳柱：一次撞擊只計一次', () => {
  it('正面射中央目標：只計一次目標分', () => {
    const sim = track(new Simulation());
    const t = sim.geom.targets[1];
    sim.placeInPlay({ x: t.x, y: cfg.ball.radius, z: t.z + 18 }, { x: 0, y: 0, z: -260 });
    const r = runAndTrack(sim, 1.5);
    expect(count(r.events, 'target')).toBe(1);
  });

  it('擋板打得到目標（掃描按鍵時機）', () => {
    let hits = 0;
    const idx = new Set<number>();
    for (const feed of ['left', 'right'] as const) {
      for (let t = 0.8; t <= 1.1; t += 0.02) {
        const sim = track(new Simulation());
        const f = cfg.dev.feed[feed];
        sim.placeInPlay({ x: f[0], y: cfg.ball.radius, z: f[1] }, { x: 0, y: 0, z: 0 });
        const r = runAndTrack(sim, 4, (tt) => {
          const p = tt >= t && tt < t + 0.35;
          return { left: feed === 'left' && p, right: feed === 'right' && p, launch: false };
        });
        for (const e of r.events) if (e.type === 'target') hits++, idx.add(e.index);
        sim.phys.free();
        sims.pop();
      }
    }
    console.log(`target sweep: ${hits} hits on targets ${[...idx].join(',')}`);
    expect(hits).toBeGreaterThan(0);
  });

  it('球貼著彈跳柱不動：只踢不重複計分', () => {
    const sim = track(new Simulation());
    const b = sim.geom.bumpers[0];
    sim.placeInPlay({ x: b.x, y: cfg.ball.radius, z: b.z - b.radius - cfg.ball.radius - 0.02 }, { x: 0, y: 0, z: 0 });
    const r = runAndTrack(sim, 0.1);
    expect(count(r.events, 'bumper')).toBeLessThanOrEqual(1);
  });
});

describe('卡球搜尋', () => {
  it('在整個主場放球（網格＋左右初速）：任何位置都不會卡住（不含內回球道頂端被斜擋與高架封住、進不去的空間）', () => {
    const stuck: string[] = [];
    let runs = 0;
    const il = cfg.inlanes;
    for (let z = -48; z <= 40; z += 3) {
      for (let x = -24; x <= 19; x += 2) {
        // 內回球道頂端：上有斜擋（高 4）、下有高架回落段實心，球從遊戲中進不去
        const inLaneTop = z > il.left.capOuterZ - 1 && z < 12 && (x < il.left.innerX || x > il.right.innerX);
        if (inLaneTop) continue;
        for (const vx of [-40, 40]) {
          const sim = new Simulation();
          const b = sim.placeInPlay({ x, y: cfg.ball.radius + 0.01, z }, { x: vx, y: 0, z: 0 });
          sim.step();
          if (violations(sim)) {
            sim.phys.free();
            continue; // 起點落在物件裡，略過
          }
          runs++;
          let slow = 0;
          for (let i = 0; i < 6 * 120; i++) {
            sim.step();
            if (!sim.balls.includes(b)) break;
            const p = b.body.translation();
            if (p.y > 3) break; // 上了高架，交給高架測試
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
    console.log(`trap search: ${runs} drops, stuck ${stuck.length} ${stuck.slice(0, 10).join(' ')}`);
    expect(stuck).toEqual([]);
  });
});

describe('搖檯', () => {
  it('↑ 對檯上的球加 nudge.up 的速度；冷卻中無效、冷卻後可再搖；發射道上的球不受影響', () => {
    const sim = track(new Simulation());
    const b = sim.placeInPlay({ x: -2.6, y: cfg.ball.radius, z: 0 }, { x: 0, y: 0, z: 0 });
    sim.step();
    const v0 = sim.ballVel(b);
    expect(sim.nudge('up')).toBe(true);
    const v1 = sim.ballVel(b);
    expect(v1.x - v0.x).toBeCloseTo(cfg.nudge.up[0], 3);
    expect(v1.z - v0.z).toBeCloseTo(cfg.nudge.up[1], 3);
    expect(sim.nudge('left')).toBe(false); // 冷卻中
    for (let i = 0; i < Math.ceil(cfg.nudge.cooldown / sim.dt) + 1; i++) sim.step();
    expect(sim.nudge('left')).toBe(true);
    expect(sim.counters.nudges).toBe(2);
    // 只有待發球：不動作
    const sim2 = track(new Simulation());
    sim2.serveBall();
    sim2.step();
    expect(sim2.nudge('up')).toBe(false);
    expect(sim2.ballSpeed()).toBeLessThan(1);
  });

  it('遊戲結束後搖檯無效', () => {
    const game = new Game();
    track(game.sim);
    game.devPlace([-2.6, 0], [0, 0]);
    game.rules.state = 'gameOver';
    expect(game.nudge('up')).toBe(false);
  });

  it('連續搖檯＋擋板亂按 30 秒（多顆球）：0 穿牆／嵌入／出界／上下層誤撞', () => {
    const sim = track(new Simulation());
    const f = cfg.dev.feed;
    sim.placeInPlay({ x: f.left[0], y: cfg.ball.radius, z: f.left[1] }, { x: 0, y: 0, z: 0 });
    sim.addBallInPlay({ x: f.right[0], y: cfg.ball.radius, z: f.right[1] }, { x: 0, y: 0, z: 0 });
    const dirs = ['up', 'left', 'right'] as const;
    let k = 0;
    let respawn = 0;
    for (let i = 0; i < 30 * 120; i++) {
      const t = i * sim.dt;
      if (sim.balls.length < 2) {
        const p = respawn++ % 2 ? f.right : f.left;
        sim.addBallInPlay({ x: p[0], y: cfg.ball.radius, z: p[1] }, { x: 0, y: 0, z: 0 });
      }
      if (i % 37 === 0) sim.nudge(dirs[k++ % 3]);
      const phase = (t * 3.1) % 1;
      sim.step({ left: phase < 0.3, right: phase > 0.45 && phase < 0.75, launch: false });
    }
    const c = sim.counters;
    console.log(
      `nudge stress: nudges ${c.nudges}, drains ${c.drains}, ramps ${c.rampCompletions}, violations ${JSON.stringify(sim.violations())}`,
    );
    expect(c.nudges).toBeGreaterThan(40);
    expect(c.tunnels + c.penetrations + c.escapes + c.layerHits).toBe(0);
  });
});

describe('技巧路線', () => {
  it(`適中發球（${cfg.skillShot.speedHint.join('–')} cm/s）有機會進技巧道；滿蓄力不會；每顆球只算一次`, () => {
    const hitSpeeds: number[] = [];
    for (let v = 180; v <= 224; v += 4) {
      const game = new Game();
      track(game.sim);
      game.sim.launchWithSpeed(v);
      for (let i = 0; i < 600; i++) game.step();
      const n = game.history.filter((e) => e.type === 'skillShot').length;
      expect(n).toBeLessThanOrEqual(1);
      if (n) {
        hitSpeeds.push(v);
        expect(game.rules.score).toBeGreaterThanOrEqual(cfg.rules.scores.skillShot);
      }
    }
    const full = new Game();
    track(full.sim);
    full.sim.launchWithSpeed(cfg.plunger.maxSpeed);
    for (let i = 0; i < 600; i++) full.step();
    console.log(`skill shot at ${hitSpeeds.join(', ')} cm/s`);
    expect(hitSpeeds.length).toBeGreaterThanOrEqual(2);
    expect(full.history.some((e) => e.type === 'skillShot')).toBe(false);
  });
});

describe('雙球（實際物理流程）', () => {
  it('三燈＋右坡 → 只放一顆側道球；兩顆依序落下只扣一個球輪', () => {
    const game = new Game();
    track(game.sim);
    const sh = cfg.dev.rampShots.right;
    game.devLightAll();
    game.devPlace(sh.pos, sh.vel);
    let maxBalls = 0;
    let rampScore = -1;
    const n = Math.round(15 / game.sim.dt);
    for (let i = 0; i < n; i++) {
      const before = game.rules.score;
      game.step();
      maxBalls = Math.max(maxBalls, game.sim.balls.filter((b) => b.phase === 'play').length);
      if (rampScore < 0 && game.rules.stats.rampCompletions.right) rampScore = game.rules.score - before;
      if (game.rules.ball === 2 && game.sim.readyBall) break;
    }
    const st = game.rules.stats;
    console.log(
      `multiball: starts ${st.multiballStarts}, max balls ${maxBalls}, ramp +${rampScore}, ballsLost ${st.ballsLost}, ball ${game.rules.ball}, score ${game.rules.score}`,
    );
    expect(st.multiballStarts).toBe(1);
    expect(rampScore).toBe(cfg.rules.scores.ramp); // 啟動那一次右坡 ×1
    expect(maxBalls).toBe(2);
    expect(game.sim.counters.drains).toBe(2);
    expect(st.ballsLost).toBe(1);
    expect(game.rules.ball).toBe(2);
    expect(game.rules.multiball).toBe(false);
    expect(game.rules.lights.every((l) => !l)).toBe(true);
    expect(violations(game.sim)).toBe(0);
  });
});

/** 規則單元測試用的假主機：直接控制「檯上幾顆球」 */
class FakeHost implements RulesHost {
  onTable = 1;
  inPlay = 1;
  serves = 0;
  releases = 0;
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
  locks: number[] = [];
  lockBall(ball: number) {
    this.locks.push(ball);
  }
  releaseExtraBall() {
    this.releases++;
    this.onTable++;
    this.inPlay++;
  }
}

describe('規則（GameRules 單元）', () => {
  const sc = cfg.rules.scores;
  // M1 計分語意：關掉 M3 的高架連續加分與球輪結算（M3 規則另有測試）
  const m1Cfg = {
    ...cfg,
    rules: { ...cfg.rules, combo: { ...cfg.rules.combo, bonusPerStep: 0 }, endBonus: { bumper: 0, target: 0, ramp: 0, skillShot: 0 } },
  } as unknown as typeof cfg;
  const ev = {
    bumper: { type: 'bumper', ball: 1, index: 0 } as GameEvent,
    target: (i: number) => ({ type: 'target', ball: 1, index: i, impact: 100 }) as GameEvent,
    ramp: (r: string) => ({ type: 'ramp', ball: 1, ramp: r }) as GameEvent,
    drain: { type: 'drain', ball: 1, escaped: false } as GameEvent,
  };

  it('計分：彈跳柱 100、目標 500、高架 1000、技巧 500', () => {
    const r = new GameRules(m1Cfg);
    const h = new FakeHost();
    r.handle(ev.bumper, h);
    r.handle(ev.target(0), h);
    r.handle(ev.ramp('left'), h);
    r.handle({ type: 'skillShot', ball: 1 }, h);
    expect(r.score).toBe(sc.bumper + sc.target + sc.ramp + sc.skillShot);
  });

  it('雙球：只在三燈全亮＋右坡啟動一次；啟動那次 ×1，之後雙球在檯 ×2；雙球中不累積燈；落一顆回 ×1 不扣球', () => {
    const r = new GameRules(m1Cfg);
    const h = new FakeHost();
    r.handle(ev.ramp('right'), h); // 燈未亮
    expect(r.multiball).toBe(false);
    for (let i = 0; i < 3; i++) r.handle(ev.target(i), h);
    expect(r.allLit).toBe(true);
    r.handle(ev.ramp('left'), h); // 左坡不啟動
    expect(r.multiball).toBe(false);
    const s0 = r.score;
    r.handle(ev.ramp('right'), h);
    expect(r.score - s0).toBe(sc.ramp);
    expect(r.multiball).toBe(true);
    expect(h.releases).toBe(1);
    expect(r.lights.every((l) => !l)).toBe(true);
    // 雙球中：×2、不累積燈、再走右坡不會再放球
    const s1 = r.score;
    r.handle(ev.bumper, h);
    expect(r.score - s1).toBe(sc.bumper * 2);
    for (let i = 0; i < 3; i++) r.handle(ev.target(i), h);
    expect(r.lights.every((l) => !l)).toBe(true);
    r.handle(ev.ramp('right'), h);
    expect(h.releases).toBe(1);
    expect(r.stats.multiballStarts).toBe(1);
    // 落一顆：回 ×1、不扣球輪
    h.onTable = 1;
    h.inPlay = 1;
    r.handle(ev.drain, h);
    expect(r.multiball).toBe(false);
    expect(r.ball).toBe(1);
    const s2 = r.score;
    r.handle(ev.bumper, h);
    expect(r.score - s2).toBe(sc.bumper);
    // 最後一顆落下：扣一個球輪
    h.onTable = 0;
    h.inPlay = 0;
    r.handle(ev.drain, h);
    expect(r.ball).toBe(2);
    expect(r.stats.ballsLost).toBe(1);
    expect(h.serves).toBe(1);
  });

  it('球輪結束時清掉未完成的燈', () => {
    const r = new GameRules(m1Cfg);
    const h = new FakeHost();
    r.handle(ev.target(0), h);
    r.handle(ev.target(2), h);
    expect(r.lights).toEqual([true, false, true]);
    h.onTable = 0;
    r.handle(ev.drain, h);
    expect(r.lights).toEqual([false, false, false]);
  });

  it('三球一局：第三球落下結束、顯示分數；重玩清掉狀態但保留最高分', () => {
    const r = new GameRules(m1Cfg);
    const h = new FakeHost();
    h.onTable = 0;
    r.handle(ev.ramp('left'), h);
    r.handle(ev.drain, h);
    r.handle(ev.bumper, h);
    r.handle(ev.drain, h);
    expect(r.state).toBe('playing');
    r.handle(ev.drain, h);
    expect(r.state).toBe('gameOver');
    const final = r.score;
    expect(final).toBe(sc.ramp + sc.bumper);
    expect(r.best).toBe(final);
    // 結束後的事件不計分
    r.handle(ev.bumper, h);
    expect(r.score).toBe(final);
    r.reset();
    expect(r.state).toBe('playing');
    expect(r.score).toBe(0);
    expect(r.ball).toBe(1);
    expect(r.best).toBe(final);
  });

  it('Game：結束後發射鍵無效；newGame 重新送球、保留最高分', () => {
    const game = new Game();
    track(game.sim);
    game.rules.score = 1234;
    game.rules.best = 1234;
    game.rules.state = 'gameOver';
    const launches = game.sim.counters.launches;
    for (let i = 0; i < 40; i++) game.step({ ...IDLE, launch: true });
    game.step(IDLE);
    expect(game.sim.counters.launches).toBe(launches);
    game.newGame();
    expect(game.rules.state).toBe('playing');
    expect(game.rules.score).toBe(0);
    expect(game.rules.best).toBe(1234);
    expect(game.sim.readyBall).toBeTruthy();
  });
});
