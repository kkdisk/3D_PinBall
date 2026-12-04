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
import { runHighSpeedBatch, type BatchResult } from './sim/highSpeedBatch';
import { initRapier } from './sim/physics';
import { tableConfig as cfg } from './tableConfig';

async function main() {
  await initRapier();
  const params = new URLSearchParams(location.search);
  const game = new Game(cfg);
  const prefs = new LocalPrefs();
  game.rules.best = prefs.best;
  const sfx = new Sfx(prefs.muted);

  const $ = (id: string) => document.getElementById(id)!;
  const app = $('app');
  const hud = $('hud');
  const scoreEl = $('score');
  const over = $('over');
  const help = $('help');
  const muteBtn = $('mute');
  const touchLayer = $('touch');
  const view = new TableRenderer(app, game, cfg);
  const input = new InputState(window, document);

  let devPanel = params.has('dev');
  hud.classList.toggle('hidden', !devPanel);
  // 畫質：?fx=low 關 Bloom；?fx=high 一律開；預設依實際幀率自動關
  const fxMode = params.get('fx');
  if (fxMode === 'low') view.setBloom(false);

  let batch: BatchResult | null = null;
  let batchRunning = false;
  let fps = 0;
  let seenClears = 0;

  let touchOn = false;
  const touchActive = () => touchOn;
  const layout = () => {
    view.topReservePx = scoreEl.getBoundingClientRect().bottom + 4;
    // 手機：底部留給搖檯鈕與擋板提示；發球鍵在右下，與發射道錯開
    view.bottomReservePx = touchActive() ? 64 : 0;
    view.resize();
  };
  window.addEventListener('resize', layout);
  window.addEventListener('orientationchange', () => setTimeout(layout, 200));

  // 音效需要使用者手勢才能啟動
  const unlockAudio = () => sfx.unlock();
  window.addEventListener('keydown', unlockAudio, true);
  window.addEventListener('pointerdown', unlockAudio, true);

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
    sfx.unlock();
    setMuted(!sfx.muted);
    muteBtn.blur();
  });
  muteBtn.addEventListener('pointerdown', (e) => e.stopPropagation());

  function showTouchUi() {
    for (const el of touchLayer.querySelectorAll<HTMLElement>('.zone, #touch-launch, #touch-nudge')) el.classList.remove('hidden');
  }

  const doNudge = (dir: 'up' | 'left' | 'right') => {
    if (game.nudge(dir)) sfx.play('nudge');
  };

  const touch = attachTouch(
    input,
    { surface: touchLayer, launch: $('touch-launch'), nudge: $('touch-nudge') },
    {
      onGesture: () => sfx.unlock(),
      onNudge: () => doNudge('up'),
      onActivate: () => {
        touchOn = true;
        touchLayer.classList.remove('hidden');
        help.classList.add('hidden');
        showTouchUi();
        setTimeout(layout, 0);
      },
    },
  );
  // 桌機也要讓滑鼠點畫面能操作擋板（觸控層一直存在，只是提示圖示在手機才顯示）
  touchLayer.classList.remove('hidden');
  if (!touch.active) touchLayer.classList.add('desktop');
  for (const el of touchLayer.querySelectorAll<HTMLElement>('.zone, #touch-launch, #touch-nudge')) el.classList.toggle('hidden', !touch.active);


  const runBatch = () => {
    if (batchRunning) return;
    batchRunning = true;
    batch = null;
    setTimeout(() => {
      batch = runHighSpeedBatch();
      batchRunning = false;
      console.info('[high-speed batch]', batch);
      (window as unknown as { __lastBatch: BatchResult }).__lastBatch = batch;
    }, 30);
  };

  let bestAtGameStart = game.rules.best;
  const startGame = () => {
    game.newGame();
    bestAtGameStart = game.rules.best;
    sfx.play('start');
  };
  const replay = () => {
    if (game.rules.state === 'gameOver') startGame();
  };

  const handle = (a: DevAction) => {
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
      case 'devPanel':
        devPanel = !devPanel;
        hud.classList.toggle('hidden', !devPanel);
        renderHelp();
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

  over.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) replay();
  });

  // 測試／自動化用的掛勾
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
      runBatch: () => runHighSpeedBatch(),
      action: handle,
    },
  });

  const [skLo, skHi] = cfg.skillShot.speedHint;
  function renderHelp() {
    help.innerHTML = `
      <b style="color:var(--cyan)">GRAVITY STATION</b> 重力航站<br>
      <kbd>←</kbd>/<kbd>Z</kbd> 左擋板　<kbd>→</kbd>/<kbd>/</kbd> 右擋板<br>
      <kbd>空白鍵</kbd> 按住蓄力、放開發球<br>
      <span class="dim">技巧路線：適中力道（約 ${skLo}–${skHi} cm/s）</span><br>
      <span class="dim">轉輪轉滿 → 打左環形高架鎖球；鎖 2 顆 → 三球</span><br>
      <kbd>↑</kbd> 搖檯　<kbd>A</kbd>/<kbd>D</kbd> 往左／右搖 <span class="dim">（太頻繁會傾斜）</span><br>
      <kbd>M</kbd> 靜音　<kbd>H</kbd> 隱藏說明　<kbd>Enter</kbd> 再玩一局
      ${
        devPanel
          ? `<div class="batch"><span class="dim">開發：</span><kbd>R</kbd> 重設球 <kbd>N</kbd> 新局
             <kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> 固定發球 <kbd>T</kbd> 高速球<br>
             <kbd>4</kbd>/<kbd>5</kbd> 高架測試球 <kbd>6</kbd>/<kbd>7</kbd> 內回球道送球 <kbd>L</kbd> 三燈全亮<br>
             <kbd>K</kbd> 鎖球燈亮 <kbd>G</kbd> 重力風暴<br>
             <kbd>B</kbd> 高速批次 <kbd>C</kbd> 碰撞體 <kbd>\`</kbd> 開發面板</div>`
          : `<br><span class="dim"><kbd>\`</kbd> 開發面板</span>`
      }`;
  }
  renderHelp();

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
    const h0 = game.history.length;
    for (let i = 0; i < steps; i++) game.step(controls);
    const fresh = game.history.slice(h0);
    for (const e of fresh) view.onEvent(e);
    sounds(fresh);
    if (game.rules.best > prefs.best) prefs.offerBest(game.rules.best);

    view.render(delta);
    updateScore();
    if (devPanel) updateHud();
    requestAnimationFrame(frame);
  }

  let lastScoreHtml = '';
  let lastOver = '';
  function updateScore() {
    const r = game.rules;
    const sim = game.sim;
    const lamps = r.lights.map((l) => `<span class="lamp ${l ? 'lit' : ''}"></span>`).join('');
    const mbx = r.multiballX(game);
    const mb = r.multiball ? `<span class="mb">${r.multiballBalls === 3 ? '三球' : '雙球'} ×${mbx}</span>` : '';
    const L = cfg.rules.lock;
    const lockLamps = Array.from({ length: L.locksForMultiball }, (_, i) => `<span class="lamp lock ${i < r.locked ? 'lit' : ''}"></span>`).join('');
    const lock = `<span>鎖 ${lockLamps}${r.lockLit ? '<b class="locklit">亮</b>' : ''}</span>`;
    const pops = r.popups
      .slice(-2)
      .map((p) => `<div>${p.text}${p.points ? ` +${p.points.toLocaleString()}` : ''}</div>`)
      .join('');
    const ready = r.state === 'playing' && sim.readyBall && sim.balls.length === 1;
    const hint = ready ? `<div class="hint">${touch.active ? '按住「發球」蓄力，放開發射' : '按住空白鍵蓄力，放開發射'}</div>` : '';
    const html = `
      <div class="pts">${r.score.toLocaleString()}</div>
      <div class="row"><span>球 ${Math.min(r.ball, r.totalBalls)}/${r.totalBalls}</span><span>燈 ${lamps}</span>${lock}${mb}<span class="best">最高 ${r.best.toLocaleString()}</span></div>
      ${statusRow()}
      ${hint}<div class="popups">${pops}</div>`;
    if (html !== lastScoreHtml) {
      scoreEl.innerHTML = html;
      lastScoreHtml = html;
      const reserve = scoreEl.getBoundingClientRect().bottom + 4;
      // 分數列高度變化很大時（提示出現／消失）不重新取景，只在明顯變高時調整，避免畫面跳動
      if (Math.abs(reserve - view.topReservePx) > 40) layout();
    }
    const record = r.score > 0 && r.score >= r.best && r.score > bestAtGameStart;
    const overHtml =
      r.state === 'gameOver'
        ? `<div class="card"><div class="title">GAME OVER</div><div class="pts">${r.score.toLocaleString()}</div>
           ${record ? '<div class="record">新紀錄！</div>' : ''}
           <div class="dim">最高分 ${r.best.toLocaleString()}</div>
           <div class="summary">任務 ${r.stats.missionsCompleted}　結算 +${r.stats.bonusTotal.toLocaleString()}${r.stats.multiball3Starts ? '　三球 ' + r.stats.multiball3Starts : ''}${r.stats.wizardStarts ? '　風暴 +' + r.stats.wizardBonus.toLocaleString() : ''}　最多連續 ×${Math.max(1, r.stats.maxCombo)}${r.stats.extraBalls ? '　加球 ' + r.stats.extraBalls : ''}</div>
           <button type="button">再玩一局${touch.active ? '' : '（Enter）'}</button></div>`
        : '';
    if (overHtml !== lastOver) {
      over.innerHTML = overHtml;
      over.classList.toggle('hidden', !overHtml);
      lastOver = overHtml;
    }
  }

  /** M3 狀態列：傾斜 > 任務進度、結算倍率、球保護倒數、警告、連續 */
  function statusRow(): string {
    const r = game.rules;
    if (r.state !== 'playing') return '';
    if (r.wizardActive)
      return `<div class="row status"><span class="wizard">${cfg.rules.wizard.label} ×${cfg.rules.wizard.multiplier}　${Math.ceil(r.wizardRemaining)}s　+${r.wizardScore.toLocaleString()}</span></div>`;
    if (r.tilted) return `<div class="row status"><span class="tilt">TILT 傾斜 — 擋板鎖住，等球落下</span></div>`;
    const m = r.mission;
    const parts = [
      `<span class="mission">任務 ${m.label} <b>${m.progress}/${m.n}</b></span>`,
      `<span class="bx">結算 ×${r.bonusX}</span>`,
    ];
    if (r.saveActive) parts.push(`<span class="save">保護 ${Math.ceil(r.saveRemaining)}s</span>`);
    if (r.tiltWarnings > 0) parts.push(`<span class="warn">警告 ${r.tiltWarnings}/${cfg.rules.tilt.warnings}</span>`);
    if (r.combo >= 2) parts.push(`<span class="combo">連續 ×${r.combo}</span>`);
    return `<div class="row status">${parts.join('')}</div>`;
  }

  function updateHud() {
    const sim = game.sim;
    const v = sim.ballSpeed();
    const c = sim.counters;
    const ctl = input.controls();
    const bad = c.tunnels + c.penetrations + c.escapes + c.stucks + c.layerHits;
    const st = game.rules.stats;
    let batchHtml = '';
    if (batchRunning) batchHtml = `<div class="batch">高速批次測試執行中…</div>`;
    else if (batch) {
      const fails = batch.runs.filter((r) => !r.passed);
      const t = batch.totals;
      batchHtml = `<div class="batch ${batch.passed ? 'ok' : 'ng'}">
        高速批次：${batch.passed ? '通過' : '失敗'} ${batch.runs.length - fails.length}/${batch.runs.length}
        （發球 ${batch.launchSpeed} cm/s，落球 ${t.drains}，穿透 ${t.tunnels + t.penetrations}，
        出界 ${t.escapes}，卡死 ${t.stucks}，上下層 ${t.layerHits}，${(batch.ms / 1000).toFixed(1)} s）
        ${fails.map((f) => `<br>#${f.run}: ${f.violations.map((x) => x.type + ' ' + (x.detail ?? '')).join('; ')}`).join('')}
      </div>`;
    }
    const phaseLabel: Record<string, string> = { ready: '待發', lane: '發射道', play: '場上' };
    const phases = sim.balls.map((b) => phaseLabel[b.phase]).join('、') || '—';
    hud.innerHTML = `
      <div class="speed">${(v / 100).toFixed(2)} <small>m/s</small></div>
      <div>球速 ${v.toFixed(0)} cm/s　最高 ${sim.maxSpeed.toFixed(0)}　上次發球 ${sim.lastLaunchSpeed.toFixed(0)}</div>
      <div>場上 ${sim.balls.length} 顆：<b>${phases}</b></div>
      <div class="charge"><span style="width:${(sim.charge * 100).toFixed(0)}%"></span></div>
      <div>擋板 L <b class="${ctl.left ? 'on' : ''}">${ctl.left ? '■' : '□'}</b>　R <b class="${ctl.right ? 'on' : ''}">${ctl.right ? '■' : '□'}</b>　按住 ${input.pressedCount}（觸控 ${input.pointerCount}）　失焦清除 ${input.clears}</div>
      <div>搖檯 ${c.nudges}　發球 ${c.launches}　落球 ${c.drains}　彈跳柱 ${st.bumperHits}　目標 ${st.targetHits}</div>
      <div>高架 左 ${st.rampCompletions.left ?? 0} 右 ${st.rampCompletions.right ?? 0}　技巧 ${st.skillShots}　雙球 ${st.multiballStarts}</div>
      <div class="${bad ? 'ng' : 'dim'}">穿牆/穿板 ${c.tunnels}　嵌入 ${c.penetrations}　出界 ${c.escapes}　卡死 ${c.stucks}　上下層 ${c.layerHits}</div>
      <div class="dim">${fps.toFixed(0)} fps　Bloom ${view.bloomEnabled ? '開' : '關'}　音效 ${sfx.muted ? '靜音' : sfx.state}　最高分保存 ${prefs.persisted ? '是' : '否'}　未模擬 ${stepper.dropped.toFixed(1)} s</div>
      ${batchHtml}`;
  }

  layout();
  requestAnimationFrame((t) => {
    last = t;
    requestAnimationFrame(frame);
  });
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('beforeend', `<pre class="fatal">${String(err?.stack ?? err)}</pre>`);
});
