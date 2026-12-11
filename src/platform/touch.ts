/**
 * 觸控（手機）：整個畫面左半邊＝左擋板、右半邊＝右擋板，右下角獨立的發球鍵。
 * 每根手指（pointerId）各自記錄，可同時按兩邊；手指滑出原區域不換邊，放開或被取消才放開。
 * 也接受滑鼠（桌機上用滑鼠點也能測），但只有觸控時才把觸控介面顯示出來。
 */
import type { InputState, TouchZone } from '../input';

export interface TouchUi {
  /** 是否偵測到觸控裝置（或曾經有觸控） */
  readonly active: boolean;
  dispose(): void;
}

export function attachTouch(
  input: InputState,
  els: { surface: HTMLElement; launch: HTMLElement; nudge?: HTMLElement | null },
  hooks: { onGesture?: () => void; onNudge?: () => void; onActivate?: () => void } = {},
): TouchUi {
  const detach: (() => void)[] = [];
  const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
    el.addEventListener(type, fn as EventListener, { passive: false });
    detach.push(() => el.removeEventListener(type, fn as EventListener));
  };
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  const ui = { active: coarse };
  const activate = () => {
    if (!ui.active) {
      ui.active = true;
      hooks.onActivate?.();
    }
  };
  if (coarse) hooks.onActivate?.();

  const down =
    (zoneOf: (e: PointerEvent) => TouchZone, isControl = false) =>
    (e: PointerEvent) => {
      // 畫面上其他互動元素（結束卡片、靜音鈕等）不吃；發球鍵本身例外
      if (!isControl && (e.target as HTMLElement).closest('button, a, .card')) return;
      e.preventDefault();
      if (e.pointerType === 'touch') activate();
      hooks.onGesture?.();
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // 合成事件沒有真的指標時會丟例外，忽略
      }
      input.pointerDown(e.pointerId, zoneOf(e));
    };
  const up = (e: PointerEvent) => input.pointerUp(e.pointerId);

  on(
    els.surface,
    'pointerdown',
    down((e) => {
      const rect = els.surface.getBoundingClientRect();
      const width = rect.width || window.innerWidth;
      return e.clientX - rect.left < width / 2 ? 'left' : 'right';
    }),
  );
  on(els.launch, 'pointerdown', (e) => {
    e.stopPropagation();
    down(() => 'launch', true)(e);
  });
  for (const el of [els.surface, els.launch]) {
    on(el, 'pointerup', up);
    on(el, 'pointercancel', up);
    on(el, 'lostpointercapture', up);
    on(el, 'contextmenu', (e) => e.preventDefault());
  }
  if (els.nudge) {
    on(els.nudge, 'pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hooks.onGesture?.();
      hooks.onNudge?.();
    });
  }
  return {
    get active() {
      return ui.active;
    },
    dispose() {
      for (const f of detach) f();
    },
  };
}
