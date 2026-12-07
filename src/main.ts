/**
 * 進入點：固定時間步長主迴圈、毛玻璃計分板、浮動提示、暫停設定、音效、本機最高分、觸控，以及開發 HUD。
 */
import { Game, type RuleEvent } from './game/game';
import type { ScorePopup } from './game/rules';
import { InputState, type DevAction } from './input';
import { Sfx } from './platform/audio';
import { LocalPrefs } from './platform/storage';
import { attachTouch } from './platform/touch';
import { TableRenderer } from './render/scene';
import { FixedStepper } from './sim/fixedStep';
import type { BatchResult } from './sim/highSpeedBatch';
import { initRapier } from './sim/physics';
import type { GameEvent } from './sim/simulation';
import { tableConfig as cfg } from './tableConfig';

function requireEl<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element: #${id}`);
  return el as T;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  children?: (Node | string)[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (children) node.append(...children);
  return node;
}

function kbd(label: string): HTMLElement {
  return el('kbd', undefined, [label]);
}

function setText(node: Node, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function setWidth(node: HTMLElement, width: string): void {
  if (node.style.width !== width) node.style.width = width;
}

const PLAYER_ACTIONS = new Set<DevAction>(['replay', 'nudgeUp', 'nudgeLeft', 'nudgeRight', 'mute', 'help', 'pause']);
const PAUSED_ALLOWED_ACTIONS = new Set<DevAction>(['pause', 'mute', 'help', 'devPanel']);
const RING_CIRCUMFERENCE = 207.35;

async function main() {
  await initRapier();
  const params = new URLSearchParams(location.search);
  const devAllowed = import.meta.env.DEV || params.has('dev');
  const game = new Game(cfg);
  const prefs = new LocalPrefs();
  game.rules.best = prefs.best;
  const sfx = new Sfx(prefs.muted, prefs.volume);

  const app = requireEl('app');
  const hud = requireEl('hud');
  const scoreEl = requireEl('score');
  const calloutsEl = requireEl('callouts');
  const readyHintEl = requireEl('ready-hint');
  const bannerEl = requireEl('banner');
  const chargeGaugeEl = requireEl('charge-gauge');
  const gaugeSweetEl = chargeGaugeEl.querySelector<HTMLElement>('.gauge-sweet')!;
  const gaugeFillEl = chargeGaugeEl.querySelector<HTMLElement>('.gauge-fill')!;
  const over = requireEl('over');
  const pauseEl = requireEl('pause');
  const help = requireEl('help');
  const toolbar = requireEl('toolbar');
  const btnHelp = requireEl<HTMLButtonElement>('btn-help');
  const btnPause = requireEl<HTMLButtonElement>('btn-pause');
  const muteBtn = requireEl<HTMLButtonElement>('mute');
  const touchLayer = requireEl('touch');
  const touchEdgeLeft = touchLayer.querySelector<HTMLElement>('.touch-edge.left')!;
  const touchEdgeRight = touchLayer.querySelector<HTMLElement>('.touch-edge.right')!;
  const touchLaunchBtn = requireEl('touch-launch');
  const launchRingFill = touchLaunchBtn.querySelector<SVGCircleElement>('.ring-fill')!;
  const touchNudgeBtn = requireEl('touch-nudge');
  const loadingEl = document.getElementById('loading');

  let contextBanner: HTMLDivElement | null = null;
  const showContextBanner = (show: boolean) => {
    if (show && !contextBanner) {
      contextBanner = el('div', 'context-lost', ['3D 繪圖環境中斷，正在恢復中…']);
      contextBanner.setAttribute('role', 'status');
      document.body.appendChild(contextBanner);
    } else if (!show && contextBanner) {
      contextBanner.remove();
      contextBanner = null;
    }
  };

  const view = new TableRenderer(app, game, cfg, {
    onContextLost: () => showContextBanner(true),
    onContextRestored: () => showContextBanner(false),
  });
  const input = new InputState(window, document);

  if (prefs.reducedMotion !== null) view.setReducedMotionOverride(prefs.reducedMotion);
  const syncReducedMotionBody = () => {
    document.body.classList.toggle('reduced-motion', view.prefersReducedMotion);
  };
  syncReducedMotionBody();

  let devPanel = devAllowed && params.has('dev');
  game.sim.monitorEnabled = devAllowed || devPanel;
  hud.classList.toggle('hidden', !devPanel);

  // 畫質：?fx=low / ?fx=high 優先；否則依本機設定，再依偏好減少動態或低幀率自動關
  const fxMode = params.get('fx');
  if (fxMode === 'low') view.setBloom(false);
  else if (fxMode === 'high') view.setBloom(true);
  else if (prefs.bloom !== null) view.setBloom(prefs.bloom);
  else if (view.prefersReducedMotion) view.setBloom(false);

  // 蓄力條技巧路線區間
  const [skLo, skHi] = cfg.skillShot.speedHint;
  const pCfg = cfg.plunger;
  const sweetMin = Math.max(0, (skLo - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));
  const sweetMax = Math.min(1, (skHi - pCfg.minSpeed) / (pCfg.maxSpeed - pCfg.minSpeed));
  gaugeSweetEl.style.bottom = `${(sweetMin * 100).toFixed(1)}%`;
  gaugeSweetEl.style.height = `${((sweetMax - sweetMin) * 100).toFixed(1)}%`;

  let batch: BatchResult | null = null;
  let batchRunning = false;
  let fps = 0;
  let seenClears = 0;
  let touchOn = false;
  let paused = false;
  let layoutRaf = 0;

  const layout = () => {
    layoutRaf = 0;
    const scoreRect = scoreEl.getBoundingClientRect();
    view.topReservePx = scoreRect.bottom + 4;
    calloutsEl.style.top = `${Math.round(scoreRect.bottom + 8)}px`;
    // 手機：底部留給搖檯鈕與擋板提示；發球鍵在右下，與發射道錯開
    view.bottomReservePx = touchOn ? 64 : 0;
    view.resize();
  };

  const scheduleLayout = () => {
    if (layoutRaf) return;
    layoutRaf = requestAnimationFrame(layout);
  };

  window.addEventListener('resize', scheduleLayout);
  window.visualViewport?.addEventListener('resize', scheduleLayout);
  if (typeof ResizeObserver !== 'undefined') {
    const appObserver = new ResizeObserver(scheduleLayout);
    appObserver.observe(app);
    const scoreObserver = new ResizeObserver(() => {
      const scoreRect = scoreEl.getBoundingClientRect();
      calloutsEl.style.top = `${Math.round(scoreRect.bottom + 8)}px`;
      const reserve = scoreRect.bottom + 4;
      // 分數列高度變化很大時不頻繁重新取景，只在明顯改變時調整
      if (Math.abs(reserve - view.topReservePx) > 40) scheduleLayout();
    });
    scoreObserver.observe(scoreEl);
  }

  // 音效需要使用者手勢才能啟動；成功進入 running 後解除一次性監聽
  const unlockAudio = () => {
    if (sfx.unlock()) {
      window.removeEventListener('keydown', unlockAudio, true);
      window.removeEventListener('pointerdown', unlockAudio, true);
    }
  };
  window.addEventListener('keydown', unlockAudio, true);
  window.addEventListener('pointerdown', unlockAudio, true);

  let lastBestSaveAt = -Infinity;
  const flushBest = () => {
    if (game.rules.best > prefs.best) {
      prefs.offerBest(game.rules.best);
      lastBestSaveAt = performance.now();
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushBest();
      sfx.suspend();
    } else {
      sfx.resume();
    }
  });
  window.addEventListener('pagehide', flushBest);

  const setMuted = (m: boolean) => {
    sfx.muted = m;
    prefs.setMuted(m);
    muteBtn.classList.toggle('off', m);
    muteBtn.setAttribute('aria-pressed', String(m));
    muteBtn.title = m ? '取消靜音（M）' : '靜音（M）';
  };
  setMuted(prefs.muted);

  toolbar.addEventListener('pointerdown', (e) => e.stopPropagation());
  muteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    unlockAudio();
    setMuted(!sfx.muted);
    if (e.detail > 0) muteBtn.blur();
  });

  const setHelpOpen = (open: boolean) => {
    help.classList.toggle('hidden', !open);
    btnHelp.setAttribute('aria-expanded', String(open));
  };
  btnHelp.addEventListener('click', (e) => {
    e.stopPropagation();
    unlockAudio();
    setHelpOpen(help.classList.contains('hidden'));
    if (e.detail > 0) btnHelp.blur();
  });

  function showTouchUi() {
    touchLayer.removeAttribute('aria-hidden');
    for (const node of touchLayer.querySelectorAll<HTMLElement>('.zone, #touch-launch, #touch-nudge')) {
      node.classList.remove('hidden');
    }
  }

  const doNudge = (dir: 'up' | 'left' | 'right') => {
    if (!paused && game.nudge(dir)) sfx.play('nudge');
  };

  const touch = attachTouch(
    input,
    { surface: touchLayer, launch: touchLaunchBtn, nudge: touchNudgeBtn },
    {
      onGesture: unlockAudio,
      onNudge: () => doNudge('up'),
      onActivate: () => {
        touchOn = true;
        touchLayer.classList.remove('hidden', 'desktop');
        setHelpOpen(false);
        showTouchUi();
        scheduleLayout();
      },
    },
  );
  // 桌機也要讓滑鼠點畫面能操作擋板（觸控層一直存在，只是提示圖示在手機才顯示）
  touchLayer.classList.remove('hidden');
  if (!touch.active) {
    touchLayer.classList.add('desktop');
    for (const node of touchLayer.querySelectorAll<HTMLElement>('.zone, #touch-launch, #touch-nudge')) {
      node.classList.add('hidden');
    }
  }

  const runBatch = () => {
    if (batchRunning) return;
    batchRunning = true;
    batch = null;
    updateHud();
    setTimeout(async () => {
      try {
        const { runHighSpeedBatch } = await import('./sim/highSpeedBatch');
        batch = runHighSpeedBatch();
        console.info('[high-speed batch]', batch);
        (window as unknown as { __lastBatch: BatchResult }).__lastBatch = batch;
      } catch (err) {
        console.error('[high-speed batch failed]', err);
      } finally {
        batchRunning = false;
        if (devPanel) updateHud();
      }
    }, 30);
  };

  let bestAtGameStart = game.rules.best;
  let displayScore = 0;
  let prevTargetScore = 0;
  let scoreBumpTimer = 0;
  let bannerTimer = 0;
  let bannerAnim: Animation | null = null;
  let lastPopupObj: ScorePopup | null = null;

  const startGame = () => {
    flushBest();
    game.newGame();
    game.takeRuleEvents();
    prevPressed[0] = false;
    prevPressed[1] = false;
    bestAtGameStart = game.rules.best;
    displayScore = 0;
    prevTargetScore = 0;
    scoreBumpTimer = 0;
    bannerTimer = 0;
    bannerAnim?.cancel();
    bannerAnim = null;
    bannerEl.classList.add('hidden');
    calloutsEl.replaceChildren();
    lastPopupObj = null;
    sfx.play('start');
  };
  const replay = () => {
    if (game.rules.state === 'gameOver') startGame();
  };

  // ---- 暫停／設定彈窗 ----
  const pauseTitleEl = el('div', 'title', ['暫停與設定']);
  pauseTitleEl.id = 'pause-title';

  const volValueEl = el('span', 'dim', [`${Math.round(sfx.volume * 100)}%`]);
  const volInputEl = document.createElement('input');
  volInputEl.type = 'range';
  volInputEl.min = '0';
  volInputEl.max = '100';
  volInputEl.step = '1';
  volInputEl.value = String(Math.round(sfx.volume * 100));
  volInputEl.setAttribute('aria-label', '音效音量');
  volInputEl.addEventListener('input', () => {
    unlockAudio();
    const v = Number(volInputEl.value) / 100;
    sfx.setVolume(v);
    prefs.setVolume(v);
    volValueEl.textContent = `${volInputEl.value}%`;
  });
  const volRow = el('div', 'setting-row', [el('span', undefined, ['音量 ', volValueEl]), volInputEl]);

  const bloomToggleBtn = el('button', 'toggle-btn');
  bloomToggleBtn.type = 'button';
  bloomToggleBtn.addEventListener('click', () => {
    const next = !view.bloomEnabled;
    view.setBloom(next);
    prefs.setBloom(next);
    syncPauseUi();
  });
  const bloomRow = el('div', 'setting-row', [el('span', undefined, ['霓虹光暈 (Bloom)']), bloomToggleBtn]);

  const motionToggleBtn = el('button', 'toggle-btn');
  motionToggleBtn.type = 'button';
  motionToggleBtn.addEventListener('click', () => {
    const next = !view.prefersReducedMotion;
    view.setReducedMotionOverride(next);
    prefs.setReducedMotion(next);
    syncReducedMotionBody();
    syncPauseUi();
  });
  const motionRow = el('div', 'setting-row', [el('span', undefined, ['簡化動態特效']), motionToggleBtn]);

  const pauseResumeBtn = el('button', 'btn-primary', ['繼續遊戲']);
  pauseResumeBtn.type = 'button';
  pauseResumeBtn.addEventListener('click', () => setPaused(false));

  const pauseRestartBtn = el('button', 'btn-secondary', ['重新開始']);
  pauseRestartBtn.type = 'button';
  pauseRestartBtn.addEventListener('click', () => {
    setPaused(false);
    startGame();
  });

  const rulesGuideEl = el('details', 'rules-guide', [
    el('summary', undefined, ['玩法與得分規則']),
    el('ul', undefined, [
      el('li', undefined, ['操作：桌機用 ← / Z 與 → / / 控擋板、空白鍵蓄力發球、↑ / A / D 搖檯；手機點左／右半邊控擋板，右下角長按發球。']),
      el('li', undefined, [`技巧路線：發球抓準綠區適中力道（約 ${skLo}–${skHi} cm/s）穿過上方技巧球道拿加分。`]),
      el('li', undefined, ['雙球／三球：點亮 3 顆目標燈後打入右直坡啟動雙球 ×2；中央轉輪轉滿點亮鎖球燈，打左環形高架鎖 2 顆啟動三球 ×3。']),
      el('li', undefined, ['任務與重力風暴：依序完成任務提升結算倍率並拿加球；一輪任務全破進入重力風暴 ×3。']),
    ]),
  ]);

  const pauseCardEl = el('div', 'card', [
    pauseTitleEl,
    volRow,
    bloomRow,
    motionRow,
    rulesGuideEl,
    el('div', 'modal-actions', [pauseResumeBtn, pauseRestartBtn]),
  ]);
  pauseEl.replaceChildren(pauseCardEl);
  pauseEl.addEventListener('click', (e) => {
    if (e.target === pauseEl) setPaused(false);
  });

  function syncPauseUi() {
    volInputEl.value = String(Math.round(sfx.volume * 100));
    volValueEl.textContent = `${volInputEl.value}%`;
    bloomToggleBtn.classList.toggle('active', view.bloomEnabled);
    bloomToggleBtn.setAttribute('aria-pressed', String(view.bloomEnabled));
    bloomToggleBtn.textContent = view.bloomEnabled ? '開啟' : '關閉';
    const rm = view.prefersReducedMotion;
    motionToggleBtn.classList.toggle('active', rm);
    motionToggleBtn.setAttribute('aria-pressed', String(rm));
    motionToggleBtn.textContent = rm ? '開啟' : '關閉';
  }

  function setPaused(next: boolean) {
    if (paused === next) return;
    paused = next;
    input.suspended = paused;
    pauseEl.classList.toggle('hidden', !paused);
    btnPause.setAttribute('aria-expanded', String(paused));
    if (paused) {
      input.clear();
      game.sim.cancelCharge();
      syncPauseUi();
      pauseResumeBtn.focus({ preventScroll: true });
    }
  }

  btnPause.addEventListener('click', (e) => {
    e.stopPropagation();
    unlockAudio();
    if (game.rules.state !== 'gameOver' || paused) setPaused(!paused);
    if (e.detail > 0) btnPause.blur();
  });

  // ---- 持續性 DOM 骨架（避免每幀 innerHTML 重建）----
  const devHelpBlock = el('div', 'batch', [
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
  const devHintBlock = el('span', 'dim', [el('br'), kbd('`'), ' 開發面板']);
  const helpTitle = el('b', undefined, ['GRAVITY STATION']);
  helpTitle.style.color = 'var(--cyan)';
  help.replaceChildren(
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
    devHintBlock,
    devHelpBlock,
  );

  function renderHelp() {
    devHelpBlock.classList.toggle('hidden', !devPanel);
    devHintBlock.classList.toggle('hidden', !devAllowed || devPanel);
  }
  renderHelp();

  // #score 骨架
  const scorePtsEl = el('div', 'pts', ['0']);
  const scoreBallSpan = el('span');
  const lightLampEls = cfg.targets.items.map(() => el('span', 'lamp'));
  const scoreLightSpan = el('span', undefined, ['燈 ', ...lightLampEls]);
  const lockLampEls = Array.from({ length: cfg.rules.lock.locksForMultiball }, () => el('span', 'lamp lock'));
  const lockLitEl = el('b', 'locklit hidden');
  const scoreLockSpan = el('span', undefined, ['鎖 ', ...lockLampEls, lockLitEl]);
  const scoreMbSpan = el('span', 'mb hidden');
  const scoreBestSpan = el('span', 'best');
  const scoreRowEl = el('div', 'row', [scoreBallSpan, scoreLightSpan, scoreLockSpan, scoreMbSpan, scoreBestSpan]);

  const statusWizardText = document.createTextNode('');
  const statusWizardFill = el('span', 'prog-fill');
  const statusWizardTrack = el('span', 'prog-track', [statusWizardFill]);
  const statusWizardSpan = el('span', 'pill wizard hidden', [statusWizardText, statusWizardTrack]);
  const statusTiltSpan = el('span', 'pill tilt hidden');
  const statusMissionLabel = document.createTextNode('');
  const statusMissionProgress = el('b');
  const statusMissionFill = el('span', 'prog-fill');
  const statusMissionTrack = el('span', 'prog-track', [statusMissionFill]);
  const statusMissionSpan = el('span', 'pill mission', [statusMissionLabel, statusMissionProgress, statusMissionTrack]);
  const statusBonusSpan = el('span', 'pill bx');
  const statusSaveText = document.createTextNode('');
  const statusSaveFill = el('span', 'prog-fill');
  const statusSaveTrack = el('span', 'prog-track', [statusSaveFill]);
  const statusSaveSpan = el('span', 'pill save hidden', [statusSaveText, statusSaveTrack]);
  const statusWarnSpan = el('span', 'pill warn hidden');
  const statusComboSpan = el('span', 'pill combo hidden');
  const scoreStatusEl = el('div', 'row status', [
    statusWizardSpan,
    statusTiltSpan,
    statusMissionSpan,
    statusBonusSpan,
    statusSaveSpan,
    statusWarnSpan,
    statusComboSpan,
  ]);
  scoreEl.replaceChildren(scorePtsEl, scoreRowEl, scoreStatusEl);

  // #over 骨架
  const overTitleEl = el('div', 'title', ['GAME OVER']);
  overTitleEl.id = 'over-title';
  const overPtsEl = el('div', 'pts');
  const overRecordEl = el('div', 'record hidden');
  const overBestEl = el('div', 'dim');
  const statMissionCell = el('div', 'stat-cell');
  const statBonusCell = el('div', 'stat-cell');
  const statComboCell = el('div', 'stat-cell');
  const statMb3Cell = el('div', 'stat-cell hidden');
  const statWizardCell = el('div', 'stat-cell hidden');
  const statExtraCell = el('div', 'stat-cell hidden');
  const overSummaryEl = el('div', 'summary', [
    statMissionCell,
    statBonusCell,
    statComboCell,
    statMb3Cell,
    statWizardCell,
    statExtraCell,
  ]);
  const overReplayBtn = el('button', undefined, ['再玩一局']);
  overReplayBtn.type = 'button';
  overReplayBtn.addEventListener('click', replay);
  const overCardEl = el('div', 'card', [overTitleEl, overPtsEl, overRecordEl, overBestEl, overSummaryEl, overReplayBtn]);
  over.replaceChildren(overCardEl);

  // #hud 骨架
  const hudSpeedVal = el('span');
  const hudSpeedRow = el('div', 'speed', [hudSpeedVal, ' ', el('small', undefined, ['m/s'])]);
  const hudVelRow = el('div');
  const hudBallsPrefix = document.createTextNode('場上 0 顆：');
  const hudPhasesBold = el('b', undefined, ['—']);
  const hudBallsRow = el('div', undefined, [hudBallsPrefix, hudPhasesBold]);
  const hudChargeFill = el('span');
  const hudChargeBar = el('div', 'charge', [hudChargeFill]);
  const hudLeftBold = el('b', undefined, ['□']);
  const hudRightBold = el('b', undefined, ['□']);
  const hudCtlTail = document.createTextNode('');
  const hudCtlRow = el('div', undefined, ['擋板 L ', hudLeftBold, '　R ', hudRightBold, hudCtlTail]);
  const hudStats1Row = el('div');
  const hudStats2Row = el('div');
  const hudBadRow = el('div', 'dim');
  const hudPerfRow = el('div', 'dim');
  const hudBatchRow = el('div', 'batch hidden');
  hud.replaceChildren(
    hudSpeedRow,
    hudVelRow,
    hudBallsRow,
    hudChargeBar,
    hudCtlRow,
    hudStats1Row,
    hudStats2Row,
    hudBadRow,
    hudPerfRow,
    hudBatchRow,
  );

  let lastHudAt = -Infinity;
  const handle = (a: DevAction) => {
    if (paused && !PAUSED_ALLOWED_ACTIONS.has(a)) return;
    if (a === 'devPanel') {
      if (!devAllowed) return;
      devPanel = !devPanel;
      game.sim.monitorEnabled = devAllowed || devPanel;
      hud.classList.toggle('hidden', !devPanel);
      renderHelp();
      if (devPanel) updateHud();
      return;
    }
    if (!PLAYER_ACTIONS.has(a) && !devAllowed && !devPanel) return;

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
        setPaused(false);
        startGame();
        break;
      case 'replay':
        replay();
        break;
      case 'nudgeUp':
        doNudge('up');
        break;
      case 'nudgeLeft':
        doNudge('left');
        break;
      case 'nudgeRight':
        doNudge('right');
        break;
      case 'mute':
        setMuted(!sfx.muted);
        break;
      case 'batch':
        runBatch();
        break;
      case 'colliders':
        view.showColliders = !view.showColliders;
        break;
      case 'help':
        setHelpOpen(help.classList.contains('hidden'));
        break;
      case 'pause':
        if (!help.classList.contains('hidden')) {
          setHelpOpen(false);
        } else if (game.rules.state !== 'gameOver' || paused) {
          setPaused(!paused);
        }
        break;
    }
  };

  if (devAllowed) {
    Object.assign(window, {
      __gs: {
        game,
        get sim() {
          return game.sim;
        },
        rules: game.rules,
        input,
        cfg,
        view,
        sfx,
        prefs,
        touch,
        showTouchUi,
        runBatch: async () => {
          const { runHighSpeedBatch } = await import('./sim/highSpeedBatch');
          return runHighSpeedBatch();
        },
        action: handle,
      },
    });
  }

  const stepper = new FixedStepper(cfg.physics.fixedDt, cfg.physics.maxSubSteps, cfg.physics.maxFrameDelta);
  let last = performance.now();
  let fpsAcc = 0;
  let fpsFrames = 0;
  let lowFpsSeconds = 0;
  const prevPressed: [boolean, boolean] = [false, false];

  function sounds(newEvents: typeof game.history, ruleEvents: RuleEvent[]) {
    const sim = game.sim;
    const g = sim.geom;
    const halfW = g.halfW || 1;
    for (let i = 0; i < 2; i++) {
      if (sim.flipperPressed[i] && !prevPressed[i]) sfx.play('flipper', 1, i === 0 ? -0.35 : 0.35);
      prevPressed[i] = sim.flipperPressed[i];
    }
    for (const e of newEvents) {
      switch (e.type) {
        case 'bumper': {
          const bp = g.bumpers[e.index];
          sfx.play('bumper', 1, bp ? (bp.x / halfW) * 0.7 : 0);
          break;
        }
        case 'target': {
          const t = g.targets[e.index];
          sfx.play('target', e.impact / 150, t ? (t.x / halfW) * 0.7 : 0);
          break;
        }
        case 'rampEnter':
          sfx.play('rampEnter', 1, e.ramp === 'left' ? -0.5 : 0.5);
          break;
        case 'ramp':
          sfx.play('ramp', 1, e.ramp === 'left' ? -0.5 : 0.5);
          break;
        case 'skillShot':
          sfx.play('skill', 1, (cfg.skillShot.lane.centerX / halfW) * 0.6);
          break;
        case 'launch':
          sfx.play('launch', e.speed / cfg.plunger.maxSpeed, 0.65);
          break;
        case 'drain':
          sfx.play('drain');
          break;
        case 'spinner': {
          const spCenter = (cfg.spinner.x0 + cfg.spinner.x1) / 2;
          sfx.play('spinner', e.spins / 8, (spCenter / halfW) * 0.6);
          break;
        }
      }
    }
    for (const re of ruleEvents) {
      switch (re.type) {
        case 'multiball':
          sfx.play(re.balls === 3 ? 'multiball3' : 'multiball');
          showBanner(re.banner);
          break;
        case 'lockLit':
          showBanner(re.banner);
          break;
        case 'lock':
          sfx.play('lock');
          break;
        case 'combo':
          sfx.play('combo', 1 + 0.15 * (re.combo - 2));
          break;
        case 'mission':
          sfx.play('mission');
          showBanner(re.banner);
          break;
        case 'extraBall':
          sfx.play('extraBall');
          showBanner(re.banner);
          break;
        case 'ballSave':
          sfx.play('ballSave');
          break;
        case 'tiltWarn':
          sfx.play('tiltWarn');
          break;
        case 'tilt':
          sfx.play('tilt');
          showBanner(re.banner);
          break;
        case 'wizardStart':
          sfx.play('wizardStart');
          showBanner(re.banner);
          break;
        case 'wizardEnd':
          sfx.play('wizardEnd');
          break;
        case 'ballLost':
          sfx.play('ballLost');
          break;
        case 'gameOver':
          sfx.play('gameOver');
          break;
      }
    }
  }

  function showBanner(text: string) {
    setText(bannerEl, text);
    bannerEl.classList.remove('hidden');
    if (!view.prefersReducedMotion && typeof bannerEl.animate === 'function') {
      bannerAnim?.cancel();
      bannerAnim = bannerEl.animate(
        [
          { opacity: 0, transform: 'translate(-50%, 12px) scale(0.88)' },
          { opacity: 1, transform: 'translate(-50%, 0) scale(1.03)', offset: 0.15 },
          { opacity: 1, transform: 'translate(-50%, 0) scale(1)', offset: 0.82 },
          { opacity: 0, transform: 'translate(-50%, -10px) scale(0.97)' },
        ],
        { duration: 1700, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
      );
    }
    bannerTimer = 1.7;
  }

  function pushCallout(p: ScorePopup) {
    const label = `${p.text}${p.points ? ` +${p.points.toLocaleString()}` : ''}`;
    const chip = el('div', 'callout-chip', [label]);
    if (view.prefersReducedMotion) {
      setTimeout(() => chip.remove(), 1100);
    } else {
      chip.addEventListener('animationend', () => chip.remove());
    }
    calloutsEl.appendChild(chip);
    while (calloutsEl.children.length > 3) calloutsEl.firstElementChild?.remove();
  }

  let overOpen = false;
  let overTouchMode = touch.active;
  function updateScore(frameDt: number) {
    const r = game.rules;
    const sim = game.sim;
    const reduce = view.prefersReducedMotion;

    if (r.score > prevTargetScore && r.score - prevTargetScore >= 500 && !reduce) {
      scoreBumpTimer = 0.14;
    }
    prevTargetScore = r.score;
    if (scoreBumpTimer > 0) scoreBumpTimer = Math.max(0, scoreBumpTimer - frameDt);
    scorePtsEl.classList.toggle('bump', scoreBumpTimer > 0);

    if (r.score === 0 || r.state === 'gameOver' || reduce || Math.abs(r.score - displayScore) < 1) {
      displayScore = r.score;
    } else {
      displayScore += (r.score - displayScore) * Math.min(1, frameDt * 18);
    }
    setText(scorePtsEl, Math.round(displayScore).toLocaleString());

    setText(scoreBallSpan, `球 ${Math.min(r.ball, r.totalBalls)}/${r.totalBalls}`);
    for (let i = 0; i < lightLampEls.length; i++) {
      lightLampEls[i].classList.toggle('lit', !!r.lights[i]);
    }
    for (let i = 0; i < lockLampEls.length; i++) {
      lockLampEls[i].classList.toggle('lit', i < r.locked);
    }
    lockLitEl.classList.toggle('hidden', !r.lockLit);
    setText(lockLitEl, r.lockLit ? '亮' : '');

    scoreMbSpan.classList.toggle('hidden', !r.multiball);
    if (r.multiball) {
      const mbx = r.multiballX(game);
      setText(scoreMbSpan, `${r.multiballBalls === 3 ? '三球' : '雙球'} ×${mbx}`);
    } else {
      setText(scoreMbSpan, '');
    }
    setText(scoreBestSpan, `最高 ${r.best.toLocaleString()}`);

    const playing = r.state === 'playing';
    scoreStatusEl.classList.toggle('hidden', !playing);
    if (playing) {
      const wiz = r.wizardActive;
      const tilt = !wiz && r.tilted;
      const normal = !wiz && !tilt;
      statusWizardSpan.classList.toggle('hidden', !wiz);
      if (wiz) {
        setText(
          statusWizardText,
          `${cfg.rules.wizard.label} ×${cfg.rules.wizard.multiplier}　${Math.ceil(r.wizardRemaining)}s　+${r.wizardScore.toLocaleString()}`,
        );
        setWidth(
          statusWizardFill,
          `${Math.min(100, (r.wizardRemaining / Math.max(0.1, cfg.rules.wizard.seconds)) * 100).toFixed(1)}%`,
        );
      } else {
        setText(statusWizardText, '');
      }
      statusTiltSpan.classList.toggle('hidden', !tilt);
      setText(statusTiltSpan, tilt ? 'TILT 傾斜 — 擋板鎖住，等球落下' : '');
      statusMissionSpan.classList.toggle('hidden', !normal);
      statusBonusSpan.classList.toggle('hidden', !normal);
      statusSaveSpan.classList.toggle('hidden', !normal || !r.saveActive);
      statusWarnSpan.classList.toggle('hidden', !normal || r.tiltWarnings <= 0);
      statusComboSpan.classList.toggle('hidden', !normal || r.combo < 2);
      if (normal) {
        const m = r.mission;
        setText(statusMissionLabel, `任務 ${m.label} `);
        setText(statusMissionProgress, `${m.progress}/${m.n}`);
        setWidth(statusMissionFill, `${Math.min(100, (m.progress / Math.max(1, m.n)) * 100).toFixed(1)}%`);
        setText(statusBonusSpan, `結算 ×${r.bonusX}`);
        if (r.saveActive) {
          setText(statusSaveText, `保護 ${Math.ceil(r.saveRemaining)}s`);
          setWidth(
            statusSaveFill,
            `${Math.min(100, (r.saveRemaining / Math.max(0.1, cfg.rules.ballSave.seconds)) * 100).toFixed(1)}%`,
          );
        } else {
          setText(statusSaveText, '');
        }
        setText(statusWarnSpan, r.tiltWarnings > 0 ? `警告 ${r.tiltWarnings}/${cfg.rules.tilt.warnings}` : '');
        setText(statusComboSpan, r.combo >= 2 ? `連續 ×${r.combo}` : '');
      } else {
        setText(statusMissionLabel, '');
        setText(statusMissionProgress, '');
        setText(statusBonusSpan, '');
        setText(statusSaveText, '');
        setText(statusWarnSpan, '');
        setText(statusComboSpan, '');
      }
    }

    const ready = playing && !!sim.readyBall && sim.balls.length === 1;
    readyHintEl.classList.toggle('hidden', !ready);
    setText(readyHintEl, ready ? (touch.active ? '按住「發球」蓄力，放開發射' : '按住空白鍵蓄力，放開發射') : '');

    // 獨立浮動提示與橫幅
    if (r.popups.length === 0) {
      lastPopupObj = null;
    } else {
      const idx = lastPopupObj ? r.popups.indexOf(lastPopupObj) : -1;
      const freshPopups = idx >= 0 ? r.popups.slice(idx + 1) : r.popups;
      lastPopupObj = r.popups[r.popups.length - 1];
      for (const p of freshPopups) pushCallout(p);
    }

    if (bannerTimer > 0) {
      bannerTimer = Math.max(0, bannerTimer - frameDt);
      if (bannerTimer <= 0) bannerEl.classList.add('hidden');
    }

    // 蓄力條（桌機垂直／手機環形）與觸控邊緣回饋
    const inSweet = sim.charge >= sweetMin && sim.charge <= sweetMax;
    const showGauge = !touch.active && playing && !!sim.readyBall && sim.charge > 0;
    chargeGaugeEl.classList.toggle('hidden', !showGauge);
    chargeGaugeEl.classList.toggle('sweet', inSweet);
    const gaugeHeight = `${(sim.charge * 100).toFixed(1)}%`;
    if (gaugeFillEl.style.height !== gaugeHeight) gaugeFillEl.style.height = gaugeHeight;

    const dashOffset = (RING_CIRCUMFERENCE * (1 - sim.charge)).toFixed(2);
    if (launchRingFill.style.strokeDashoffset !== dashOffset) launchRingFill.style.strokeDashoffset = dashOffset;
    touchLaunchBtn.classList.toggle('sweet', sim.charge > 0 && inSweet);

    const ctl = input.controls();
    const activeTouch = touch.active && playing && !r.tilted && !paused;
    touchEdgeLeft.classList.toggle('active', activeTouch && ctl.left);
    touchEdgeRight.classList.toggle('active', activeTouch && ctl.right);

    const isOver = r.state === 'gameOver';
    if (isOver && (!overOpen || overTouchMode !== touch.active)) {
      overTouchMode = touch.active;
      const record = r.score > 0 && r.score >= r.best && r.score > bestAtGameStart;
      setText(overPtsEl, r.score.toLocaleString());
      overRecordEl.classList.toggle('hidden', !record);
      setText(overRecordEl, record ? 'NEW RECORD 新紀錄！' : '');
      setText(overBestEl, `最高分 ${r.best.toLocaleString()}`);
      setText(statMissionCell, `任務 ${r.stats.missionsCompleted}`);
      setText(statBonusCell, `結算 +${r.stats.bonusTotal.toLocaleString()}`);
      setText(statComboCell, `最多連續 ×${Math.max(1, r.stats.maxCombo)}`);
      statMb3Cell.classList.toggle('hidden', !r.stats.multiball3Starts);
      setText(statMb3Cell, r.stats.multiball3Starts ? `三球 ${r.stats.multiball3Starts}` : '');
      statWizardCell.classList.toggle('hidden', !r.stats.wizardStarts);
      setText(statWizardCell, r.stats.wizardStarts ? `風暴 +${r.stats.wizardBonus.toLocaleString()}` : '');
      statExtraCell.classList.toggle('hidden', !r.stats.extraBalls);
      setText(statExtraCell, r.stats.extraBalls ? `加球 ${r.stats.extraBalls}` : '');
      setText(overReplayBtn, `再玩一局${touch.active ? '' : '（Enter）'}`);
    }
    if (isOver !== overOpen) {
      overOpen = isOver;
      over.classList.toggle('hidden', !isOver);
      if (isOver) {
        if (paused) setPaused(false);
        overReplayBtn.focus({ preventScroll: true });
      }
    }
  }

  function updateHud() {
    const sim = game.sim;
    const v = sim.ballSpeed();
    const c = sim.counters;
    const ctl = input.controls();
    const bad = c.tunnels + c.penetrations + c.escapes + c.stucks + c.layerHits;
    const st = game.rules.stats;
    const phaseLabel: Record<string, string> = { ready: '待發', lane: '發射道', play: '場上' };
    const phases = sim.balls.map((b) => phaseLabel[b.phase]).join('、') || '—';

    hudSpeedVal.textContent = (v / 100).toFixed(2);
    hudVelRow.textContent = `球速 ${v.toFixed(0)} cm/s　最高 ${sim.maxSpeed.toFixed(0)}　上次發球 ${sim.lastLaunchSpeed.toFixed(0)}`;
    hudBallsPrefix.nodeValue = `場上 ${sim.balls.length} 顆：`;
    hudPhasesBold.textContent = phases;
    hudChargeFill.style.width = `${(sim.charge * 100).toFixed(0)}%`;
    hudLeftBold.className = ctl.left ? 'on' : '';
    hudLeftBold.textContent = ctl.left ? '■' : '□';
    hudRightBold.className = ctl.right ? 'on' : '';
    hudRightBold.textContent = ctl.right ? '■' : '□';
    hudCtlTail.nodeValue = `　按住 ${input.pressedCount}（觸控 ${input.pointerCount}）　失焦清除 ${input.clears}`;
    hudStats1Row.textContent = `搖檯 ${c.nudges}　發球 ${c.launches}　落球 ${c.drains}　彈跳柱 ${st.bumperHits}　目標 ${st.targetHits}`;
    hudStats2Row.textContent = `高架 左 ${st.rampCompletions.left ?? 0} 右 ${st.rampCompletions.right ?? 0}　技巧 ${st.skillShots}　雙球 ${st.multiballStarts}`;
    hudBadRow.className = bad ? 'ng' : 'dim';
    hudBadRow.textContent = `穿牆/穿板 ${c.tunnels}　嵌入 ${c.penetrations}　出界 ${c.escapes}　卡死 ${c.stucks}　上下層 ${c.layerHits}`;
    hudPerfRow.textContent = `${fps.toFixed(0)} fps　Bloom ${view.bloomEnabled ? '開' : '關'}　音效 ${sfx.muted ? '靜音' : sfx.state}　最高分保存 ${prefs.persisted ? '是' : '否'}　未模擬 ${stepper.dropped.toFixed(1)} s`;

    if (batchRunning) {
      hudBatchRow.className = 'batch';
      hudBatchRow.textContent = '高速批次測試執行中…';
    } else if (batch) {
      const fails = batch.runs.filter((r) => !r.passed);
      const t = batch.totals;
      hudBatchRow.className = `batch ${batch.passed ? 'ok' : 'ng'}`;
      const lines: (Node | string)[] = [
        `高速批次：${batch.passed ? '通過' : '失敗'} ${batch.runs.length - fails.length}/${batch.runs.length}` +
          `（發球 ${batch.launchSpeed} cm/s，落球 ${t.drains}，穿透 ${t.tunnels + t.penetrations}，` +
          `出界 ${t.escapes}，卡死 ${t.stucks}，上下層 ${t.layerHits}，${(batch.ms / 1000).toFixed(1)} s）`,
      ];
      for (const f of fails) {
        lines.push(el('br'), `#${f.run}: ${f.violations.map((x) => x.type + ' ' + (x.detail ?? '')).join('; ')}`);
      }
      hudBatchRow.replaceChildren(...lines);
    } else {
      hudBatchRow.className = 'batch hidden';
    }
  }

  function frame(now: number) {
    const rawDelta = (now - last) / 1000;
    const delta = Math.min(rawDelta, cfg.physics.maxFrameDelta);
    last = now;

    for (const a of input.consumeActions()) handle(a);
    if (input.clears !== seenClears) {
      seenClears = input.clears;
      game.sim.cancelCharge();
    }

    if (!paused) {
      const steps = stepper.advance(rawDelta);
      fpsAcc += delta;
      fpsFrames++;
      if (fpsAcc >= 0.5) {
        fps = fpsFrames / fpsAcc;
        // 低幀率（例如手機或沒有 GPU）時自動關掉 Bloom（除非使用者明確指定開啟）
        if (fxMode !== 'high' && prefs.bloom !== true && view.bloomEnabled) {
          lowFpsSeconds = fps < 40 ? lowFpsSeconds + fpsAcc : 0;
          if (lowFpsSeconds >= 2) view.setBloom(false);
        }
        fpsAcc = 0;
        fpsFrames = 0;
      }

      const controls = input.controls();
      const fresh: (GameEvent & { t: number })[] = [];
      for (let i = 0; i < steps; i++) fresh.push(...game.step(controls));
      const ruleEvents = game.takeRuleEvents();
      for (const e of fresh) view.onEvent(e);

      const ballLostThisFrame = ruleEvents.some((e) => e.type === 'ballLost' || e.type === 'gameOver');
      sounds(fresh, ruleEvents);

      if (game.rules.best > prefs.best) {
        if (game.rules.state === 'gameOver' || ballLostThisFrame || now - lastBestSaveAt >= 200) {
          prefs.offerBest(game.rules.best);
          lastBestSaveAt = now;
        }
      }
    }

    view.render(paused ? 0 : delta, paused ? 1 : stepper.alpha);
    updateScore(paused ? 0 : delta);
    if (devPanel && now - lastHudAt >= 100) {
      lastHudAt = now;
      updateHud();
    }
    requestAnimationFrame(frame);
  }

  updateScore(0);
  layout();
  loadingEl?.remove();
  requestAnimationFrame((t) => {
    last = t;
    requestAnimationFrame(frame);
  });
}

main().catch((err) => {
  console.error(err);
  document.getElementById('loading')?.remove();
  const pre = document.createElement('pre');
  pre.className = 'fatal';
  pre.textContent = String(err?.stack ?? err);
  document.body.appendChild(pre);
});
