/**
 * 進入點：固定時間步長主迴圈、分數列、結束畫面、音效、本機最高分、觸控，以及開發 HUD（` 鍵或 ?dev 顯示）。
 */
import { Game } from './game/game';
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

const PLAYER_ACTIONS = new Set<DevAction>(['replay', 'nudgeUp', 'nudgeLeft', 'nudgeRight', 'mute', 'help']);

async function main() {
  await initRapier();
  const params = new URLSearchParams(location.search);
  const devAllowed = import.meta.env.DEV || params.has('dev');
  const game = new Game(cfg);
  const prefs = new LocalPrefs();
  game.rules.best = prefs.best;
  const sfx = new Sfx(prefs.muted);

  const app = requireEl('app');
  const hud = requireEl('hud');
  const scoreEl = requireEl('score');
  const over = requireEl('over');
  const help = requireEl('help');
  const muteBtn = requireEl<HTMLButtonElement>('mute');
  const touchLayer = requireEl('touch');
  const touchLaunchBtn = requireEl('touch-launch');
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

  let devPanel = devAllowed && params.has('dev');
  hud.classList.toggle('hidden', !devPanel);

  // 畫質：?fx=low 關 Bloom；?fx=high 一律開；預設在偏好減少動態或低幀率時關閉
  const fxMode = params.get('fx');
  if (fxMode === 'low' || (fxMode !== 'high' && view.prefersReducedMotion)) {
    view.setBloom(false);
  }

  let batch: BatchResult | null = null;
  let batchRunning = false;
  let fps = 0;
  let seenClears = 0;
  let touchOn = false;
  let layoutRaf = 0;

  const layout = () => {
    layoutRaf = 0;
    view.topReservePx = scoreEl.getBoundingClientRect().bottom + 4;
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
      const reserve = scoreEl.getBoundingClientRect().bottom + 4;
      // 分數列高度變化很大時（提示出現／消失）不重新取景，只在明顯變高時調整，避免畫面跳動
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
  muteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    unlockAudio();
    setMuted(!sfx.muted);
    if (e.detail > 0) muteBtn.blur();
  });
  muteBtn.addEventListener('pointerdown', (e) => e.stopPropagation());

  function showTouchUi() {
    touchLayer.removeAttribute('aria-hidden');
    for (const node of touchLayer.querySelectorAll<HTMLElement>('.zone, #touch-launch, #touch-nudge')) {
      node.classList.remove('hidden');
    }
  }

  const doNudge = (dir: 'up' | 'left' | 'right') => {
    if (game.nudge(dir)) sfx.play('nudge');
  };

  const touch = attachTouch(
    input,
    { surface: touchLayer, launch: touchLaunchBtn, nudge: touchNudgeBtn },
    {
      onGesture: unlockAudio,
      onNudge: () => doNudge('up'),
      onActivate: () => {
        touchOn = true;
        touchLayer.classList.remove('hidden');
        help.classList.add('hidden');
        showTouchUi();
        scheduleLayout();
      },
    },
  );
  // 桌機也要讓滑鼠點畫面能操作擋板（觸控層一直存在，只是提示圖示在手機才顯示）
  touchLayer.classList.remove('hidden');
  if (!touch.active) touchLayer.classList.add('desktop');
  for (const node of touchLayer.querySelectorAll<HTMLElement>('.zone, #touch-launch, #touch-nudge')) {
    node.classList.toggle('hidden', !touch.active);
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
  const startGame = () => {
    flushBest();
    game.newGame();
    bestAtGameStart = game.rules.best;
    sfx.play('start');
  };
  const replay = () => {
    if (game.rules.state === 'gameOver') startGame();
  };

  // ---- 持續性 DOM 骨架（避免每幀 innerHTML 重建）----
  const [skLo, skHi] = cfg.skillShot.speedHint;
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
    kbd('M'),
    ' 靜音　',
    kbd('H'),
    ' 隱藏說明　',
    kbd('Enter'),
    ' 再玩一局',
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
  const lockLitEl = el('b', 'locklit hidden', ['亮']);
  const scoreLockSpan = el('span', undefined, ['鎖 ', ...lockLampEls, lockLitEl]);
  const scoreMbSpan = el('span', 'mb hidden');
  const scoreBestSpan = el('span', 'best');
  const scoreRowEl = el('div', 'row', [scoreBallSpan, scoreLightSpan, scoreLockSpan, scoreMbSpan, scoreBestSpan]);

  const statusWizardSpan = el('span', 'wizard hidden');
  const statusTiltSpan = el('span', 'tilt hidden');
  const statusMissionLabel = document.createTextNode('');
  const statusMissionProgress = el('b');
  const statusMissionSpan = el('span', 'mission', [statusMissionLabel, statusMissionProgress]);
  const statusBonusSpan = el('span', 'bx');
  const statusSaveSpan = el('span', 'save hidden');
  const statusWarnSpan = el('span', 'warn hidden');
  const statusComboSpan = el('span', 'combo hidden');
  const scoreStatusEl = el('div', 'row status', [
    statusWizardSpan,
    statusTiltSpan,
    statusMissionSpan,
    statusBonusSpan,
    statusSaveSpan,
    statusWarnSpan,
    statusComboSpan,
  ]);
  const scoreHintEl = el('div', 'hint hidden');
  const popupSlots = [el('div', 'hidden'), el('div', 'hidden')];
  const scorePopupsEl = el('div', 'popups', popupSlots);
  scoreEl.replaceChildren(scorePtsEl, scoreRowEl, scoreStatusEl, scoreHintEl, scorePopupsEl);

  // #over 骨架
  const overTitleEl = el('div', 'title', ['GAME OVER']);
  overTitleEl.id = 'over-title';
  const overPtsEl = el('div', 'pts');
  const overRecordEl = el('div', 'record hidden', ['新紀錄！']);
  const overBestEl = el('div', 'dim');
  const overSummaryEl = el('div', 'summary');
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
    if (a === 'devPanel') {
      if (!devAllowed) return;
      devPanel = !devPanel;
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
        help.classList.toggle('hidden');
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
  let prevBallsLost = 0;
  let prevMbStarts = 0;
  let prevState = game.rules.state;
  // M3：用統計數字的變化觸發音效（規則層不碰音效）
  const prevM3 = { missions: 0, extra: 0, saves: 0, warns: 0, tilts: 0, combo: 0, locks: 0, mb3: 0, wizards: 0, wizardBonus: 0 };

  function sounds(newEvents: typeof game.history) {
    const sim = game.sim;
    for (let i = 0; i < 2; i++) {
      if (sim.flipperPressed[i] && !prevPressed[i]) sfx.play('flipper');
      prevPressed[i] = sim.flipperPressed[i];
    }
    for (const e of newEvents) {
      switch (e.type) {
        case 'bumper':
          sfx.play('bumper');
          break;
        case 'target':
          sfx.play('target', e.impact / 150);
          break;
        case 'rampEnter':
          sfx.play('rampEnter');
          break;
        case 'ramp':
          sfx.play('ramp');
          break;
        case 'skillShot':
          sfx.play('skill');
          break;
        case 'launch':
          sfx.play('launch', e.speed / cfg.plunger.maxSpeed);
          break;
        case 'drain':
          sfx.play('drain');
          break;
        case 'spinner':
          sfx.play('spinner', e.spins / 8);
          break;
      }
    }
    const st = game.rules.stats;
    if (st.multiballStarts > prevMbStarts) sfx.play('multiball');
    if (st.ballsLost > prevBallsLost && game.rules.state === 'playing') sfx.play('ballLost');
    if (game.rules.state === 'gameOver' && prevState !== 'gameOver') sfx.play('gameOver');
    const r = game.rules;
    if (r.combo >= 2 && r.combo > prevM3.combo) sfx.play('combo', 1 + 0.15 * (r.combo - 2));
    if (st.missionsCompleted > prevM3.missions) sfx.play('mission');
    if (st.extraBalls > prevM3.extra) sfx.play('extraBall');
    if (st.ballSaves > prevM3.saves) sfx.play('ballSave');
    if (st.tiltWarnings > prevM3.warns) sfx.play('tiltWarn');
    if (st.tilts > prevM3.tilts) sfx.play('tilt');
    if (st.multiball3Starts > prevM3.mb3) sfx.play('multiball3');
    else if (st.locks > prevM3.locks) sfx.play('lock');
    if (st.wizardStarts > prevM3.wizards) sfx.play('wizardStart');
    if (st.wizardBonus > prevM3.wizardBonus) sfx.play('wizardEnd');
    prevM3.locks = st.locks;
    prevM3.mb3 = st.multiball3Starts;
    prevM3.wizards = st.wizardStarts;
    prevM3.wizardBonus = st.wizardBonus;
    prevM3.missions = st.missionsCompleted;
    prevM3.extra = st.extraBalls;
    prevM3.saves = st.ballSaves;
    prevM3.warns = st.tiltWarnings;
    prevM3.tilts = st.tilts;
    prevM3.combo = r.combo;
    prevMbStarts = st.multiballStarts;
    prevBallsLost = st.ballsLost;
    prevState = game.rules.state;
  }

  let overOpen = false;
  function updateScore() {
    const r = game.rules;
    const sim = game.sim;

    scorePtsEl.textContent = r.score.toLocaleString();
    scoreBallSpan.textContent = `球 ${Math.min(r.ball, r.totalBalls)}/${r.totalBalls}`;
    for (let i = 0; i < lightLampEls.length; i++) {
      lightLampEls[i].classList.toggle('lit', !!r.lights[i]);
    }
    for (let i = 0; i < lockLampEls.length; i++) {
      lockLampEls[i].classList.toggle('lit', i < r.locked);
    }
    lockLitEl.classList.toggle('hidden', !r.lockLit);
    lockLitEl.textContent = r.lockLit ? '亮' : '';

    scoreMbSpan.classList.toggle('hidden', !r.multiball);
    if (r.multiball) {
      const mbx = r.multiballX(game);
      scoreMbSpan.textContent = `${r.multiballBalls === 3 ? '三球' : '雙球'} ×${mbx}`;
    } else {
      scoreMbSpan.textContent = '';
    }
    scoreBestSpan.textContent = `最高 ${r.best.toLocaleString()}`;

    const playing = r.state === 'playing';
    scoreStatusEl.classList.toggle('hidden', !playing);
    if (playing) {
      const wiz = r.wizardActive;
      const tilt = !wiz && r.tilted;
      const normal = !wiz && !tilt;
      statusWizardSpan.classList.toggle('hidden', !wiz);
      statusWizardSpan.textContent = wiz
        ? `${cfg.rules.wizard.label} ×${cfg.rules.wizard.multiplier}　${Math.ceil(r.wizardRemaining)}s　+${r.wizardScore.toLocaleString()}`
        : '';
      statusTiltSpan.classList.toggle('hidden', !tilt);
      statusTiltSpan.textContent = tilt ? 'TILT 傾斜 — 擋板鎖住，等球落下' : '';
      statusMissionSpan.classList.toggle('hidden', !normal);
      statusBonusSpan.classList.toggle('hidden', !normal);
      statusSaveSpan.classList.toggle('hidden', !normal || !r.saveActive);
      statusWarnSpan.classList.toggle('hidden', !normal || r.tiltWarnings <= 0);
      statusComboSpan.classList.toggle('hidden', !normal || r.combo < 2);
      if (normal) {
        const m = r.mission;
        statusMissionLabel.nodeValue = `任務 ${m.label} `;
        statusMissionProgress.textContent = `${m.progress}/${m.n}`;
        statusBonusSpan.textContent = `結算 ×${r.bonusX}`;
        statusSaveSpan.textContent = r.saveActive ? `保護 ${Math.ceil(r.saveRemaining)}s` : '';
        statusWarnSpan.textContent = r.tiltWarnings > 0 ? `警告 ${r.tiltWarnings}/${cfg.rules.tilt.warnings}` : '';
        statusComboSpan.textContent = r.combo >= 2 ? `連續 ×${r.combo}` : '';
      } else {
        statusMissionLabel.nodeValue = '';
        statusMissionProgress.textContent = '';
        statusBonusSpan.textContent = '';
        statusSaveSpan.textContent = '';
        statusWarnSpan.textContent = '';
        statusComboSpan.textContent = '';
      }
    }

    const ready = playing && !!sim.readyBall && sim.balls.length === 1;
    scoreHintEl.classList.toggle('hidden', !ready);
    scoreHintEl.textContent = ready ? (touch.active ? '按住「發球」蓄力，放開發射' : '按住空白鍵蓄力，放開發射') : '';

    const pops = r.popups.slice(-2);
    for (let i = 0; i < popupSlots.length; i++) {
      const p = pops[i];
      const slot = popupSlots[i];
      slot.classList.toggle('hidden', !p);
      slot.textContent = p ? `${p.text}${p.points ? ` +${p.points.toLocaleString()}` : ''}` : '';
    }

    const isOver = r.state === 'gameOver';
    if (isOver) {
      const record = r.score > 0 && r.score >= r.best && r.score > bestAtGameStart;
      overPtsEl.textContent = r.score.toLocaleString();
      overRecordEl.classList.toggle('hidden', !record);
      overRecordEl.textContent = record ? '新紀錄！' : '';
      overBestEl.textContent = `最高分 ${r.best.toLocaleString()}`;
      overSummaryEl.textContent =
        `任務 ${r.stats.missionsCompleted}　結算 +${r.stats.bonusTotal.toLocaleString()}` +
        `${r.stats.multiball3Starts ? '　三球 ' + r.stats.multiball3Starts : ''}` +
        `${r.stats.wizardStarts ? '　風暴 +' + r.stats.wizardBonus.toLocaleString() : ''}` +
        `　最多連續 ×${Math.max(1, r.stats.maxCombo)}` +
        `${r.stats.extraBalls ? '　加球 ' + r.stats.extraBalls : ''}`;
      overReplayBtn.textContent = `再玩一局${touch.active ? '' : '（Enter）'}`;
    }
    if (isOver !== overOpen) {
      overOpen = isOver;
      over.classList.toggle('hidden', !isOver);
      if (isOver) overReplayBtn.focus({ preventScroll: true });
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
    const delta = Math.min((now - last) / 1000, cfg.physics.maxFrameDelta);
    const steps = stepper.advance((now - last) / 1000);
    last = now;
    fpsAcc += delta;
    fpsFrames++;
    if (fpsAcc >= 0.5) {
      fps = fpsFrames / fpsAcc;
      // 低幀率（例如手機或沒有 GPU）時自動關掉 Bloom
      if (fxMode !== 'high' && view.bloomEnabled) {
        lowFpsSeconds = fps < 40 ? lowFpsSeconds + fpsAcc : 0;
        if (lowFpsSeconds >= 2) view.setBloom(false);
      }
      fpsAcc = 0;
      fpsFrames = 0;
    }

    for (const a of input.consumeActions()) handle(a);
    if (input.clears !== seenClears) {
      seenClears = input.clears;
      game.sim.cancelCharge();
    }

    const controls = input.controls();
    const fresh: (GameEvent & { t: number })[] = [];
    for (let i = 0; i < steps; i++) fresh.push(...game.step(controls));
    for (const e of fresh) view.onEvent(e);

    const ballLostThisFrame = game.rules.stats.ballsLost > prevBallsLost;
    sounds(fresh);

    if (game.rules.best > prefs.best) {
      if (game.rules.state === 'gameOver' || ballLostThisFrame || now - lastBestSaveAt >= 200) {
        prefs.offerBest(game.rules.best);
        lastBestSaveAt = now;
      }
    }

    view.render(delta);
    updateScore();
    if (devPanel && now - lastHudAt >= 100) {
      lastHudAt = now;
      updateHud();
    }
    requestAnimationFrame(frame);
  }

  updateScore();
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
