/**
 * 開發測試掛勾（`?dev` 或 `DEV` 模式）：公開 `window.__gs` 供無頭瀏覽器測試與高速批次執行使用。
 */
import type { Game } from '../game/game';
import type { DevAction, InputState } from '../input';
import type { Sfx } from '../platform/audio';
import type { LocalPrefs } from '../platform/storage';
import type { TouchUi } from '../platform/touch';
import type { TableRenderer } from '../render/TableRenderer';
import type { Difficulty, TableConfig, TablePreset } from '../tableConfig';

export interface DevGlobalContext {
  readonly game: Game;
  readonly input: InputState;
  readonly cfg: TableConfig;
  readonly view: TableRenderer;
  readonly sfx: Sfx;
  readonly prefs: LocalPrefs;
  readonly touch: TouchUi;
  readonly showTouchUi: () => void;
  readonly action: (a: DevAction) => void;
  readonly switchTable: (preset: TablePreset) => void;
  readonly switchDifficulty: (difficulty: Difficulty) => void;
}

export function registerDevGlobal(ctx: DevGlobalContext): void {
  Object.assign(window, {
    __gs: {
      get game() {
        return ctx.game;
      },
      get sim() {
        return ctx.game.sim;
      },
      get rules() {
        return ctx.game.rules;
      },
      input: ctx.input,
      get cfg() {
        return ctx.cfg;
      },
      get preset() {
        return ctx.cfg.preset;
      },
      get difficulty() {
        return ctx.cfg.difficulty;
      },
      get view() {
        return ctx.view;
      },
      sfx: ctx.sfx,
      prefs: ctx.prefs,
      touch: ctx.touch,
      showTouchUi: ctx.showTouchUi,
      switchTable: ctx.switchTable,
      switchDifficulty: ctx.switchDifficulty,
      runBatch: async () => {
        const { runHighSpeedBatch } = await import('../sim/highSpeedBatch');
        return runHighSpeedBatch({ cfg: ctx.cfg });
      },
      action: ctx.action,
    },
  });
}
