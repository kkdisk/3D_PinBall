/**
 * 鍵盤輸入狀態。← / → 擋板，空白鍵蓄力發射；遊戲按鍵不捲動頁面；
 * 視窗失焦或分頁隱藏時清空所有按鍵（避免黏鍵）。
 * 開發鍵為「按一下觸發一次」的動作，透過 consumeActions() 取出。
 */
import type { Controls } from './sim/simulation';

export type DevAction =
  | 'reset'
  | 'highSpeed'
  | 'charge1'
  | 'charge2'
  | 'charge3'
  | 'rampLeft'
  | 'rampRight'
  | 'feedLeft'
  | 'feedRight'
  | 'lightAll'
  | 'lightLock'
  | 'wizard'
  | 'mute'
  | 'devPanel'
  | 'newGame'
  | 'replay'
  | 'nudgeUp'
  | 'nudgeLeft'
  | 'nudgeRight'
  | 'batch'
  | 'colliders'
  | 'help'
  | 'pause';

const GAME_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Space', 'ArrowUp', 'ArrowDown']);
const LEFT_KEYS = new Set(['ArrowLeft', 'ShiftLeft', 'KeyZ']);
const RIGHT_KEYS = new Set(['ArrowRight', 'ShiftRight', 'Slash']);

const ACTION_KEYS: Record<string, DevAction> = {
  KeyR: 'reset',
  KeyT: 'highSpeed',
  Digit1: 'charge1',
  Digit2: 'charge2',
  Digit3: 'charge3',
  Digit4: 'rampLeft',
  Digit5: 'rampRight',
  Digit6: 'feedLeft',
  Digit7: 'feedRight',
  KeyL: 'lightAll',
  KeyK: 'lightLock',
  KeyG: 'wizard',
  KeyM: 'mute',
  Backquote: 'devPanel',
  KeyN: 'newGame',
  Enter: 'replay',
  ArrowUp: 'nudgeUp',
  KeyX: 'nudgeUp',
  KeyA: 'nudgeLeft',
  KeyD: 'nudgeRight',
  NumpadEnter: 'replay',
  KeyB: 'batch',
  KeyC: 'colliders',
  KeyH: 'help',
  KeyP: 'pause',
  Escape: 'pause',
};

/** 最小事件介面：瀏覽器的 window，或測試裡的 EventTarget */
export interface InputTarget {
  addEventListener(type: string, fn: (e: Event) => void): void;
  removeEventListener(type: string, fn: (e: Event) => void): void;
}

/** 觸控區（M2）：左半邊、右半邊、發球鍵 */
export type TouchZone = 'left' | 'right' | 'launch';

const INTERACTIVE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']);

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  return typeof el.tagName === 'string' && INTERACTIVE_TAGS.has(el.tagName.toUpperCase());
}

export class InputState {
  private readonly down = new Set<string>();
  /** 觸控：pointerId → 按住的區域；每根手指各自記錄，可同時按 */
  private readonly pointers = new Map<number, TouchZone>();
  private actions: DevAction[] = [];
  /** 失焦清除次數（HUD 顯示，方便驗證） */
  clears = 0;
  /** 暫停或彈窗開啟時暫停攔截遊戲鍵，保留表單與 UI 操作 */
  suspended = false;
  private readonly detachFns: (() => void)[] = [];

  constructor(target: InputTarget, docTarget?: InputTarget & { visibilityState?: string }) {
    const on = (t: InputTarget, type: string, fn: (e: Event) => void) => {
      t.addEventListener(type, fn);
      this.detachFns.push(() => t.removeEventListener(type, fn));
    };
    on(target, 'keydown', (e) => this.onKeyDown(e as KeyboardEvent));
    on(target, 'keyup', (e) => this.onKeyUp(e as KeyboardEvent));
    on(target, 'blur', () => this.clear());
    if (docTarget) {
      on(docTarget, 'visibilitychange', () => {
        if (docTarget.visibilityState !== 'visible') this.clear();
      });
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    const interactive = isInteractiveTarget(e.target);
    const blocked = this.suspended || interactive;
    if (blocked) {
      if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.code === 'Escape') {
          this.actions.push('pause');
        } else if (this.suspended && !interactive && (e.code === 'KeyP' || e.code === 'KeyM')) {
          this.actions.push(ACTION_KEYS[e.code]);
        }
      }
      return;
    }
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.down.add(e.code);
    const act = ACTION_KEYS[e.code];
    if (act && !e.ctrlKey && !e.metaKey && !e.altKey) this.actions.push(act);
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (!this.suspended && !isInteractiveTarget(e.target) && GAME_KEYS.has(e.code)) e.preventDefault();
    this.down.delete(e.code);
  }

  clear(): void {
    this.down.clear();
    this.pointers.clear();
    this.clears++;
  }

  /** 手指按下某區（同一根手指只記第一個區域，滑出去也不換） */
  pointerDown(id: number, zone: TouchZone): void {
    if (!this.pointers.has(id)) this.pointers.set(id, zone);
  }

  /** 手指放開／取消 */
  pointerUp(id: number): void {
    this.pointers.delete(id);
  }

  get pointerCount(): number {
    return this.pointers.size;
  }

  isDown(code: string): boolean {
    return this.down.has(code);
  }

  get pressedCount(): number {
    return this.down.size + this.pointers.size;
  }

  controls(): Controls {
    let left = false;
    let right = false;
    for (const k of this.down) {
      if (LEFT_KEYS.has(k)) left = true;
      if (RIGHT_KEYS.has(k)) right = true;
    }
    let launch = this.down.has('Space');
    for (const z of this.pointers.values()) {
      if (z === 'left') left = true;
      else if (z === 'right') right = true;
      else launch = true;
    }
    return { left, right, launch };
  }

  consumeActions(): DevAction[] {
    const a = this.actions;
    this.actions = [];
    return a;
  }

  dispose(): void {
    for (const f of this.detachFns) f();
    this.detachFns.length = 0;
  }
}
