/**
 * M0 驗收自動化（無頭，Node + Rapier WASM）。對應規劃書 §5 M0「怎樣算完成」。
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runHighSpeedBatch } from '../src/sim/highSpeedBatch';
import { initRapier } from '../src/sim/physics';
import { Simulation } from '../src/sim/simulation';
import { tableConfig } from '../src/tableConfig';
import { Game } from '../src/game/game';
import { abovePoint, IDLE, phaseOf, stepFor, violations } from './helpers';

let sims: Simulation[] = [];
const newSim = () => {
  const s = new Simulation();
  s.serveBall();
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

describe('發射：弱／中／滿蓄力出球強弱有差', () => {
  /** 用真正的蓄力流程（按住空白鍵 holdSeconds 再放開） */
  function launchByHolding(holdSeconds: number) {
    const sim = newSim();
    stepFor(sim, 0.2);
    expect(phaseOf(sim)).toBe('ready');
    stepFor(sim, holdSeconds, { ...IDLE, launch: true });
    sim.step(IDLE); // 放開
    const speed = sim.lastLaunchSpeed;
    let minZ = Infinity;
    let exitAt = -1;
    const t0 = sim.time;
    stepFor(sim, 4, IDLE, () => {
      minZ = Math.min(minZ, sim.ballPos().z);
      if (exitAt < 0 && phaseOf(sim) === 'play') exitAt = sim.time - t0;
    });
    return { sim, speed, minZ, exitAt };
  }

  it('蓄力時間越長出球越快；弱球滾回待發，中、滿進場且滿蓄力更快到頂', () => {
    const weak = launchByHolding(0.05);
    const mid = launchByHolding(0.5);
    const full = launchByHolding(1.2);
    console.log(
      `weak ${weak.speed.toFixed(0)} cm/s minZ ${weak.minZ.toFixed(1)} | mid ${mid.speed.toFixed(0)} exit ${mid.exitAt.toFixed(2)}s | full ${full.speed.toFixed(0)} exit ${full.exitAt.toFixed(2)}s`,
    );
    expect(weak.speed).toBeLessThan(mid.speed);
    expect(mid.speed).toBeLessThan(full.speed);
    expect(full.speed).toBeCloseTo(tableConfig.plunger.maxSpeed, 0);
    // 弱：沒出發射道，回到待發，可再發
    expect(weak.exitAt).toBe(-1);
    expect(phaseOf(weak.sim)).toBe('ready');
    // 中、滿：都進場，滿蓄力較早離開發射道
    expect(mid.exitAt).toBeGreaterThan(0);
    expect(full.exitAt).toBeGreaterThan(0);
    expect(full.exitAt).toBeLessThan(mid.exitAt);
    for (const r of [weak, mid, full]) expect(violations(r.sim)).toBe(0);
  });

  it('球不在待發時，空白鍵不蓄力也不發球', () => {
    const sim = newSim();
    sim.launchWithSpeed(sim.speedForCharge(1));
    stepFor(sim, 0.3, { ...IDLE, launch: true });
    expect(sim.charge).toBe(0);
    sim.step(IDLE);
    expect(sim.counters.launches).toBe(1);
  });

  it('失焦取消蓄力：清鍵不等於放開，不會發球', () => {
    const sim = newSim();
    stepFor(sim, 0.1);
    stepFor(sim, 0.4, { ...IDLE, launch: true });
    expect(sim.charge).toBeGreaterThan(0.3);
    sim.cancelCharge();
    stepFor(sim, 0.2, IDLE);
    expect(sim.counters.launches).toBe(0);
    expect(phaseOf(sim)).toBe('ready');
  });
});

describe('擋板：各自獨立回擊、同按也有效', () => {
  /** 把球放在指定擋板上方，靜置後按鍵，量測球往上（-Z）的速度 */
  function hitFrom(side: 0 | 1, press: { left: boolean; right: boolean }) {
    const sim = newSim();
    const spec = sim.geom.flippers[side];
    const p = abovePoint(spec, spec.restAngle, spec.length * 0.55, spec.pivotRadius + tableConfig.ball.radius + 0.3);
    sim.placeInPlay({ x: p.x, y: tableConfig.ball.radius, z: p.z }, { x: 0, y: 0, z: 0 });
    stepFor(sim, 0.08);
    let minVz = Infinity;
    stepFor(sim, 0.25, { ...press, launch: false }, () => {
      minVz = Math.min(minVz, sim.ballVel().z);
    });
    return { sim, minVz, angles: [...sim.flipperAngles] };
  }

  for (const [side, name] of [
    [0, '左'],
    [1, '右'],
  ] as const) {
    it(`只按${name}擋板：${name}側球被擊回上方，另一支擋板不動`, () => {
      const press = { left: side === 0, right: side === 1 };
      const r = hitFrom(side, press);
      const g = r.sim.geom.flippers;
      console.log(`${name}擋板單按 回擊 vz=${r.minVz.toFixed(0)} cm/s`);
      expect(r.minVz).toBeLessThan(-150); // 明顯往上打
      expect(r.angles[side]).toBeCloseTo(g[side].activeAngle, 5);
      expect(r.angles[1 - side]).toBeCloseTo(g[1 - side].restAngle, 5);
      expect(violations(r.sim)).toBe(0);
    });

    it(`同按左右：${name}側球仍被擊回，兩支都舉起`, () => {
      const r = hitFrom(side, { left: true, right: true });
      const g = r.sim.geom.flippers;
      console.log(`同按 ${name}側回擊 vz=${r.minVz.toFixed(0)} cm/s`);
      expect(r.minVz).toBeLessThan(-150);
      expect(r.angles[0]).toBeCloseTo(g[0].activeAngle, 5);
      expect(r.angles[1]).toBeCloseTo(g[1].activeAngle, 5);
      expect(violations(r.sim)).toBe(0);
    });
  }

  it('擋板轉速有上限：舉起需要多步，不是瞬移', () => {
    const sim = newSim();
    const g = sim.geom.flippers[0];
    sim.step({ ...IDLE, left: true });
    const moved = Math.abs(sim.flipperAngles[0] - g.restAngle);
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(Math.abs(g.activeAngle - g.restAngle));
  });
});

describe('落球重設只觸發一次', () => {
  it('球落入中央落球口 → 計一次落球、延遲後只送一顆新球回待發', () => {
    const game = new Game();
    sims.push(game.sim);
    const sim = game.sim;
    const cx = sim.geom.centerX;
    game.devPlace([cx, 38], [0, 60]);
    const serves0 = sim.counters.serves;
    let servedWhileDrained = 0;
    let sawEmpty = false;
    const n = Math.round(4 / sim.dt);
    for (let i = 0; i < n; i++) {
      game.step();
      if (sim.balls.length === 0) {
        sawEmpty = true;
        servedWhileDrained = sim.counters.serves - serves0;
      }
    }
    expect(sawEmpty).toBe(true);
    expect(sim.counters.drains).toBe(1);
    expect(sim.counters.serves - serves0).toBe(1);
    expect(servedWhileDrained).toBe(0);
    expect(phaseOf(sim)).toBe('ready');
    expect(game.rules.ball).toBe(2);
    const p = sim.ballPos();
    expect(p.x).toBeCloseTo(sim.geom.ballRest.x, 1);
    expect(p.z).toBeCloseTo(sim.geom.ballRest.z, 0);
    // 之後靜置很久也不會再觸發
    for (let i = 0; i < n; i++) game.step();
    expect(sim.counters.drains).toBe(1);
    expect(sim.counters.serves - serves0).toBe(1);
    expect(sim.balls).toHaveLength(1);
  });
});

describe('高速球：不穿牆、不穿擋板、不卡死', () => {
  it(`固定高速發球連續 ${tableConfig.dev.batchRuns} 次全部通過`, () => {
    const b = runHighSpeedBatch();
    for (const r of b.runs) {
      const v = r.violations.map((e) => `${e.type} ${e.detail ?? ''}`).join('; ');
      console.log(
        `run ${String(r.run).padStart(2)} ${r.passed ? 'ok ' : 'NG '} drained=${r.drained} t=${r.seconds.toFixed(2)}s max=${r.maxSpeed.toFixed(0)} flipper=${r.flipperHits} bumper=${r.bumperHits} ramp=${r.rampCompletions} ${v}`,
      );
    }
    console.log(`batch totals ${JSON.stringify(b.totals)} in ${b.ms.toFixed(0)} ms`);
    expect(b.runs).toHaveLength(tableConfig.dev.batchRuns);
    expect(b.passed).toBe(true);
    expect(b.totals.tunnels + b.totals.penetrations + b.totals.escapes + b.totals.stucks + b.totals.layerHits).toBe(0);
    // 每一輪都要真的落球（批次內 bot 7 秒後放手）
    expect(b.runs.every((r) => r.drained)).toBe(true);
    // 確實有用擋板打到高速球
    expect(b.totals.flipperHits).toBeGreaterThan(20);
  });

  it('同一組參數重跑結果完全一致（可重現）', () => {
    const a = runHighSpeedBatch({ runs: 5 });
    const b = runHighSpeedBatch({ runs: 5 });
    const sig = (x: typeof a) => x.runs.map((r) => `${r.drained}|${r.seconds.toFixed(4)}|${r.maxSpeed.toFixed(3)}|${r.flipperHits}`);
    expect(sig(a)).toEqual(sig(b));
  });

  it('反向對照：監測器確實抓得到穿牆與嵌入（強制把球瞬移過實心高架、塞進彈跳柱）', () => {
    // 註：Rapier 會依速度放寬接觸搜尋，關掉 CCD 也很難自然打穿，所以直接造出違規狀態驗證監測器
    const sim = newSim();
    const b = sim.placeInPlay({ x: -9, y: tableConfig.ball.radius, z: 0 }, { x: 0, y: 0, z: 0 });
    sim.step();
    b.body.setTranslation({ x: -17, y: tableConfig.ball.radius, z: 0 }, true); // 越過左高架實心上坡段
    sim.step();
    expect(sim.counters.tunnels).toBeGreaterThan(0);
    const sim2 = newSim();
    const bp = sim2.geom.bumpers[0];
    sim2.placeInPlay({ x: bp.x + 0.3, y: tableConfig.ball.radius, z: bp.z }, { x: 0, y: 0, z: 0 });
    sim2.step();
    expect(sim2.counters.tunnels + sim2.counters.penetrations).toBeGreaterThan(0);
    console.log('monitor control:', JSON.stringify([...sim.violations(), ...sim2.violations()].slice(0, 3)));
  });

  /** 直接對各種障礙物射 800 cm/s 的球（約為滿蓄力 2.3 倍） */
  const V = 800;
  const shots: { name: string; pos: [number, number]; dir: [number, number]; flip?: 'hold' | 'swing' }[] = [
    { name: '左牆（從左高架回落段下方穿過）', pos: [-18, -10], dir: [-1, 0.1] },
    { name: '右側分隔牆（主場側）', pos: [5, 10], dir: [1, -0.05] },
    { name: '上牆（穿過技巧球道）', pos: [7.5, -36], dir: [0.02, -1] },
    { name: '右上圓角', pos: [5, -30], dir: [0.7, -0.7] },
    { name: '左上圓角', pos: [-10, -30], dir: [-0.7, -0.7] },
    { name: '左上圓角（沿左高架回落段下方）', pos: [-23, -10], dir: [0, -1] },
    { name: '單向閘（由上方往下，球已出發射道）', pos: [21, -46], dir: [0.15, 1] },
    { name: '單向閘（斜向）', pos: [18, -44], dir: [0.4, 1] },
    { name: '中央目標正面', pos: [-2.6, 10], dir: [0, -1] },
    { name: '彈跳柱（穿過目標間的縫）', pos: [-5.6, -22], dir: [-0.02, -1] },
    { name: '左高架上坡段外側', pos: [-5, -8], dir: [-1, 0] },
    { name: '右高架上坡段外側', pos: [0, -8], dir: [1, 0] },
    { name: '左高架入口（順著入口方向）', pos: [-7.6, 17], dir: [-0.374, -0.927] },
    { name: '右高架入口（順著入口方向）', pos: [2.4, 17], dir: [0.374, -0.927] },
    { name: '左高架迴轉段下方（下層球）', pos: [-18, -14], dir: [0, -1] },
    { name: '右高架迴轉段下方（下層球）', pos: [13, -14], dir: [0, -1] },
    { name: '技巧球道柱', pos: [5, -30], dir: [0.1, -1] },
    { name: '左導向護欄', pos: [-15, 20], dir: [-0.5, 1] },
    { name: '右導向護欄', pos: [10, 20], dir: [0.5, 1] },
    { name: '靜止的左擋板', pos: [-8, 25], dir: [0, 1] },
    { name: '靜止的右擋板', pos: [3, 25], dir: [0, 1] },
    { name: '舉起的左擋板', pos: [-8, 25], dir: [0, 1], flip: 'hold' },
    { name: '舉起的右擋板', pos: [3, 25], dir: [0, 1], flip: 'hold' },
    { name: '揮動中的左擋板', pos: [-8, 25], dir: [0.05, 1], flip: 'swing' },
    { name: '揮動中的右擋板', pos: [3, 25], dir: [-0.05, 1], flip: 'swing' },
    { name: '左擋板樞軸', pos: [-11.6, 25], dir: [0, 1] },
    { name: '兩擋板之間（應落球）', pos: [-2.6, 25], dir: [0, 1] },
  ];

  for (const s of shots) {
    it(`${V} cm/s 射向${s.name}`, () => {
      const sim = newSim();
      const len = Math.hypot(...s.dir);
      // hold：先舉起並在前 0.6 秒按住；swing：球接近擋板區才按下（擊球瞬間擋板正在轉）
      if (s.flip === 'hold') stepFor(sim, 0.1, { left: true, right: true, launch: false });
      sim.placeInPlay(
        { x: s.pos[0], y: tableConfig.ball.radius, z: s.pos[1] },
        { x: (s.dir[0] / len) * V, y: 0, z: (s.dir[1] / len) * V },
      );
      let maxSpeed = 0;
      const n = Math.round(3 / sim.dt);
      for (let i = 0; i < n; i++) {
        const t = i * sim.dt;
        const press = s.flip === 'hold' ? t < 0.6 : s.flip === 'swing' ? sim.ballPos().z > 34 && t < 0.4 : false;
        sim.step({ left: press, right: press, launch: false });
        maxSpeed = Math.max(maxSpeed, sim.ballSpeed());
      }
      expect(maxSpeed).toBeGreaterThan(V * 0.8); // 確實以高速撞上（滾動摩擦會先吃掉一點）
      const v = sim.events.filter((e) => ['tunnel', 'penetration', 'escape', 'stuck', 'layer'].includes(e.type));
      expect(v, JSON.stringify(v)).toHaveLength(0);
    });
  }
});
