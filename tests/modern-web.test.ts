/**
 * Modern Web 重構回歸測試：
 *  - 事件歷史滿 500 筆後，Game.step() 仍正確回傳本步產生的事件（不因 ring buffer 截斷而失靈）。
 *  - PhysicsWorld.fillTouching() 與 touching() 一致且會清除舊殘留 handle。
 *  - Sfx 在無 AudioContext 環境呼叫 unlock/suspend/resume/dispose 皆安全。
 *  - tableConfig 任務 kind 皆屬於明確定義的 MissionKind。
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Game } from '../src/game/game';
import { GameRules, type RulesHost } from '../src/game/rules';
import { InputState } from '../src/input';
import { Sfx } from '../src/platform/audio';
import { LocalPrefs, type KeyValueStore } from '../src/platform/storage';
import { FixedStepper } from '../src/sim/fixedStep';
import { initRapier, PhysicsWorld } from '../src/sim/physics';
import { Simulation } from '../src/sim/simulation';
import { tableConfig, type MissionKind } from '../src/tableConfig';
import { BannerQueue } from '../src/ui/BannerQueue';

const games: Game[] = [];
const worlds: PhysicsWorld[] = [];

beforeAll(async () => {
  await initRapier();
});

afterEach(() => {
  for (const g of games.splice(0)) g.sim.phys.free();
  for (const w of worlds.splice(0)) w.free();
});

describe('Modern Web 回歸測試', () => {
  it('事件歷史達 500 筆上限後，Game.step() 仍持續回傳本步事件', () => {
    const game = new Game();
    games.push(game);
    for (let i = 0; i < 500; i++) {
      game.history.push({ type: 'bumper', ball: 1, index: 0, t: i * 0.01 });
    }
    expect(game.history).toHaveLength(500);

    game.sim.launchWithSpeed(220);
    const emitted = game.step();
    expect(game.history).toHaveLength(500);
    expect(emitted.some((e) => e.type === 'launch')).toBe(true);
  });

  it('PhysicsWorld.fillTouching() 清除舊 handle 並與 touching() 結果一致', () => {
    const phys = new PhysicsWorld(tableConfig);
    worlds.push(phys);
    const { collider } = phys.createBall(1, { x: 0, y: tableConfig.ball.radius, z: 0 });
    for (let i = 0; i < 4; i++) phys.step();

    const expected = new Set(phys.touching(collider));
    expect(expected.size).toBeGreaterThan(0);

    const actual = new Set<number>([-99999]);
    phys.fillTouching(collider, actual);
    expect(actual.has(-99999)).toBe(false);
    expect(actual).toEqual(expected);
  });

  it('Sfx 在無 AudioContext 的環境執行生命周期方法不拋錯', () => {
    const sfx = new Sfx(false);
    expect(sfx.unlock()).toBe(false);
    expect(() => {
      sfx.suspend();
      sfx.resume();
      sfx.play('bumper');
      sfx.dispose();
    }).not.toThrow();
    expect(sfx.state).toBe('none');
  });

  it('tableConfig 任務列表的 kind 皆為合法 MissionKind', () => {
    const valid = new Set<MissionKind>(['ramps', 'bumper', 'combo', 'spin', 'target', 'ramp:left', 'ramp:right', 'skill']);
    for (const m of tableConfig.rules.missions.list) {
      expect(valid.has(m.kind)).toBe(true);
    }
  });

  it('LocalPrefs 支援 volume / bloom / reducedMotion 持久化與容錯預設值', () => {
    const map = new Map<string, string>();
    const store: KeyValueStore = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
    };
    const p1 = new LocalPrefs(store);
    expect(p1.volume).toBe(1);
    expect(p1.bloom).toBeNull();
    expect(p1.reducedMotion).toBeNull();
    p1.setVolume(1.8);
    expect(p1.volume).toBe(1);
    p1.setVolume(0.45);
    p1.setBloom(false);
    p1.setReducedMotion(true);

    const p2 = new LocalPrefs(store);
    expect(p2.volume).toBe(0.45);
    expect(p2.bloom).toBe(false);
    expect(p2.reducedMotion).toBe(true);

    // 舊格式 / 毀損欄位退回安全預設值
    map.set('gravity-station.v1', JSON.stringify({ best: 100, muted: true, volume: 'bad', bloom: 123 }));
    const p3 = new LocalPrefs(store);
    expect(p3.best).toBe(100);
    expect(p3.muted).toBe(true);
    expect(p3.volume).toBe(1);
    expect(p3.bloom).toBeNull();
    expect(p3.reducedMotion).toBeNull();
  });

  it('Sfx.setVolume 會將音量限制在 0..1 區間，且立體聲 pan 在無環境下安全執行', () => {
    const sfx = new Sfx(false, 2.5);
    expect(sfx.volume).toBe(1);
    sfx.setVolume(-0.2);
    expect(sfx.volume).toBe(0);
    sfx.setVolume(0.6);
    expect(sfx.volume).toBe(0.6);
    sfx.setVolume(Number.NaN);
    expect(sfx.volume).toBe(1);
    expect(() => {
      sfx.play('ramp', 1, -0.5);
      sfx.play('launch', 0.8, 0.65);
      sfx.play('lockLit');
    }).not.toThrow();
  });

  it('InputState 在 suspended 與互動元件目標時不攔截遊戲鍵，但 Escape 仍觸發暫停', () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const input = new InputState(win, doc);
    const makeKey = (code: string, target?: EventTarget) => {
      const e = Object.assign(new Event('keydown', { cancelable: true }), {
        code,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
      });
      if (target) Object.defineProperty(e, 'target', { value: target });
      return e;
    };

    input.suspended = true;
    const spaceInPause = makeKey('Space');
    win.dispatchEvent(spaceInPause);
    expect(spaceInPause.defaultPrevented).toBe(false);
    expect(input.controls().launch).toBe(false);

    const escInPause = makeKey('Escape');
    win.dispatchEvent(escInPause);
    expect(input.consumeActions()).toEqual(['pause']);

    input.suspended = false;
    const rangeTarget = Object.assign(new EventTarget(), { tagName: 'INPUT' });
    const arrowOnInput = makeKey('ArrowLeft', rangeTarget);
    win.dispatchEvent(arrowOnInput);
    expect(arrowOnInput.defaultPrevented).toBe(false);
    expect(input.controls().left).toBe(false);

    const btnTarget = Object.assign(new EventTarget(), { tagName: 'BUTTON' });
    const spaceOnBtn = makeKey('Space', btnTarget);
    win.dispatchEvent(spaceOnBtn);
    expect(spaceOnBtn.defaultPrevented).toBe(false);
    expect(input.controls().launch).toBe(false);
  });

  it('FixedStepper.alpha 回傳 0..1 的步長內插比例', () => {
    const dt = 1 / 120;
    const stepper = new FixedStepper(dt, 8, 0.1);
    expect(stepper.alpha).toBe(0);
    const steps = stepper.advance(dt * 1.5);
    expect(steps).toBe(1);
    expect(stepper.alpha).toBeCloseTo(0.5, 6);
  });

  it('Simulation.renderPrevPos 保留物理步進前位置，且 monitorEnabled = false 可安全停用監測', () => {
    const sim = new Simulation(tableConfig);
    try {
      sim.monitorEnabled = false;
      const b = sim.placeInPlay({ x: 0, y: tableConfig.ball.radius, z: 0 }, { x: 0, y: 0, z: -120 });
      sim.step();
      const cur = b.body.translation();
      expect(cur.z).toBeLessThan(0);
      expect(b.renderPrevPos.z).toBeCloseTo(0, 5);
      expect(b.renderPrevPos.z).toBeGreaterThan(cur.z);
    } finally {
      sim.phys.free();
    }
  });

  it('GameRules.takeEvents() 正確發出規則事件並於 reset() 清空', () => {
    const rules = new GameRules(tableConfig);
    const hostState = { onTable: 1, inPlay: 1 };
    const host: RulesHost = {
      ballsOnTable: () => hostState.onTable,
      ballsInPlay: () => hostState.inPlay,
      resetTargets: () => {},
      scheduleServe: () => {},
      releaseExtraBall: () => {
        hostState.onTable++;
        hostState.inPlay++;
      },
      lockBall: () => {},
    };

    // 1. 轉輪點亮鎖球燈 → 鎖球 1/2 → 再次點亮 → 鎖滿啟動三球
    rules.handle({ type: 'spinner', ball: 1, spins: tableConfig.rules.lock.spinsToLight, dir: -1 }, host);
    rules.handle({ type: 'ramp', ball: 1, ramp: 'left' }, host);
    rules.handle({ type: 'spinner', ball: 1, spins: tableConfig.rules.lock.spinsToLight, dir: -1 }, host);
    rules.handle({ type: 'ramp', ball: 1, ramp: 'left' }, host);
    // 2. 右直坡連擊 + 雙球（先假設非多球時全亮）
    rules.multiball = false;
    rules.lights = rules.lights.map(() => true);
    rules.handle({ type: 'ramp', ball: 1, ramp: 'right' }, host);
    const ev1 = rules.takeEvents();
    expect(ev1.map((e) => e.type)).toEqual(expect.arrayContaining(['lockLit', 'lock', 'multiball', 'combo', 'mission']));
    expect(ev1.some((e) => e.type === 'multiball' && e.balls === 3)).toBe(true);
    expect(ev1.some((e) => e.type === 'multiball' && e.balls === 2)).toBe(true);

    // 3. 加球與重力風暴
    for (let i = 0; i < tableConfig.rules.missions.list.length; i++) {
      rules.missionIndex = i;
      const m = tableConfig.rules.missions.list[i];
      if (m.kind === 'ramps') {
        rules.handle({ type: 'ramp', ball: 1, ramp: 'left' }, host);
        rules.handle({ type: 'ramp', ball: 1, ramp: 'right' }, host);
      } else if (m.kind === 'combo') {
        for (let c = 0; c < m.n; c++) rules.handle({ type: 'ramp', ball: 1, ramp: 'left' }, host);
      } else if (m.kind === 'spin') {
        rules.handle({ type: 'spinner', ball: 1, spins: m.n, dir: -1 }, host);
      } else if (m.kind === 'target') {
        for (let k = 0; k < m.n; k++) rules.handle({ type: 'target', ball: 1, index: 0, impact: 80 }, host);
      } else if (m.kind === 'bumper') {
        for (let k = 0; k < m.n; k++) rules.handle({ type: 'bumper', ball: 1, index: 0 }, host);
      } else if (m.kind === 'ramp:left') {
        for (let k = 0; k < m.n; k++) rules.handle({ type: 'ramp', ball: 1, ramp: 'left' }, host);
      } else if (m.kind === 'ramp:right') {
        for (let k = 0; k < m.n; k++) rules.handle({ type: 'ramp', ball: 1, ramp: 'right' }, host);
      }
    }
    const ev2 = rules.takeEvents();
    expect(ev2.some((e) => e.type === 'extraBall')).toBe(true);
    expect(ev2.some((e) => e.type === 'wizardStart')).toBe(true);

    // 4. 球保護、傾斜警告、傾斜、落球與結束
    rules.handle({ type: 'enterPlay', ball: 1 }, host);
    hostState.onTable = 0;
    hostState.inPlay = 0;
    rules.handle({ type: 'drain', ball: 1, escaped: false }, host);
    rules.onNudge();
    rules.onNudge();
    rules.onNudge();
    rules.onNudge();
    const ev3 = rules.takeEvents();
    expect(ev3.map((e) => e.type)).toEqual(expect.arrayContaining(['ballSave', 'tiltWarn', 'tilt']));

    // 強制進最後一球落球 → gameOver
    rules.ball = rules.totalBalls;
    rules.handle({ type: 'drain', ball: 1, escaped: false }, host);
    expect(rules.takeEvents().some((e) => e.type === 'gameOver')).toBe(true);

    // reset() 應清空殘留事件
    rules.onNudge();
    rules.reset();
    expect(rules.takeEvents()).toEqual([]);
  });

  it('Simulation.violations() 在事件超過 400 筆截斷上限後仍可準確偵測違規', () => {
    const sim = new Simulation(tableConfig);
    try {
      // 產生超過 450 筆正常事件，將 events 滾動超過 400 筆上限
      for (let i = 0; i < 460; i++) {
        sim.placeInPlay({ x: 0, y: tableConfig.ball.radius, z: 0 }, { x: 0, y: 0, z: 0 });
        sim.serveBall();
      }
      const evStart = sim.totalEvents;
      expect(evStart).toBeGreaterThan(400);

      // 強制讓球心瞬間穿過實心高架製造穿牆違規
      const b = sim.placeInPlay({ x: -9, y: tableConfig.ball.radius, z: 0 }, { x: 0, y: 0, z: 0 });
      b.body.setTranslation({ x: -17, y: tableConfig.ball.radius, z: 0 }, true);
      sim.step();

      const found = sim.violations(evStart);
      expect(found.some((e) => e.type === 'tunnel')).toBe(true);
    } finally {
      sim.phys.free();
    }
  });

  it('BannerQueue 同幀多個重大事件時依序排隊顯示不覆蓋，且 clear() 正確重置', () => {
    const classes = new Set<string>(['hidden']);
    const fakeEl = {
      textContent: '',
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        contains: (c: string) => classes.has(c),
      },
    } as unknown as HTMLElement;

    const bq = new BannerQueue(fakeEl, () => true);
    bq.enqueue('任務完成');
    bq.enqueue('重力風暴！');
    expect(bq.activeText).toBe('任務完成');
    expect(bq.pendingCount).toBe(1);
    expect(classes.has('hidden')).toBe(false);

    // 排隊存在時縮短第一條時長至 1.1s，推進 1.15s 應自動切到第二條
    bq.update(1.15);
    expect(bq.activeText).toBe('重力風暴！');
    expect(bq.pendingCount).toBe(0);
    expect(fakeEl.textContent).toBe('重力風暴！');

    // 第二條跑完後自動隱藏
    bq.update(1.8);
    expect(bq.activeText).toBeNull();
    expect(classes.has('hidden')).toBe(true);

    // clear() 清空佇列
    bq.enqueue('雙球！');
    bq.enqueue('三球！');
    bq.clear();
    expect(bq.activeText).toBeNull();
    expect(bq.pendingCount).toBe(0);
    expect(classes.has('hidden')).toBe(true);
  });
});
