/**
 * 按鍵與開發測試動作派發器：統一處理玩家熱鍵（搖檯、靜音、說明、暫停、重玩）與開發測試動作。
 */
import type { Game } from '../game/game';
import type { DevAction } from '../input';
import type { TableRenderer } from '../render/TableRenderer';
import type { TableConfig } from '../tableConfig';

const PLAYER_ACTIONS = new Set<DevAction>(['replay', 'nudgeUp', 'nudgeLeft', 'nudgeRight', 'mute', 'help', 'pause']);
const PAUSED_ALLOWED_ACTIONS = new Set<DevAction>(['pause', 'mute', 'help', 'devPanel']);

export interface ActionContext {
  game: Game;
  cfg: TableConfig;
  view: TableRenderer;
  isPaused: () => boolean;
  setPaused: (next: boolean) => void;
  isDevAllowed: () => boolean;
  isDevPanel: () => boolean;
  toggleDevPanel: () => void;
  toggleMute: () => void;
  toggleHelp: () => void;
  isHelpOpen: () => boolean;
  setHelpOpen: (open: boolean) => void;
  startGame: () => void;
  replay: () => void;
  nudge: (dir: 'up' | 'left' | 'right') => void;
  runBatch: () => void;
}

export function createActionHandler(ctx: ActionContext): (a: DevAction) => void {
  return (a: DevAction) => {
    if (ctx.isPaused() && !PAUSED_ALLOWED_ACTIONS.has(a)) return;
    if (a === 'devPanel') {
      if (ctx.isDevAllowed()) ctx.toggleDevPanel();
      return;
    }
    if (!PLAYER_ACTIONS.has(a) && !ctx.isDevAllowed() && !ctx.isDevPanel()) return;

    const { game, cfg, view } = ctx;
    const sim = game.sim;
    switch (a) {
      case 'reset':
        game.devResetBall();
        break;
      case 'highSpeed':
        sim.launchWithSpeed(cfg.dev.highSpeedLaunch);
        break;
      case 'charge1':
      case 'charge2':
      case 'charge3': {
        const idx = Number(a.slice(-1)) - 1;
        sim.launchWithSpeed(sim.speedForCharge(cfg.dev.fixedCharges[idx]));
        break;
      }
      case 'rampLeft':
      case 'rampRight': {
        const sh = cfg.dev.rampShots[a === 'rampLeft' ? 'left' : 'right'];
        game.devPlace(sh.pos, sh.vel);
        break;
      }
      case 'feedLeft':
      case 'feedRight':
        game.devPlace(cfg.dev.feed[a === 'feedLeft' ? 'left' : 'right'], [0, 0]);
        break;
      case 'lightLock':
        game.devLightLock();
        break;
      case 'wizard':
        game.devWizard();
        break;
      case 'lightAll':
        game.devLightAll();
        break;
      case 'newGame':
        ctx.setPaused(false);
        ctx.startGame();
        break;
      case 'replay':
        ctx.replay();
        break;
      case 'nudgeUp':
        ctx.nudge('up');
        break;
      case 'nudgeLeft':
        ctx.nudge('left');
        break;
      case 'nudgeRight':
        ctx.nudge('right');
        break;
      case 'mute':
        ctx.toggleMute();
        break;
      case 'batch':
        ctx.runBatch();
        break;
      case 'colliders':
        view.showColliders = !view.showColliders;
        break;
      case 'help':
        ctx.toggleHelp();
        break;
      case 'pause':
        if (ctx.isHelpOpen()) ctx.setHelpOpen(false);
        else if (game.rules.state !== 'gameOver' || ctx.isPaused()) ctx.setPaused(!ctx.isPaused());
        break;
    }
  };
}
