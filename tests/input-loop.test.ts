/** 輸入（黏鍵、捲動）與固定步長迴圈（不追補長間隔）的單元測試，不需瀏覽器 */
import { describe, expect, it } from 'vitest';
import { InputState } from '../src/input';
import { FixedStepper } from '../src/sim/fixedStep';
import { tableConfig } from '../src/tableConfig';

function key(type: 'keydown' | 'keyup', code: string, repeat = false): Event {
  return Object.assign(new Event(type, { cancelable: true }), { code, repeat, ctrlKey: false, metaKey: false, altKey: false });
}

function setup() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const input = new InputState(win, doc);
  return { win, doc, input };
}

describe('InputState', () => {
  it('← / → 各自獨立，可同時按', () => {
    const { win, input } = setup();
    win.dispatchEvent(key('keydown', 'ArrowLeft'));
    expect(input.controls()).toEqual({ left: true, right: false, launch: false });
    win.dispatchEvent(key('keydown', 'ArrowRight'));
    expect(input.controls()).toEqual({ left: true, right: true, launch: false });
    win.dispatchEvent(key('keyup', 'ArrowLeft'));
    expect(input.controls()).toEqual({ left: false, right: true, launch: false });
  });

  it('方向鍵與空白鍵 preventDefault（不捲動頁面）', () => {
    const { win } = setup();
    for (const code of ['ArrowLeft', 'ArrowRight', 'Space', 'ArrowUp', 'ArrowDown']) {
      const e = key('keydown', code);
      win.dispatchEvent(e);
      expect(e.defaultPrevented, code).toBe(true);
    }
    const other = key('keydown', 'KeyR');
    win.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });

  it('視窗 blur → 所有按鍵清除（不黏鍵）', () => {
    const { win, input } = setup();
    win.dispatchEvent(key('keydown', 'ArrowLeft'));
    win.dispatchEvent(key('keydown', 'Space'));
    win.dispatchEvent(new Event('blur'));
    expect(input.controls()).toEqual({ left: false, right: false, launch: false });
    expect(input.pressedCount).toBe(0);
    expect(input.clears).toBe(1);
  });

  it('分頁隱藏 visibilitychange → 清除；回到可見不清除', () => {
    const { win, doc, input } = setup();
    win.dispatchEvent(key('keydown', 'ArrowRight'));
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(input.controls().right).toBe(false);
    doc.visibilityState = 'visible';
    win.dispatchEvent(key('keydown', 'ArrowRight'));
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(input.controls().right).toBe(true);
  });

  it('開發鍵每按一次只觸發一次，自動重複不觸發', () => {
    const { win, input } = setup();
    win.dispatchEvent(key('keydown', 'KeyR'));
    win.dispatchEvent(key('keydown', 'KeyR', true));
    win.dispatchEvent(key('keydown', 'KeyR', true));
    expect(input.consumeActions()).toEqual(['reset']);
    expect(input.consumeActions()).toEqual([]);
  });
});

describe('FixedStepper', () => {
  const { fixedDt, maxSubSteps, maxFrameDelta } = tableConfig.physics;

  it('60 fps 每幀跑 2 個 1/120 步，長期不漂移', () => {
    const s = new FixedStepper(fixedDt, maxSubSteps, maxFrameDelta);
    let total = 0;
    for (let i = 0; i < 600; i++) total += s.advance(1 / 60);
    expect(total).toBe(1200);
    expect(s.dropped).toBe(0);
  });

  it('分頁切回（間隔 5 秒）不追補長間隔', () => {
    const s = new FixedStepper(fixedDt, maxSubSteps, maxFrameDelta);
    const n = s.advance(5);
    expect(n).toBeLessThanOrEqual(1);
    expect(s.dropped).toBeGreaterThan(4.9);
  });

  it('慢幀時每幀補步不超過上限', () => {
    const s = new FixedStepper(fixedDt, maxSubSteps, maxFrameDelta);
    expect(s.advance(maxFrameDelta * 0.99)).toBeLessThanOrEqual(maxSubSteps);
  });
});
