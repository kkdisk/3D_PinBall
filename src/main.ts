/**
 * 進入點：協調模擬核心、3D 渲染器、輸入系統、UI 模組與固定時間步長主迴圈。
 */
import { Game } from './game/game';
import { InputState } from './input';
import { Sfx } from './platform/audio';
import { LocalPrefs } from './platform/storage';
import { attachTouch } from './platform/touch';
import { TableRenderer } from './render/TableRenderer';
import { FixedStepper } from './sim/fixedStep';
import { initRapier } from './sim/physics';
import type { GameEvent } from './sim/simulation';
import { tableConfig as cfg } from './tableConfig';
import { createActionHandler } from './ui/actionHandler';
import { AudioBridge } from './ui/AudioBridge';
import { BannerQueue } from './ui/BannerQueue';
import { registerDevGlobal } from './ui/devBridge';
import { DevHud } from './ui/DevHud';
import { bindLayoutSync, createContextLostBanner, requireEl } from './ui/dom';
import { ModalUi } from './ui/ModalUi';
import { ScoreboardUi } from './ui/ScoreboardUi';

async function main() {
  await initRapier();
  const params = new URLSearchParams(location.search);
  const devAllowed = import.meta.env.DEV || params.has('dev');
  const game = new Game(cfg);
  const prefs = new LocalPrefs();
  game.rules.best = prefs.best;
  const sfx = new Sfx(prefs.muted, prefs.volume);

  const app = requireEl('app');
  const hudEl = requireEl('hud');
  const scoreEl = requireEl('score');
  const bannerEl = requireEl('banner');
  const toolbar = requireEl('toolbar');
  const btnHelp = requireEl<HTMLButtonElement>('btn-help');
  const btnPause = requireEl<HTMLButtonElement>('btn-pause');
  const muteBtn = requireEl<HTMLButtonElement>('mute');
  const touchLayer = requireEl('touch');
  const touchLaunchBtn = requireEl('touch-launch');
  const loadingEl = document.getElementById('loading');
  const showContextBanner = createContextLostBanner();

  const view = new TableRenderer(app, game, cfg, {
    onContextLost: () => showContextBanner(true),
    onContextRestored: () => showContextBanner(false),
  });
  const input = new InputState(window, document);

  if (prefs.reducedMotion !== null) view.setReducedMotionOverride(prefs.reducedMotion);
  const syncReducedMotionBody = () => document.body.classList.toggle('reduced-motion', view.prefersReducedMotion);
  syncReducedMotionBody();

  let devPanel = devAllowed && params.has('dev');
  game.sim.monitorEnabled = devAllowed || devPanel;
  hudEl.classList.toggle('hidden', !devPanel);

  // 畫質：?fx=low / ?fx=high 優先；否則依本機設定，再依偏好減少動態或低幀率自動關
  const fxMode = params.get('fx');
  if (fxMode === 'low') view.setBloom(false);
  else if (fxMode === 'high') view.setBloom(true);
  else if (prefs.bloom !== null) view.setBloom(prefs.bloom);
  else if (view.prefersReducedMotion) view.setBloom(false);

  let fps = 0;
  let seenClears = 0;
  let touchOn = false;
  let paused = false;
  let bestAtGameStart = game.rules.best;

  const calloutsEl = requireEl('callouts');
  const layout = () => {
    const scoreRect = scoreEl.getBoundingClientRect();
    view.topReservePx = scoreRect.bottom + 4;
    calloutsEl.style.top = `${Math.round(scoreRect.bottom + 8)}px`;
    view.bottomReservePx = touchOn ? 64 : 0;
    view.resize();
  };
  const scheduleLayout = bindLayoutSync(app, scoreEl, calloutsEl, () => view.topReservePx, layout);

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

  const audioBridge = new AudioBridge(sfx, cfg);
  const bannerQueue = new BannerQueue(bannerEl, () => view.prefersReducedMotion);
  const scoreboard = new ScoreboardUi(
    {
      scoreEl,
      calloutsEl,
      readyHintEl: requireEl('ready-hint'),
      chargeGaugeEl: requireEl('charge-gauge'),
      touchEdgeLeft: touchLayer.querySelector<HTMLElement>('.touch-edge.left')!,
      touchEdgeRight: touchLayer.querySelector<HTMLElement>('.touch-edge.right')!,
      touchLaunchBtn,
      launchRingFill: touchLaunchBtn.querySelector<SVGCircleElement>('.ring-fill')!,
    },
    cfg,
  );
  const devHud = new DevHud(hudEl);

  const startGame = () => {
    flushBest();
    game.newGame();
    game.takeRuleEvents();
    audioBridge.reset();
    bestAtGameStart = game.rules.best;
    bannerQueue.clear();
    scoreboard.resetForNewGame();
    sfx.play('start');
  };
  const replay = () => {
    if (game.rules.state === 'gameOver') startGame();
  };
  const setPaused = (next: boolean) => {
    if (paused === next) return;
    paused = next;
    input.suspended = paused;
    if (paused) {
      input.clear();
      game.sim.cancelCharge();
    }
    modals?.setPausedUi(paused);
  };

  function showTouchUi() {
    touchLayer.removeAttribute('aria-hidden');
    for (const node of touchLayer.querySelectorAll<HTMLElement>('.zone, #touch-launch, #touch-nudge')) {
      node.classList.remove('hidden');
    }
  }

  const doNudge = (dir: 'up' | 'left' | 'right') => {
    if (!paused && game.nudge(dir)) sfx.play('nudge');
  };

  let modals: ModalUi | undefined;

  const touch = attachTouch(
    input,
    { surface: touchLayer, launch: touchLaunchBtn, nudge: requireEl('touch-nudge') },
    {
      onGesture: unlockAudio,
      onNudge: () => doNudge('up'),
      onActivate: () => {
        touchOn = true;
        touchLayer.classList.remove('hidden', 'desktop');
        modals?.setHelpOpen(false);
        showTouchUi();
        scheduleLayout();
      },
    },
  );
  touchLayer.classList.remove('hidden');
  if (!touch.active) {
    touchLayer.classList.add('desktop');
    for (const node of touchLayer.querySelectorAll<HTMLElement>('.zone, #touch-launch, #touch-nudge')) {
      node.classList.add('hidden');
    }
  }

  modals = new ModalUi(requireEl('pause'), requireEl('over'), requireEl('help'), btnPause, btnHelp, cfg, touch.active, {
    getVolume: () => sfx.volume,
    getBloom: () => view.bloomEnabled,
    getReducedMotion: () => view.prefersReducedMotion,
    onUnlockAudio: unlockAudio,
    onVolumeChange: (v) => {
      sfx.setVolume(v);
      prefs.setVolume(v);
    },
    onBloomToggle: () => {
      const next = !view.bloomEnabled;
      view.setBloom(next);
      prefs.setBloom(next);
      modals?.syncPauseUi();
    },
    onMotionToggle: () => {
      const next = !view.prefersReducedMotion;
      view.setReducedMotionOverride(next);
      prefs.setReducedMotion(next);
      syncReducedMotionBody();
      modals?.syncPauseUi();
    },
    onResume: () => setPaused(false),
    onRestart: () => {
      setPaused(false);
      startGame();
    },
    onReplay: replay,
  });
  modals.renderHelp(devPanel, devAllowed);

  // 工具列點擊與鍵盤觸發後一律 blur，避免焦點停留導致 Space 誤觸鈕而非發球
  toolbar.addEventListener('pointerdown', (e) => e.stopPropagation());
  muteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    unlockAudio();
    setMuted(!sfx.muted);
    muteBtn.blur();
  });
  btnHelp.addEventListener('click', (e) => {
    e.stopPropagation();
    unlockAudio();
    modals?.setHelpOpen(!modals.isHelpOpen());
    btnHelp.blur();
  });
  btnPause.addEventListener('click', (e) => {
    e.stopPropagation();
    unlockAudio();
    if (game.rules.state !== 'gameOver' || paused) setPaused(!paused);
    if (e.detail > 0) btnPause.blur();
  });

  const refreshHud = () =>
    devHud.update(game, input, {
      fps,
      bloomEnabled: view.bloomEnabled,
      audioLabel: sfx.muted ? '靜音' : sfx.state,
      persisted: prefs.persisted,
      droppedSeconds: stepper.dropped,
    });

  const runBatch = () => devHud.runBatch(refreshHud, () => devPanel);

  let lastHudAt = -Infinity;
  const handle = createActionHandler({
    game,
    cfg,
    view,
    isPaused: () => paused,
    setPaused,
    isDevAllowed: () => devAllowed,
    isDevPanel: () => devPanel,
    toggleDevPanel: () => {
      devPanel = !devPanel;
      game.sim.monitorEnabled = devAllowed || devPanel;
      hudEl.classList.toggle('hidden', !devPanel);
      modals?.renderHelp(devPanel, devAllowed);
      if (devPanel) refreshHud();
    },
    toggleMute: () => setMuted(!sfx.muted),
    toggleHelp: () => modals?.setHelpOpen(!modals.isHelpOpen()),
    isHelpOpen: () => modals?.isHelpOpen() ?? false,
    setHelpOpen: (open) => modals?.setHelpOpen(open),
    startGame,
    replay,
    nudge: doNudge,
    runBatch,
  });

  if (devAllowed) {
    registerDevGlobal({ game, input, cfg, view, sfx, prefs, touch, showTouchUi, action: handle });
  }

  const stepper = new FixedStepper(cfg.physics.fixedDt, cfg.physics.maxSubSteps, cfg.physics.maxFrameDelta);
  let last = performance.now();
  let fpsAcc = 0;
  let fpsFrames = 0;
  let lowFpsSeconds = 0;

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
      audioBridge.playFrame(game.sim, fresh, ruleEvents, (text) => bannerQueue.enqueue(text));

      if (game.rules.best > prefs.best) {
        if (game.rules.state === 'gameOver' || ballLostThisFrame || now - lastBestSaveAt >= 200) {
          prefs.offerBest(game.rules.best);
          lastBestSaveAt = now;
        }
      }
    }

    const activeDt = paused ? 0 : delta;
    view.render(activeDt, paused ? 1 : stepper.alpha);
    bannerQueue.update(activeDt);
    scoreboard.update(activeDt, game, input, touch.active, paused, view.prefersReducedMotion);
    modals?.updateGameOver(game.rules, bestAtGameStart, touch.active, () => {
      if (paused) setPaused(false);
    });
    if (devPanel && now - lastHudAt >= 100) {
      lastHudAt = now;
      refreshHud();
    }
    requestAnimationFrame(frame);
  }

  scoreboard.update(0, game, input, touch.active, paused, view.prefersReducedMotion);
  modals?.updateGameOver(game.rules, bestAtGameStart, touch.active, () => {});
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
