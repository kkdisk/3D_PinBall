/**
 * Modern Web 重構回歸測試：
 *  - 事件歷史滿 500 筆後，Game.step() 仍正確回傳本步產生的事件（不因 ring buffer 截斷而失靈）。
 *  - PhysicsWorld.fillTouching() 與 touching() 一致且會清除舊殘留 handle。
 *  - Sfx 在無 AudioContext 環境呼叫 unlock/suspend/resume/dispose 皆安全。
 *  - tableConfig 任務 kind 皆屬於明確定義的 MissionKind。
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Game } from '../src/game/game';
import { Sfx } from '../src/platform/audio';
import { initRapier, PhysicsWorld } from '../src/sim/physics';
import { tableConfig, type MissionKind } from '../src/tableConfig';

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
    const valid = new Set<MissionKind>([
      'ramps',
      'bumper',
      'combo',
      'spin',
      'target',
      'ramp:left',
      'ramp:right',
      'skill',
    ]);
    for (const m of tableConfig.rules.missions.list) {
      expect(valid.has(m.kind)).toBe(true);
    }
  });
});
