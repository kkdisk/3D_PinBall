/**
 * 彈窗與說明介面：暫停與設定（含折疊玩法導引）、遊戲結束結算卡片、操作說明面板。
 */
import type { GameRules } from '../game/rules';
import { DIFFICULTIES, type Difficulty, type TableConfig, type TablePreset } from '../tableConfig';
import {
  formatPlayTime,
  GameOverArcadeSection,
  PauseArcadeSection,
  type ArcadeAchievementView,
  type ArcadeEntryView,
  type GameOverReportData,
} from './ArcadePanels';
import { el, kbd, setText } from './dom';

export interface ModalCallbacks {
  getPreset: () => TablePreset;
  getDifficulty: () => Difficulty;
  getModeLabel: () => string;
  getVolume: () => number;
  getBgmVolume: () => number;
  getHaptics: () => boolean;
  getBloom: () => boolean;
  getReducedMotion: () => boolean;
  getPauseArcadeData: () => { entries: ArcadeEntryView[]; achievements: ArcadeAchievementView[] };
  onUnlockAudio: () => void;
  onPresetChange: (preset: TablePreset) => void;
  onSelectDifficulty: (difficulty: Difficulty) => void;
  onVolumeChange: (v: number) => void;
  onBgmVolumeChange: (v: number) => void;
  onHapticsToggle: () => void;
  onBloomToggle: () => void;
  onMotionToggle: () => void;
  onResume: () => void;
  onRestart: () => void;
  onReplay: () => void;
  onGameOverReport: (r: GameRules) => GameOverReportData;
}

export class ModalUi {
  private readonly presetModernBtn: HTMLButtonElement;
  private readonly presetClassicBtn: HTMLButtonElement;
  private readonly difficultyBtns: Record<Difficulty, HTMLButtonElement>;
  private readonly difficultyNoteEl: HTMLElement;
  private readonly volValueEl: HTMLElement;
  private readonly volInputEl: HTMLInputElement;
  private readonly bgmValueEl: HTMLElement;
  private readonly bgmInputEl: HTMLInputElement;
  private readonly hapticsToggleBtn: HTMLButtonElement;
  private readonly bloomToggleBtn: HTMLButtonElement;
  private readonly motionToggleBtn: HTMLButtonElement;
  private readonly rulesListEl: HTMLUListElement;
  private readonly pauseArcadeSection: PauseArcadeSection;
  private readonly pauseResumeBtn: HTMLButtonElement;

  private readonly overPtsEl: HTMLElement;
  private readonly overRecordEl: HTMLElement;
  private readonly overBestEl: HTMLElement;
  private readonly statMissionCell: HTMLElement;
  private readonly statBonusCell: HTMLElement;
  private readonly statComboCell: HTMLElement;
  private readonly statTimeCell: HTMLElement;
  private readonly statSaveCell: HTMLElement;
  private readonly statMultiballCell: HTMLElement;
  private readonly statMb3Cell: HTMLElement;
  private readonly statJackpotCell: HTMLElement;
  private readonly statWizardCell: HTMLElement;
  private readonly statExtraCell: HTMLElement;
  private readonly overArcadeSection: GameOverArcadeSection;
  private readonly overReplayBtn: HTMLButtonElement;

  private readonly devHelpBlock: HTMLElement;
  private readonly devHintBlock: HTMLElement;

  private overOpen = false;
  private overTouchMode: boolean;

  constructor(
    private readonly pauseEl: HTMLElement,
    private readonly overEl: HTMLElement,
    private readonly helpEl: HTMLElement,
    private readonly btnPause: HTMLButtonElement,
    private readonly btnHelp: HTMLButtonElement,
    cfg: TableConfig,
    touchActive: boolean,
    private readonly cb: ModalCallbacks,
  ) {
    this.overTouchMode = touchActive;
    const [skLo, skHi] = cfg.skillShot.speedHint;

    // ---- 暫停／設定彈窗 ----
    const pauseTitleEl = el('div', 'title', ['暫停與設定']);
    pauseTitleEl.id = 'pause-title';

    this.presetModernBtn = el('button', 'preset-btn', ['進化版 v0.9']);
    this.presetModernBtn.type = 'button';
    this.presetModernBtn.addEventListener('click', () => cb.onPresetChange('modern'));
    this.presetClassicBtn = el('button', 'preset-btn', ['經典版 v0.8']);
    this.presetClassicBtn.type = 'button';
    this.presetClassicBtn.addEventListener('click', () => cb.onPresetChange('classic'));
    const presetRow = el('div', 'setting-row', [
      el('div', undefined, [el('div', undefined, ['檯面版本']), el('div', 'setting-note', ['切換後將重新開局'])]),
      el('div', 'preset-group', [this.presetModernBtn, this.presetClassicBtn]),
    ]);

    const makeDiffBtn = (d: Difficulty) => {
      const btn = el('button', 'preset-btn', [DIFFICULTIES[d].label]);
      btn.type = 'button';
      btn.dataset.difficulty = d;
      btn.addEventListener('click', () => cb.onSelectDifficulty(d));
      return btn;
    };
    this.difficultyBtns = {
      casual: makeDiffBtn('casual'),
      standard: makeDiffBtn('standard'),
      expert: makeDiffBtn('expert'),
    };
    this.difficultyNoteEl = el('div', 'setting-note', [DIFFICULTIES[cfg.difficulty].summary]);
    this.difficultyNoteEl.id = 'difficulty-note';
    const difficultyRow = el('div', 'setting-row', [
      el('div', undefined, [el('div', undefined, ['難度模式']), this.difficultyNoteEl]),
      el('div', 'preset-group', [this.difficultyBtns.casual, this.difficultyBtns.standard, this.difficultyBtns.expert]),
    ]);

    this.volValueEl = el('span', 'dim', [`${Math.round(cb.getVolume() * 100)}%`]);
    this.volInputEl = document.createElement('input');
    this.volInputEl.type = 'range';
    this.volInputEl.min = '0';
    this.volInputEl.max = '100';
    this.volInputEl.step = '1';
    this.volInputEl.value = String(Math.round(cb.getVolume() * 100));
    this.volInputEl.setAttribute('aria-label', '音效音量');
    this.volInputEl.addEventListener('input', () => {
      cb.onUnlockAudio();
      const v = Number(this.volInputEl.value) / 100;
      cb.onVolumeChange(v);
      this.volValueEl.textContent = `${this.volInputEl.value}%`;
    });
    const volRow = el('div', 'setting-row', [el('span', undefined, ['音效 ', this.volValueEl]), this.volInputEl]);

    this.bgmValueEl = el('span', 'dim', [`${Math.round(cb.getBgmVolume() * 100)}%`]);
    this.bgmInputEl = document.createElement('input');
    this.bgmInputEl.type = 'range';
    this.bgmInputEl.min = '0';
    this.bgmInputEl.max = '100';
    this.bgmInputEl.step = '1';
    this.bgmInputEl.value = String(Math.round(cb.getBgmVolume() * 100));
    this.bgmInputEl.setAttribute('aria-label', '背景音樂音量');
    this.bgmInputEl.addEventListener('input', () => {
      cb.onUnlockAudio();
      const v = Number(this.bgmInputEl.value) / 100;
      cb.onBgmVolumeChange(v);
      this.bgmValueEl.textContent = `${this.bgmInputEl.value}%`;
    });
    const bgmRow = el('div', 'setting-row', [el('span', undefined, ['音樂 ', this.bgmValueEl]), this.bgmInputEl]);

    this.hapticsToggleBtn = el('button', 'toggle-btn');
    this.hapticsToggleBtn.type = 'button';
    this.hapticsToggleBtn.addEventListener('click', () => cb.onHapticsToggle());
    const hapticsRow = el('div', 'setting-row', [el('span', undefined, ['觸覺震動 (Haptics)']), this.hapticsToggleBtn]);

    this.bloomToggleBtn = el('button', 'toggle-btn');
    this.bloomToggleBtn.type = 'button';
    this.bloomToggleBtn.addEventListener('click', () => cb.onBloomToggle());
    const bloomRow = el('div', 'setting-row', [el('span', undefined, ['霓虹光暈 (Bloom)']), this.bloomToggleBtn]);

    this.motionToggleBtn = el('button', 'toggle-btn');
    this.motionToggleBtn.type = 'button';
    this.motionToggleBtn.addEventListener('click', () => cb.onMotionToggle());
    const motionRow = el('div', 'setting-row', [el('span', undefined, ['簡化動態特效']), this.motionToggleBtn]);

    this.pauseResumeBtn = el('button', 'btn-primary', ['繼續遊戲']);
    this.pauseResumeBtn.type = 'button';
    this.pauseResumeBtn.addEventListener('click', () => cb.onResume());

    const pauseRestartBtn = el('button', 'btn-secondary', ['重新開始']);
    pauseRestartBtn.type = 'button';
    pauseRestartBtn.addEventListener('click', () => cb.onRestart());

    this.rulesListEl = el('ul');
    const rulesGuideEl = el('details', 'rules-guide', [el('summary', undefined, ['玩法與得分規則']), this.rulesListEl]);
    this.pauseArcadeSection = new PauseArcadeSection();
    this.setConfig(cfg);

    pauseEl.replaceChildren(
      el('div', 'card', [
        pauseTitleEl,
        presetRow,
        difficultyRow,
        volRow,
        bgmRow,
        hapticsRow,
        bloomRow,
        motionRow,
        rulesGuideEl,
        this.pauseArcadeSection.root,
        el('div', 'modal-actions', [this.pauseResumeBtn, pauseRestartBtn]),
      ]),
    );
    pauseEl.addEventListener('click', (e) => {
      if (e.target === pauseEl) cb.onResume();
    });

    // ---- 遊戲結束畫面 ----
    const overTitleEl = el('div', 'title', ['GAME OVER']);
    overTitleEl.id = 'over-title';
    this.overPtsEl = el('div', 'pts');
    this.overRecordEl = el('div', 'record hidden');
    this.overBestEl = el('div', 'dim');
    this.statMissionCell = el('div', 'stat-cell');
    this.statBonusCell = el('div', 'stat-cell');
    this.statComboCell = el('div', 'stat-cell');
    this.statTimeCell = el('div', 'stat-cell');
    this.statSaveCell = el('div', 'stat-cell');
    this.statMultiballCell = el('div', 'stat-cell');
    this.statMb3Cell = el('div', 'stat-cell hidden');
    this.statJackpotCell = el('div', 'stat-cell hidden');
    this.statWizardCell = el('div', 'stat-cell hidden');
    this.statExtraCell = el('div', 'stat-cell hidden');
    this.overArcadeSection = new GameOverArcadeSection();
    this.overReplayBtn = el('button', undefined, ['再玩一局']);
    this.overReplayBtn.type = 'button';
    this.overReplayBtn.addEventListener('click', () => cb.onReplay());
    overEl.replaceChildren(
      el('div', 'card', [
        overTitleEl,
        this.overPtsEl,
        this.overRecordEl,
        this.overBestEl,
        el('div', 'summary', [
          this.statMissionCell,
          this.statBonusCell,
          this.statComboCell,
          this.statTimeCell,
          this.statSaveCell,
          this.statMultiballCell,
          this.statMb3Cell,
          this.statJackpotCell,
          this.statWizardCell,
          this.statExtraCell,
        ]),
        this.overArcadeSection.root,
        this.overReplayBtn,
      ]),
    );

    // ---- 操作說明面板 ----
    this.devHelpBlock = el('div', 'batch', [
      el('span', 'dim', ['開發：']),
      kbd('R'),
      ' 重設球 ',
      kbd('N'),
      ' 新局 ',
      kbd('1'),
      kbd('2'),
      kbd('3'),
      ' 固定發球 ',
      kbd('T'),
      ' 高速球',
      el('br'),
      kbd('4'),
      '/',
      kbd('5'),
      ' 高架測試球 ',
      kbd('6'),
      '/',
      kbd('7'),
      ' 內回球道送球 ',
      kbd('L'),
      ' 三燈全亮',
      el('br'),
      kbd('K'),
      ' 鎖球燈亮 ',
      kbd('G'),
      ' 重力風暴',
      el('br'),
      kbd('B'),
      ' 高速批次 ',
      kbd('C'),
      ' 碰撞體 ',
      kbd('`'),
      ' 開發面板',
    ]);
    this.devHintBlock = el('span', 'dim', [el('br'), kbd('`'), ' 開發面板']);
    const helpTitle = el('b', undefined, ['GRAVITY STATION']);
    helpTitle.style.color = 'var(--cyan)';
    helpEl.replaceChildren(
      helpTitle,
      ' 重力航站',
      el('br'),
      kbd('←'),
      '/',
      kbd('Z'),
      ' 左擋板　',
      kbd('→'),
      '/',
      kbd('/'),
      ' 右擋板',
      el('br'),
      kbd('空白鍵'),
      ' 按住蓄力、放開發球',
      el('br'),
      el('span', 'dim', [`技巧路線：適中力道（約 ${skLo}–${skHi} cm/s）`]),
      el('br'),
      el('span', 'dim', ['轉輪轉滿 → 打左環形高架鎖球；鎖 2 顆 → 三球']),
      el('br'),
      kbd('↑'),
      ' 搖檯　',
      kbd('A'),
      '/',
      kbd('D'),
      ' 往左／右搖 ',
      el('span', 'dim', ['（太頻繁會傾斜）']),
      el('br'),
      kbd('P'),
      '/',
      kbd('Esc'),
      ' 暫停設定　',
      kbd('M'),
      ' 靜音　',
      kbd('H'),
      ' 說明　',
      kbd('Enter'),
      ' 再玩',
      this.devHintBlock,
      this.devHelpBlock,
    );
  }

  renderHelp(devPanel: boolean, devAllowed: boolean): void {
    this.devHelpBlock.classList.toggle('hidden', !devPanel);
    this.devHintBlock.classList.toggle('hidden', !devAllowed || devPanel);
  }

  isHelpOpen(): boolean {
    return !this.helpEl.classList.contains('hidden');
  }

  setHelpOpen(open: boolean): void {
    this.helpEl.classList.toggle('hidden', !open);
    this.btnHelp.setAttribute('aria-expanded', String(open));
  }

  setConfig(cfg: TableConfig): void {
    const [skLo, skHi] = cfg.skillShot.speedHint;
    const diffSpec = DIFFICULTIES[cfg.difficulty];
    const items = [
      el('li', undefined, ['操作：桌機用 ← / Z 與 → / / 控擋板、空白鍵蓄力發球、↑ / A / D 搖檯；手機點左／右半邊控擋板，右下角長按發球。']),
      el('li', undefined, [`難度（${diffSpec.label}）：每局 ${cfg.rules.ballsPerGame} 顆球、發球保護 ${cfg.rules.ballSave.seconds} 秒。`]),
      el('li', undefined, [`技巧路線：發球抓準綠區適中力道（約 ${skLo}–${skHi} cm/s）穿過上方技巧球道拿加分。`]),
      el('li', undefined, ['雙球／三球：點亮 3 顆目標燈後打入右直坡啟動雙球 ×2；中央轉輪轉滿點亮鎖球燈，打左環形高架鎖 2 顆啟動三球 ×3。']),
      el('li', undefined, [
        '多球 Jackpot 與動態引導燈：多球期間依金色引導燈完成「任一高架 → 另一側高架 → 全組目標」可拿 5,000／10,000／30,000 分（每輪 +20%）；檯面亦會即時標示任務與護盾充能目標。',
      ]),
      el('li', undefined, [
        '任務與重力風暴：依序完成任務提升結算倍率並拿加球；一輪任務全破進入重力風暴，擊球 ×3。任務獎勵固定 3,000 分，不受風暴或多球倍率影響。',
      ]),
    ];
    if (cfg.preset === 'modern') {
      items.push(el('li', undefined, ['進化版機構：三角 Slingshot 彈射、頂部 A/B/C 通道（擋板切燈）提升倍率、可擊倒目標組與自動發球器。']));
      items.push(
        el('li', undefined, [
          cfg.outlanes.kickback.startArmed
            ? '外側防吸球：兩側 Outlane 內建護盾回彈（開輪自動充能，完成 ABC 或目標組全倒可重新充能）。'
            : '外側防吸球：專家模式開輪無護盾，擊倒全部目標（Drop Targets）可充能雙側護盾。',
        ]),
      );
    }
    this.rulesListEl.replaceChildren(...items);
  }

  syncPauseUi(): void {
    const preset = this.cb.getPreset();
    this.presetModernBtn.classList.toggle('active', preset === 'modern');
    this.presetClassicBtn.classList.toggle('active', preset === 'classic');
    this.presetModernBtn.setAttribute('aria-pressed', String(preset === 'modern'));
    this.presetClassicBtn.setAttribute('aria-pressed', String(preset === 'classic'));

    const difficulty = this.cb.getDifficulty();
    for (const d of ['casual', 'standard', 'expert'] as const) {
      const btn = this.difficultyBtns[d];
      const active = difficulty === d;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    setText(this.difficultyNoteEl, DIFFICULTIES[difficulty].summary);

    this.volInputEl.value = String(Math.round(this.cb.getVolume() * 100));
    this.volValueEl.textContent = `${this.volInputEl.value}%`;
    this.bgmInputEl.value = String(Math.round(this.cb.getBgmVolume() * 100));
    this.bgmValueEl.textContent = `${this.bgmInputEl.value}%`;

    const hap = this.cb.getHaptics();
    this.hapticsToggleBtn.classList.toggle('active', hap);
    this.hapticsToggleBtn.setAttribute('aria-pressed', String(hap));
    this.hapticsToggleBtn.textContent = hap ? '開啟' : '關閉';

    const bloom = this.cb.getBloom();
    this.bloomToggleBtn.classList.toggle('active', bloom);
    this.bloomToggleBtn.setAttribute('aria-pressed', String(bloom));
    this.bloomToggleBtn.textContent = bloom ? '開啟' : '關閉';
    const rm = this.cb.getReducedMotion();
    this.motionToggleBtn.classList.toggle('active', rm);
    this.motionToggleBtn.setAttribute('aria-pressed', String(rm));
    this.motionToggleBtn.textContent = rm ? '開啟' : '關閉';

    const arcade = this.cb.getPauseArcadeData();
    this.pauseArcadeSection.render(this.cb.getModeLabel(), arcade.entries, arcade.achievements);
  }

  setPausedUi(paused: boolean): void {
    this.pauseEl.classList.toggle('hidden', !paused);
    this.btnPause.setAttribute('aria-expanded', String(paused));
    if (paused) {
      this.syncPauseUi();
      this.pauseResumeBtn.focus({ preventScroll: true });
    }
  }

  updateGameOver(r: GameRules, bestAtGameStart: number, touchActive: boolean, onBeforeOpen: () => void): void {
    const isOver = r.state === 'gameOver';
    if (isOver && !this.overOpen) {
      this.overTouchMode = touchActive;
      const record = r.score > 0 && r.score >= r.best && r.score > bestAtGameStart;
      setText(this.overPtsEl, r.score.toLocaleString());
      this.overRecordEl.classList.toggle('hidden', !record);
      setText(this.overRecordEl, record ? 'NEW RECORD 新紀錄！' : '');
      setText(this.overBestEl, `最高分 ${r.best.toLocaleString()}`);
      setText(this.statMissionCell, `任務 ${r.stats.missionsCompleted}`);
      setText(this.statBonusCell, `結算 +${r.stats.bonusTotal.toLocaleString()}`);
      setText(this.statComboCell, `最多連續 ×${Math.max(1, r.stats.maxCombo)}`);
      setText(this.statTimeCell, `遊玩時間 ${formatPlayTime(r.stats.playSeconds)}`);
      setText(this.statSaveCell, `救球 ${r.stats.ballSaves}${r.stats.kickbacks ? `（護盾 ${r.stats.kickbacks}）` : ''}`);
      setText(this.statMultiballCell, `多球 ${r.stats.multiballStarts + r.stats.multiball3Starts}`);
      this.statMb3Cell.classList.toggle('hidden', !r.stats.multiball3Starts);
      setText(this.statMb3Cell, r.stats.multiball3Starts ? `三球 ${r.stats.multiball3Starts}` : '');
      this.statJackpotCell.classList.toggle('hidden', !r.stats.jackpots);
      setText(
        this.statJackpotCell,
        r.stats.jackpots ? `Jackpot ${r.stats.jackpots}${r.stats.superJackpots ? `（含 Super ${r.stats.superJackpots}）` : ''}` : '',
      );
      this.statWizardCell.classList.toggle('hidden', !r.stats.wizardStarts);
      setText(this.statWizardCell, r.stats.wizardStarts ? `風暴 +${r.stats.wizardBonus.toLocaleString()}` : '');
      this.statExtraCell.classList.toggle('hidden', !r.stats.extraBalls);
      setText(this.statExtraCell, r.stats.extraBalls ? `加球 ${r.stats.extraBalls}` : '');
      setText(this.overReplayBtn, `再玩一局${touchActive ? '' : '（Enter）'}`);

      const report = this.cb.onGameOverReport(r);
      this.overArcadeSection.render({
        ...report,
        onDoneFocus: () => this.overReplayBtn.focus({ preventScroll: true }),
      });
    } else if (isOver && this.overTouchMode !== touchActive) {
      this.overTouchMode = touchActive;
      setText(this.overReplayBtn, `再玩一局${touchActive ? '' : '（Enter）'}`);
    }
    if (isOver !== this.overOpen) {
      this.overOpen = isOver;
      this.overEl.classList.toggle('hidden', !isOver);
      if (isOver) {
        onBeforeOpen();
        this.overReplayBtn.focus({ preventScroll: true });
      }
    }
  }
}
