/**
 * 音效橋接層：將模擬事件（含空間 X 軸立體聲定位）與強型別規則事件轉為音效與橫幅觸發。
 */
import type { RuleEvent } from '../game/rules';
import type { Sfx } from '../platform/audio';
import type { Haptics } from '../platform/haptics';
import type { GameEvent, Simulation } from '../sim/simulation';
import type { TableConfig } from '../tableConfig';

export class AudioBridge {
  private readonly prevPressed: [boolean, boolean] = [false, false];

  constructor(
    private readonly sfx: Sfx,
    private cfg: TableConfig,
    private readonly haptics?: Haptics,
  ) {}

  setConfig(cfg: TableConfig): void {
    this.cfg = cfg;
    this.reset();
  }

  reset(): void {
    this.prevPressed[0] = false;
    this.prevPressed[1] = false;
  }

  playFrame(sim: Simulation, newEvents: readonly GameEvent[], ruleEvents: readonly RuleEvent[], onBanner: (text: string) => void): void {
    const g = sim.geom;
    const halfW = g.halfW || 1;
    for (let i = 0; i < 2; i++) {
      if (sim.flipperPressed[i] && !this.prevPressed[i]) {
        this.sfx.play('flipper', 1, i === 0 ? -0.35 : 0.35);
        this.haptics?.pulse('flipper');
      }
      this.prevPressed[i] = sim.flipperPressed[i];
    }

    for (const e of newEvents) {
      switch (e.type) {
        case 'bumper': {
          const bp = g.bumpers[e.index];
          this.sfx.play('bumper', 1, bp ? (bp.x / halfW) * 0.7 : 0);
          this.haptics?.pulse('bumper');
          break;
        }
        case 'target': {
          const t = g.targets[e.index];
          this.sfx.play('target', e.impact / 150, t ? (t.x / halfW) * 0.7 : 0);
          this.haptics?.pulse('target');
          break;
        }
        case 'slingshot': {
          const sl = g.slingshots[e.index];
          const sx = sl ? (sl.kickA[0] + sl.kickB[0]) / 2 : 0;
          this.sfx.play('slingshot', 1, (sx / halfW) * 0.7);
          this.haptics?.pulse('slingshot');
          break;
        }
        case 'rollover': {
          const ro = g.rollovers[e.index];
          this.sfx.play('rollover', 1, ro ? (ro.cx / halfW) * 0.65 : 0);
          break;
        }
        case 'rampEnter':
          this.sfx.play('rampEnter', 1, e.ramp === 'left' ? -0.5 : 0.5);
          break;
        case 'ramp':
          this.sfx.play('ramp', 1, e.ramp === 'left' ? -0.5 : 0.5);
          break;
        case 'skillShot':
          this.sfx.play('skill', 1, (this.cfg.skillShot.lane.centerX / halfW) * 0.6);
          break;
        case 'launch':
          this.sfx.play('launch', e.speed / this.cfg.plunger.maxSpeed, 0.65);
          break;
        case 'drain':
          this.sfx.play('drain');
          break;
        case 'spinner': {
          const spCenter = (this.cfg.spinner.x0 + this.cfg.spinner.x1) / 2;
          this.sfx.play('spinner', e.spins / 8, (spCenter / halfW) * 0.6);
          break;
        }
      }
    }

    for (const re of ruleEvents) {
      switch (re.type) {
        case 'multiball':
          this.sfx.play(re.balls === 3 ? 'multiball3' : 'multiball');
          this.haptics?.pulse('major');
          onBanner(re.banner);
          break;
        case 'lockLit':
          this.sfx.play('lockLit');
          onBanner(re.banner);
          break;
        case 'lock':
          this.sfx.play('lock');
          this.haptics?.pulse('major');
          break;
        case 'rolloverClear':
          this.sfx.play('rolloverClear');
          this.haptics?.pulse('major');
          onBanner(re.banner);
          break;
        case 'dropBankClear':
          this.sfx.play('dropBankClear');
          this.haptics?.pulse('major');
          onBanner(re.banner);
          break;
        case 'autoLaunch':
          this.sfx.play('autoLaunch');
          break;
        case 'kickback':
          this.sfx.play('kickback', 1, re.side === 'left' ? -0.75 : 0.75);
          this.haptics?.pulse('major');
          onBanner(re.banner);
          break;
        case 'kickbackLit':
          this.sfx.play('kickbackLit');
          onBanner(re.banner);
          break;
        case 'jackpot':
          this.sfx.play(re.tier === 3 ? 'superJackpot' : 'jackpot');
          this.haptics?.pulse('major');
          onBanner(re.banner);
          break;
        case 'combo':
          this.sfx.play('combo', 1 + 0.15 * (re.combo - 2));
          break;
        case 'mission':
          this.sfx.play('mission');
          onBanner(re.banner);
          break;
        case 'extraBall':
          this.sfx.play('extraBall');
          onBanner(re.banner);
          break;
        case 'ballSave':
          this.sfx.play('ballSave');
          break;
        case 'tiltWarn':
          this.sfx.play('tiltWarn');
          break;
        case 'tilt':
          this.sfx.play('tilt');
          onBanner(re.banner);
          break;
        case 'wizardStart':
          this.sfx.play('wizardStart');
          this.haptics?.pulse('major');
          onBanner(re.banner);
          break;
        case 'wizardEnd':
          this.sfx.play('wizardEnd');
          break;
        case 'ballLost':
          this.sfx.play('ballLost');
          break;
        case 'gameOver':
          this.sfx.play('gameOver');
          break;
      }
    }
  }
}
