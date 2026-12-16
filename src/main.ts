/**
 * 進入點：協調模擬核心、3D 渲染器、輸入系統、UI 模組與固定時間步長主迴圈。
 */
import { ACHIEVEMENTS, evaluateAchievements } from './game/achievements';
import { Game } from './game/game';
import { InputState } from './input';
import { Sfx, type AmbienceIntensity } from './platform/audio';
import { Haptics } from './platform/haptics';
import { LocalPrefs } from './platform/storage';
import { attachTouch } from './platform/touch';
import { TableRenderer } from './render/TableRenderer';
import { FixedStepper } from './sim/fixedStep';
import { initRapier } from './sim/physics';
import type { GameEvent } from './sim/simulation';
import { DIFFICULTIES, getTableConfig, parseDifficulty, type Difficulty, type TableConfig, type TablePreset } from './tableConfig';
import { createActionHandler } from './ui/actionHandler';
import type { ArcadeAchievementView, GameOverReportData } from './ui/ArcadePanels';
import { AudioBridge } from './ui/AudioBridge';
import { BannerQueue } from './ui/BannerQueue';
import { registerDevGlobal } from './ui/devBridge';
import { DevHud } from './ui/DevHud';
import { bindLayoutSync, createContextLostBanner, requireEl } from './ui/dom';
import { FloatingScoreUi, type FloatScoreTone } from './ui/FloatingScoreUi';
import { ModalUi } from './ui/ModalUi';
import { ScoreboardUi } from './ui/ScoreboardUi';

async function main() {
  await initRapier();
  const params = new URLSearchParams(location.search);
  const devAllowed = import.meta.env.DEV || params.has('dev');
  const prefs = new LocalPrefs();
  const qTable = params.get('table');
  let currentPreset: TablePreset = qTable === 'classic' || qTable === 'modern' ? qTable : prefs.tablePreset;
  let currentDifficulty: Difficulty = parseDifficulty(params.get('difficulty')) ?? prefs.difficulty;
  let cfg: TableConfig = getTableConfig(currentPreset, currentDifficulty);
  let game = new Game(cfg);
  game.rules.best = prefs.bestFor(currentPreset, currentDifficulty);
  const sfx = new Sfx(prefs.muted, prefs.volume, prefs.bgmVolume);
  const haptics = new Haptics(prefs.haptics);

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
  const fxMode = params.get('fx');

  const buildRenderer = (targetGame: Game, targetCfg: TableConfig): TableRenderer => {
    const r = new TableRenderer(app, targetGame, targetCfg, {
      onContextLost: () => showContextBanner(true),
      onContextRestored: () => showContextBanner(false),
    });
    if (prefs.reducedMotion !== null) r.setReducedMotionOverride(prefs.reducedMotion);
    if (fxMode === 'low') r.setBloom(false);
    else if (fxMode === 'high') r.setBloom(true);
    else if (prefs.bloom !== null) r.setBloom(prefs.bloom);
    else if (r.prefersReducedMotion) r.setBloom(false);
    return r;
  };

  let view = buildRenderer(game, cfg);
  const input = new InputState(window, document);

  const syncReducedMotionBody = () => document.body.classList.toggle('reduced-motion', view.prefersReducedMotion);
  syncReducedMotionBody();

  let devPanel = devAllowed && params.has('dev');
  game.sim.monitorEnabled = devAllowed || devPanel;
  hudEl.classList.toggle('hidden', !devPanel);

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
    if (game.rules.best > prefs.bestFor(currentPreset, currentDifficulty)) {
      prefs.offerBestFor(currentPreset, game.rules.best, currentDifficulty);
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

  const audioBridge = new AudioBridge(sfx, cfg, haptics);
  const bannerQueue = new BannerQueue(bannerEl, () => view.prefersReducedMotion);
  const floatingScores = new FloatingScoreUi(requireEl('floating-scores'));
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
    floatingScores.clear();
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
    if (!paused && game.nudge(dir)) {
      sfx.play('nudge');
      haptics.pulse('nudge');
    }
  };

  let modals: ModalUi | undefined;

  const applyMode = (nextPreset: TablePreset, nextDifficulty: Difficulty) => {
    if (nextPreset === currentPreset && nextDifficulty === currentDifficulty) return;
    flushBest();
    input.clear();
    bannerQueue.clear();
    floatingScores.clear();
    audioBridge.reset();
    view.dispose();
    game.dispose();

    currentPreset = nextPreset;
    currentDifficulty = nextDifficulty;
    prefs.setTablePreset(nextPreset);
    prefs.setDifficulty(nextDifficulty);
    cfg = getTableConfig(nextPreset, nextDifficulty);
    game = new Game(cfg);
    game.rules.best = prefs.bestFor(currentPreset, currentDifficulty);
    game.sim.monitorEnabled = devAllowed || devPanel;
    view = buildRenderer(game, cfg);

    audioBridge.setConfig(cfg);
    scoreboard.setConfig(cfg);
    scoreboard.resetForNewGame();
    modals?.setConfig(cfg);
    modals?.renderHelp(devPanel, devAllowed);
    modals?.syncPauseUi();
    bestAtGameStart = game.rules.best;
    layout();
    sfx.play('start');
  };
  const switchTable = (nextPreset: TablePreset) => applyMode(nextPreset, currentDifficulty);
  const switchDifficulty = (nextDifficulty: Difficulty) => applyMode(currentPreset, nextDifficulty);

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

  const getModeLabel = () => `${currentPreset === 'modern' ? '進化版 v0.9' : '經典版 v0.8'} · ${DIFFICULTIES[currentDifficulty].label}`;
  const buildAchievementsView = (ids?: ReadonlySet<string>): ArcadeAchievementView[] => {
    const unlockedSet = ids ?? new Set(prefs.unlockedAchievements);
    return ACHIEVEMENTS.map((def) => ({
      id: def.id,
      title: def.title,
      desc: def.desc,
      icon: def.icon,
      unlocked: unlockedSet.has(def.id),
    }));
  };

  modals = new ModalUi(requireEl('pause'), requireEl('over'), requireEl('help'), btnPause, btnHelp, cfg, touch.active, {
    getPreset: () => currentPreset,
    getDifficulty: () => currentDifficulty,
    getModeLabel,
    getVolume: () => sfx.volume,
    getBgmVolume: () => sfx.bgmVolume,
    getHaptics: () => haptics.enabled,
    getBloom: () => view.bloomEnabled,
    getReducedMotion: () => view.prefersReducedMotion,
    getPauseArcadeData: () => ({
      entries: prefs.leaderboardFor(currentPreset, currentDifficulty),
      achievements: buildAchievementsView(),
    }),
    onUnlockAudio: unlockAudio,
    onPresetChange: (preset) => {
      switchTable(preset);
      setPaused(false);
    },
    onSelectDifficulty: (difficulty) => {
      switchDifficulty(difficulty);
      setPaused(false);
    },
    onVolumeChange: (v) => {
      sfx.setVolume(v);
      prefs.setVolume(v);
    },
    onBgmVolumeChange: (v) => {
      sfx.setBgmVolume(v);
      prefs.setBgmVolume(v);
    },
    onHapticsToggle: () => {
      const next = !haptics.enabled;
      haptics.enabled = next;
      prefs.setHaptics(next);
      modals?.syncPauseUi();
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
    onGameOverReport: (r): GameOverReportData => {
      const reportPreset = currentPreset;
      const reportDifficulty = currentDifficulty;
      const earnedIds = evaluateAchievements(r.score, r.stats);
      const newlyUnlockedIds = new Set(prefs.unlockAchievements(earnedIds));
      const newlyUnlocked = ACHIEVEMENTS.filter((def) => newlyUnlockedIds.has(def.id)).map((def) => ({
        id: def.id,
        title: def.title,
        desc: def.desc,
        icon: def.icon,
        unlocked: true,
      }));
      const { rank, entries } = prefs.submitLeaderboard(reportPreset, reportDifficulty, {
        initials: prefs.lastInitials,
        score: r.score,
        date: new Date().toISOString().slice(0, 10),
        maxCombo: Math.max(1, r.stats.maxCombo),
        missions: r.stats.missionsCompleted,
        playSeconds: r.stats.playSeconds,
      });
      r.best = Math.max(r.best, prefs.bestFor(reportPreset, reportDifficulty));
      return {
        modeLabel: getModeLabel(),
        playSeconds: r.stats.playSeconds,
        savesCount: r.stats.ballSaves + r.stats.kickbacks,
        multiballTotal: r.stats.multiballStarts + r.stats.multiball3Starts,
        rank,
        entries,
        defaultInitials: prefs.lastInitials,
        newlyUnlocked,
        onSaveInitials: (rawInitials) => prefs.updateLeaderboardInitials(reportPreset, reportDifficulty, rank, rawInitials),
      };
    },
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

  const runBatch = () =>
    devHud.runBatch(
      refreshHud,
      () => devPanel,
      () => cfg,
    );

  let lastHudAt = -Infinity;
  const handle = createActionHandler({
    get game() {
      return game;
    },
    get cfg() {
      return cfg;
    },
    get view() {
      return view;
    },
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
    registerDevGlobal({
      get game() {
        return game;
      },
      input,
      get cfg() {
        return cfg;
      },
      get view() {
        return view;
      },
      sfx,
      prefs,
      touch,
      showTouchUi,
      action: handle,
      switchTable,
      switchDifficulty,
    });
  }

  const spawnFloatingForEvent = (e: GameEvent, points: number, prefix = '') => {
    const g = game.sim.geom;
    const emitAt = (wx: number, wy: number, wz: number, tone: FloatScoreTone, yOffset = 0) => {
      const p = view.projectToScreen(wx, wy + yOffset, wz);
      const label = prefix ? `${prefix} +${points.toLocaleString()}` : `+${points.toLocaleString()}`;
      if (p.visible) floatingScores.spawn(p.x, p.y, label, tone, view.prefersReducedMotion);
    };
    switch (e.type) {
      case 'bumper': {
        const bp = g.bumpers[e.index];
        if (bp) emitAt(bp.x, bp.height + 1.5, bp.z, 'cyan');
        break;
      }
      case 'target': {
        const t = g.targets[e.index];
        if (t) emitAt(t.x, t.height + 1.2, t.z, 'amber', prefix ? 1.4 : 0);
        break;
      }
      case 'slingshot': {
        const sl = g.slingshots[e.index];
        if (sl) {
          emitAt((sl.kickA[0] + sl.kickB[0]) / 2, sl.height + 1, (sl.kickA[1] + sl.kickB[1]) / 2, 'magenta');
        }
        break;
      }
      case 'rollover': {
        const ro = g.rollovers[e.index];
        if (ro) emitAt(ro.cx, 1.5, ro.z, 'amber');
        break;
      }
      case 'ramp': {
        const r = g.ramps.find((x) => x.id === e.ramp);
        const ex = r?.samples[r.exit.index];
        if (ex) emitAt(ex.x, ex.y + 2, ex.z, prefix ? 'amber' : 'cyan', prefix ? 1.8 : 0);
        break;
      }
      case 'skillShot': {
        const sg = g.skillGate;
        emitAt((sg.a[0] + sg.b[0]) / 2, 2.2, (sg.a[1] + sg.b[1]) / 2, 'green');
        break;
      }
      case 'spinner': {
        const sp = cfg.spinner;
        emitAt((sp.x0 + sp.x1) / 2, 2.5, sp.z, 'green');
        break;
      }
      case 'kickback': {
        const kb = g.kickbacks[e.index];
        if (kb) {
          const p = view.projectToScreen(kb.cx, 1.8, kb.z);
          if (p.visible) {
            floatingScores.spawn(p.x, p.y, `SAVE +${points.toLocaleString()}`, 'green', view.prefersReducedMotion);
          }
        }
        break;
      }
    }
  };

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
      for (const e of fresh) {
        view.onEvent(e);
      }
      for (const event of ruleEvents) {
        if (event.type === 'score') spawnFloatingForEvent(event.source, event.points);
        else if (event.type === 'jackpot') {
          const prefix = event.tier === 3 ? 'SUPER' : event.tier === 2 ? 'DOUBLE' : 'JACKPOT';
          spawnFloatingForEvent(event.source, event.points, prefix);
        }
      }

      const ballLostThisFrame = ruleEvents.some((e) => e.type === 'ballLost' || e.type === 'gameOver');
      audioBridge.playFrame(game.sim, fresh, ruleEvents, (text) => bannerQueue.enqueue(text));

      if (game.rules.best > prefs.bestFor(currentPreset, currentDifficulty)) {
        if (game.rules.state === 'gameOver' || ballLostThisFrame || now - lastBestSaveAt >= 200) {
          prefs.offerBestFor(currentPreset, game.rules.best, currentDifficulty);
          lastBestSaveAt = now;
        }
      }
    }

    // 自適應 Synthwave BGM 與鋼珠滾動底噪
    let maxRollSpeed = 0;
    if (!paused && game.rules.state === 'playing') {
      for (const b of game.sim.balls) {
        if (b.phase !== 'play') continue;
        const p = b.body.translation();
        if (p.y > 3.2) continue;
        const v = b.body.linvel();
        const spd = Math.hypot(v.x, v.z);
        if (spd > maxRollSpeed) maxRollSpeed = spd;
      }
    }
    const intensity: AmbienceIntensity = game.rules.wizardActive ? 'wizard' : game.rules.multiball ? 'multiball' : 'normal';
    sfx.updateAmbience(delta, {
      active: !paused && game.rules.state === 'playing',
      intensity,
      ballSpeed: maxRollSpeed,
    });

    const activeDt = paused ? 0 : delta;
    view.render(activeDt, paused ? 1 : stepper.alpha);
    bannerQueue.update(activeDt);
    floatingScores.update(activeDt);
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
