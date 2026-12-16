/**
 * 計分板、狀態膠囊、浮動得分提示、蓄力條與觸控邊緣回饋 UI。
 * 內建數值格式化快取與 dirty-checking，避免每幀產生多餘字串或無效 DOM 寫入。
 */
import type { Game } from '../game/game';
import type { ScorePopup } from '../game/rules';
import type { InputState } from '../input';
import { DIFFICULTIES, type TableConfig } from '../tableConfig';
import { el, setText, setWidth } from './dom';

const RING_CIRCUMFERENCE = 207.35;

export interface ScoreboardRefs {
  scoreEl: HTMLElement;
  calloutsEl: HTMLElement;
  readyHintEl: HTMLElement;
  chargeGaugeEl: HTMLElement;
  touchEdgeLeft: HTMLElement;
  touchEdgeRight: HTMLElement;
  touchLaunchBtn: HTMLElement;
  launchRingFill: SVGCircleElement;
}

export class ScoreboardUi {
  private readonly scorePtsEl: HTMLElement;
  private readonly scoreBallSpan: HTMLElement;
  private readonly lightLampEls: HTMLElement[];
  private readonly lockLampEls: HTMLElement[];
  private readonly lockLitEl: HTMLElement;
  private readonly scoreMbSpan: HTMLElement;
  private readonly scoreBestSpan: HTMLElement;
  private readonly scoreStatusEl: HTMLElement;
  private readonly statusWizardText: Text;
  private readonly statusWizardFill: HTMLElement;
  private readonly statusWizardSpan: HTMLElement;
  private readonly statusTiltSpan: HTMLElement;
  private readonly statusMissionLabel: Text;
  private readonly statusMissionProgress: HTMLElement;
  private readonly statusMissionFill: HTMLElement;
  private readonly statusMissionSpan: HTMLElement;
  private readonly statusBonusSpan: HTMLElement;
  private readonly statusSaveText: Text;
  private readonly statusSaveFill: HTMLElement;
  private readonly statusSaveSpan: HTMLElement;
  private readonly statusJackpotSpan: HTMLElement;
  private readonly statusWarnSpan: HTMLElement;
  private readonly statusComboSpan: HTMLElement;
  private readonly statusPresetSpan: HTMLElement;
  private readonly statusAbcGroup: HTMLElement;
  private readonly abcLampEls: HTMLElement[];
  private readonly gaugeSweetEl: HTMLElement;
  private readonly gaugeFillEl: HTMLElement;
  private sweetMin: number;
  private sweetMax: number;

  private displayScore = 0;
  private prevTargetScore = 0;
  private scoreBumpTimer = 0;
  private lastRenderedScore: number | null = null;
  private lastRenderedBest: number | null = null;
  private lastPopupObj: ScorePopup | null = null;

  constructor(
    private readonly refs: ScoreboardRefs,
    private cfg: TableConfig,
  ) {
    const [skLo, skHi] = cfg.skillShot.speedHint;
    const pCfg = cfg.plunger;
    this.sweetMin = Math.max(0, (skLo - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));
    this.sweetMax = Math.min(1, (skHi - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));

    this.gaugeSweetEl = refs.chargeGaugeEl.querySelector<HTMLElement>('.gauge-sweet')!;
    this.gaugeFillEl = refs.chargeGaugeEl.querySelector<HTMLElement>('.gauge-fill')!;
    this.gaugeSweetEl.style.bottom = `${(this.sweetMin * 100).toFixed(1)}%`;
    this.gaugeSweetEl.style.height = `${((this.sweetMax - this.sweetMin) * 100).toFixed(1)}%`;

    this.scorePtsEl = el('div', 'pts', ['0']);
    this.scoreBallSpan = el('span');
    this.lightLampEls = cfg.targets.items.map(() => el('span', 'lamp'));
    const scoreLightSpan = el('span', undefined, ['燈 ', ...this.lightLampEls]);
    this.lockLampEls = Array.from({ length: cfg.rules.lock.locksForMultiball }, () => el('span', 'lamp lock'));
    this.lockLitEl = el('b', 'locklit hidden');
    const scoreLockSpan = el('span', undefined, ['鎖 ', ...this.lockLampEls, this.lockLitEl]);
    this.scoreMbSpan = el('span', 'mb hidden');
    this.scoreBestSpan = el('span', 'best');
    const scoreRowEl = el('div', 'row', [this.scoreBallSpan, scoreLightSpan, scoreLockSpan, this.scoreMbSpan, this.scoreBestSpan]);

    this.statusWizardText = document.createTextNode('');
    this.statusWizardFill = el('span', 'prog-fill');
    this.statusWizardSpan = el('span', 'pill wizard hidden', [this.statusWizardText, el('span', 'prog-track', [this.statusWizardFill])]);
    this.statusTiltSpan = el('span', 'pill tilt hidden');
    this.statusMissionLabel = document.createTextNode('');
    this.statusMissionProgress = el('b');
    this.statusMissionFill = el('span', 'prog-fill');
    this.statusMissionSpan = el('span', 'pill mission', [
      this.statusMissionLabel,
      this.statusMissionProgress,
      el('span', 'prog-track', [this.statusMissionFill]),
    ]);
    this.statusBonusSpan = el('span', 'pill bx');
    this.statusSaveText = document.createTextNode('');
    this.statusSaveFill = el('span', 'prog-fill');
    this.statusSaveSpan = el('span', 'pill save hidden', [this.statusSaveText, el('span', 'prog-track', [this.statusSaveFill])]);
    this.statusJackpotSpan = el('span', 'pill jackpot hidden');
    this.statusWarnSpan = el('span', 'pill warn hidden');
    this.statusComboSpan = el('span', 'pill combo hidden');
    this.statusPresetSpan = el('span', 'pill preset-tag');
    this.abcLampEls = cfg.rollovers.labels.map((lbl) => el('span', 'abc-lamp', [lbl]));
    this.statusAbcGroup = el('span', 'pill abc-group', [...this.abcLampEls]);

    this.scoreStatusEl = el('div', 'row status', [
      this.statusPresetSpan,
      this.statusAbcGroup,
      this.statusWizardSpan,
      this.statusTiltSpan,
      this.statusMissionSpan,
      this.statusBonusSpan,
      this.statusJackpotSpan,
      this.statusSaveSpan,
      this.statusWarnSpan,
      this.statusComboSpan,
    ]);
    refs.scoreEl.replaceChildren(this.scorePtsEl, scoreRowEl, this.scoreStatusEl);
    this.setConfig(cfg);
  }

  setConfig(cfg: TableConfig): void {
    this.cfg = cfg;
    const [skLo, skHi] = cfg.skillShot.speedHint;
    const pCfg = cfg.plunger;
    this.sweetMin = Math.max(0, (skLo - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));
    this.sweetMax = Math.min(1, (skHi - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));
    this.gaugeSweetEl.style.bottom = `${(this.sweetMin * 100).toFixed(1)}%`;
    this.gaugeSweetEl.style.height = `${((this.sweetMax - this.sweetMin) * 100).toFixed(1)}%`;
    this.lastRenderedBest = null;
    const presetLabel = cfg.preset === 'modern' ? '進化版 v0.9' : '經典版 v0.8';
    const diffLabel = cfg.difficulty === 'standard' ? '' : ` · ${DIFFICULTIES[cfg.difficulty].label}`;
    setText(this.statusPresetSpan, `${presetLabel}${diffLabel}`);
    this.statusAbcGroup.classList.toggle('hidden', !cfg.rollovers.enabled);
  }

  resetForNewGame(): void {
    this.displayScore = 0;
    this.prevTargetScore = 0;
    this.scoreBumpTimer = 0;
    this.lastRenderedScore = null;
    this.lastPopupObj = null;
    this.refs.calloutsEl.replaceChildren();
  }

  update(frameDt: number, game: Game, input: InputState, touchActive: boolean, paused: boolean, reduce: boolean): void {
    const r = game.rules;
    const sim = game.sim;

    if (r.score > this.prevTargetScore && r.score - this.prevTargetScore >= 500 && !reduce) {
      this.scoreBumpTimer = 0.14;
    }
    this.prevTargetScore = r.score;
    if (this.scoreBumpTimer > 0) this.scoreBumpTimer = Math.max(0, this.scoreBumpTimer - frameDt);
    this.scorePtsEl.classList.toggle('bump', this.scoreBumpTimer > 0);

    if (r.score === 0 || r.state === 'gameOver' || reduce || Math.abs(r.score - this.displayScore) < 1) {
      this.displayScore = r.score;
    } else {
      this.displayScore += (r.score - this.displayScore) * Math.min(1, frameDt * 18);
    }
    const roundedScore = Math.round(this.displayScore);
    if (this.lastRenderedScore !== roundedScore) {
      this.lastRenderedScore = roundedScore;
      setText(this.scorePtsEl, roundedScore.toLocaleString());
    }

    setText(this.scoreBallSpan, `球 ${Math.min(r.ball, r.totalBalls)}/${r.totalBalls}`);
    for (let i = 0; i < this.lightLampEls.length; i++) {
      this.lightLampEls[i].classList.toggle('lit', !!r.lights[i]);
    }
    for (let i = 0; i < this.lockLampEls.length; i++) {
      this.lockLampEls[i].classList.toggle('lit', i < r.locked);
    }
    this.lockLitEl.classList.toggle('hidden', !r.lockLit);
    setText(this.lockLitEl, r.lockLit ? '亮' : '');

    this.scoreMbSpan.classList.toggle('hidden', !r.multiball);
    if (r.multiball) {
      const count = game.ballsInPlay();
      const mbx = r.multiballX(game);
      setText(this.scoreMbSpan, count < 2 ? '放球中' : `${count >= 3 ? '三球' : '雙球'} ×${mbx}`);
    } else {
      setText(this.scoreMbSpan, '');
    }
    if (this.lastRenderedBest !== r.best) {
      this.lastRenderedBest = r.best;
      setText(this.scoreBestSpan, `最高 ${r.best.toLocaleString()}`);
    }

    const playing = r.state === 'playing';
    this.scoreStatusEl.classList.toggle('hidden', !playing);
    if (playing) {
      const wiz = r.wizardActive;
      const tilt = !wiz && r.tilted;
      const normal = !wiz && !tilt;
      this.statusWizardSpan.classList.toggle('hidden', !wiz);
      if (wiz) {
        setText(
          this.statusWizardText,
          `${this.cfg.rules.wizard.label} ×${this.cfg.rules.wizard.multiplier}　${Math.ceil(r.wizardRemaining)}s　+${r.wizardScore.toLocaleString()}`,
        );
        setWidth(
          this.statusWizardFill,
          `${Math.min(100, (r.wizardRemaining / Math.max(0.1, this.cfg.rules.wizard.seconds)) * 100).toFixed(1)}%`,
        );
      } else {
        setText(this.statusWizardText, '');
      }
      this.statusTiltSpan.classList.toggle('hidden', !tilt);
      setText(this.statusTiltSpan, tilt ? 'TILT 傾斜 — 擋板鎖住，等球落下' : '');
      this.statusMissionSpan.classList.toggle('hidden', !normal);
      this.statusBonusSpan.classList.toggle('hidden', !normal);
      this.statusAbcGroup.classList.toggle('hidden', !normal || !this.cfg.rollovers.enabled);
      if (this.cfg.rollovers.enabled) {
        for (let i = 0; i < this.abcLampEls.length; i++) {
          this.abcLampEls[i].classList.toggle('lit', !!r.rolloverLights[i]);
        }
      }
      this.statusSaveSpan.classList.toggle('hidden', !normal || !r.saveActive);
      const jp = r.jackpot;
      this.statusJackpotSpan.classList.toggle('hidden', !playing || !jp.active);
      if (playing && jp.active) {
        const reward = jp.nextReward.toLocaleString();
        const label =
          jp.stage === 'ramp1'
            ? `JP 任一高架 ${reward}`
            : jp.stage === 'ramp2'
              ? `JP ${jp.nextRamp === 'left' ? '左高架' : '右高架'} ${reward}`
              : `SUPER 目標 ${jp.targetsHit.filter(Boolean).length}/${jp.targetsHit.length} ${reward}`;
        setText(this.statusJackpotSpan, label);
      } else {
        setText(this.statusJackpotSpan, '');
      }
      this.statusWarnSpan.classList.toggle('hidden', !normal || r.tiltWarnings <= 0);
      this.statusComboSpan.classList.toggle('hidden', !normal || r.combo < 2);
      if (normal) {
        const m = r.mission;
        setText(this.statusMissionLabel, `任務 ${m.label} `);
        setText(this.statusMissionProgress, `${m.progress}/${m.n}`);
        setWidth(this.statusMissionFill, `${Math.min(100, (m.progress / Math.max(1, m.n)) * 100).toFixed(1)}%`);
        setText(this.statusBonusSpan, `結算 ×${r.bonusX}`);
        if (r.saveActive) {
          setText(this.statusSaveText, `保護 ${Math.ceil(r.saveRemaining)}s`);
          setWidth(
            this.statusSaveFill,
            `${Math.min(100, (r.saveRemaining / Math.max(0.1, this.cfg.rules.ballSave.seconds)) * 100).toFixed(1)}%`,
          );
        } else {
          setText(this.statusSaveText, '');
        }
        setText(this.statusWarnSpan, r.tiltWarnings > 0 ? `警告 ${r.tiltWarnings}/${this.cfg.rules.tilt.warnings}` : '');
        setText(this.statusComboSpan, r.combo >= 2 ? `連續 ×${r.combo}` : '');
      } else {
        setText(this.statusMissionLabel, '');
        setText(this.statusMissionProgress, '');
        setText(this.statusBonusSpan, '');
        setText(this.statusSaveText, '');
        setText(this.statusWarnSpan, '');
        setText(this.statusComboSpan, '');
      }
    }

    const ready = playing && !!sim.readyBall && sim.balls.length === 1;
    this.refs.readyHintEl.classList.toggle('hidden', !ready);
    setText(this.refs.readyHintEl, ready ? (touchActive ? '按住「發球」蓄力，放開發射' : '按住空白鍵蓄力，放開發射') : '');

    if (r.popups.length === 0) {
      this.lastPopupObj = null;
    } else {
      const idx = this.lastPopupObj ? r.popups.indexOf(this.lastPopupObj) : -1;
      const freshPopups = idx >= 0 ? r.popups.slice(idx + 1) : r.popups;
      this.lastPopupObj = r.popups[r.popups.length - 1];
      for (const p of freshPopups) this.pushCallout(p, reduce);
    }

    const inSweet = sim.charge >= this.sweetMin && sim.charge <= this.sweetMax;
    const showGauge = !touchActive && playing && !!sim.readyBall && sim.charge > 0;
    this.refs.chargeGaugeEl.classList.toggle('hidden', !showGauge);
    this.refs.chargeGaugeEl.classList.toggle('sweet', inSweet);
    const gaugeHeight = `${(sim.charge * 100).toFixed(1)}%`;
    if (this.gaugeFillEl.style.height !== gaugeHeight) this.gaugeFillEl.style.height = gaugeHeight;

    const dashOffset = (RING_CIRCUMFERENCE * (1 - sim.charge)).toFixed(2);
    if (this.refs.launchRingFill.style.strokeDashoffset !== dashOffset) {
      this.refs.launchRingFill.style.strokeDashoffset = dashOffset;
    }
    this.refs.touchLaunchBtn.classList.toggle('sweet', sim.charge > 0 && inSweet);

    const ctl = input.controls();
    const activeTouch = touchActive && playing && !r.tilted && !paused;
    this.refs.touchEdgeLeft.classList.toggle('active', activeTouch && ctl.left);
    this.refs.touchEdgeRight.classList.toggle('active', activeTouch && ctl.right);
  }

  private pushCallout(p: ScorePopup, reduce: boolean): void {
    const label = `${p.text}${p.points ? ` +${p.points.toLocaleString()}` : ''}`;
    const chip = el('div', 'callout-chip', [label]);
    if (reduce) {
      setTimeout(() => chip.remove(), 1100);
    } else {
      chip.addEventListener('animationend', () => chip.remove());
    }
    this.refs.calloutsEl.appendChild(chip);
    while (this.refs.calloutsEl.children.length > 3) this.refs.calloutsEl.firstElementChild?.remove();
  }
}
