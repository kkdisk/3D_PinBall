/**
 * 開發測試掛勾（`?dev` 或 `DEV` 模式）：公開 `window.__gs` 供無頭瀏覽器測試與高速批次執行使用。
 */
import type { Game } from '../game/game';
import type { DevAction, InputState } from '../input';
import type { Sfx } from '../platform/audio';
import type { LocalPrefs } from '../platform/storage';
import type { TouchUi } from '../platform/touch';
import type { TableRenderer } from '../render/TableRenderer';
import type { TableConfig } from '../tableConfig';

export interface DevGlobalContext {
  game: Game;
  input: InputState;
  cfg: TableConfig;
  view: TableRenderer;
  sfx: Sfx;
  prefs: LocalPrefs;
  touch: TouchUi;
  showTouchUi: () => void;
  action: (a: DevAction) => void;
}

export function registerDevGlobal(ctx: DevGlobalContext): void {
  Object.assign(window, {
    __gs: {
      game: ctx.game,
      get sim() {
        return ctx.game.sim;
      },
      rules: ctx.game.rules,
      input: ctx.input,
      cfg: ctx.cfg,
      view: ctx.view,
      sfx: ctx.sfx,
      prefs: ctx.prefs,
      touch: ctx.touch,
      showTouchUi: ctx.showTouchUi,
      runBatch: async () => {
        const { runHighSpeedBatch } = await import('../sim/highSpeedBatch');
        return runHighSpeedBatch();
      },
      action: ctx.action,
    },
  });
}
