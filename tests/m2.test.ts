/**
 * M2 單元測試：本機最高分／靜音保存、觸控多指輸入、音效靜音與無 AudioContext 環境。
 */
import { describe, expect, it } from 'vitest';
import { InputState } from '../src/input';
import { Sfx } from '../src/platform/audio';
import { LocalPrefs, type KeyValueStore } from '../src/platform/storage';

class MemStore implements KeyValueStore {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe('本機最高分與靜音設定', () => {
  it('只在較高時寫入；新的實例（重新整理）讀得回來', () => {
    const store = new MemStore();
    const a = new LocalPrefs(store);
    expect(a.best).toBe(0);
    expect(a.offerBest(1500)).toBe(true);
    expect(a.offerBest(900)).toBe(false);
    a.setMuted(true);
    const b = new LocalPrefs(store);
    expect(b.best).toBe(1500);
    expect(b.muted).toBe(true);
  });

  it('壞掉的資料、負數、讀寫丟例外：不當掉，退回 0／未靜音', () => {
    const bad = new MemStore();
    bad.setItem('gravity-station.v1', '{not json');
    expect(new LocalPrefs(bad).best).toBe(0);
    const neg = new MemStore();
    neg.setItem('gravity-station.v1', JSON.stringify({ best: -5, muted: 'yes' }));
    const n = new LocalPrefs(neg);
    expect(n.best).toBe(0);
    expect(n.muted).toBe(false);
    const throwing: KeyValueStore = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('quota');
      },
    };
    const t = new LocalPrefs(throwing);
    expect(t.best).toBe(0);
    expect(t.offerBest(10)).toBe(true); // 記憶體內仍更新
    expect(t.best).toBe(10);
    expect(t.persisted).toBe(false);
    const none = new LocalPrefs(null);
    none.offerBest(5);
    expect(none.best).toBe(5);
  });
});

describe('觸控：每根手指各自控制', () => {
  const make = () => new InputState(new EventTarget());

  it('兩指同時按左右；放開一指另一邊仍按著；同一指不換區', () => {
    const inp = make();
    inp.pointerDown(1, 'left');
    inp.pointerDown(2, 'right');
    expect(inp.controls()).toEqual({ left: true, right: true, launch: false });
    inp.pointerUp(1);
    expect(inp.controls()).toEqual({ left: false, right: true, launch: false });
    inp.pointerDown(2, 'left'); // 同一指重複 down（不應換邊）
    expect(inp.controls().left).toBe(false);
    inp.pointerUp(2);
    expect(inp.controls()).toEqual({ left: false, right: false, launch: false });
  });

  it('一指擋板＋一指發球鍵；鍵盤與觸控可以同時用', () => {
    const t = new EventTarget();
    const inp = new InputState(t);
    inp.pointerDown(7, 'launch');
    inp.pointerDown(8, 'left');
    t.dispatchEvent(Object.assign(new Event('keydown'), { code: 'ArrowRight' }));
    expect(inp.controls()).toEqual({ left: true, right: true, launch: true });
    expect(inp.pointerCount).toBe(2);
  });

  it('失焦／分頁隱藏時連觸控一起清掉（不黏手指）', () => {
    const t = new EventTarget();
    const inp = new InputState(t);
    inp.pointerDown(1, 'left');
    inp.pointerDown(2, 'launch');
    t.dispatchEvent(new Event('blur'));
    expect(inp.controls()).toEqual({ left: false, right: false, launch: false });
    expect(inp.pointerCount).toBe(0);
  });
});

describe('音效', () => {
  it('沒有 AudioContext（Node）或靜音時 play 安全地不做事', () => {
    const s = new Sfx(false);
    s.unlock();
    s.play('bumper');
    expect(s.state).toBe('none');
    expect(s.played).toEqual({});
    const m = new Sfx(true);
    m.play('ramp');
    expect(m.played).toEqual({});
  });
});
