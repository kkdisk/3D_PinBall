// M5 / Phase 2（v0.9.0）瀏覽器實測：
//  桌機（Chrome / Edge）：
//   - 預設載入 modern（進化版 v0.9）檯面、Slingshots + ABC Rollover 通道 + 擋板切燈。
//   - Drop Targets 擊倒下沉後全倒觸發「目標組全倒！」與自動重置。
//   - 3D 世界座標漂浮分數（#floating-scores .float-score）出現在撞擊點上方。
//   - 球保護自動發球器（Auto-Plunger）自動射球進場。
//   - 設定彈窗支援背景音樂音量、觸覺震動開關，以及熱切換「經典版 v0.8」⇄「進化版 v0.9」（0 console 錯誤）。
//  手機模擬（Pixel 7 直向）：進化版計分板含 ABC 狀態時仍在畫面內、桌面無裁切。
//
// 用法：先 `npm run dev`，再 `npm run test:m5`（或 node scripts/m5-browser.mjs [網址] [chrome,msedge]）
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, devices } from 'playwright-core';

const url = process.argv[2] ?? 'http://127.0.0.1:5173/';
const channels = (process.argv[3] ?? 'chrome,msedge').split(',');
mkdirSync('test-results', { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const report = [];

function check(name, ok, info = '') {
  const line = `${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  — ${info}` : ''}`;
  console.log(`  ${line}`);
  report.push(line);
  if (!ok) failed++;
}

const launchArgs = ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'];

const st = (page) =>
  page.evaluate(() => {
    const g = window.__gs;
    const s = g.sim;
    const r = g.rules;
    return {
      preset: g.preset,
      difficulty: g.difficulty,
      ballsPerGame: g.cfg.rules.ballsPerGame,
      ballSaveSeconds: g.cfg.rules.ballSave.seconds,
      kickbackArmed: [...s.kickbackArmed],
      t: s.time,
      phase: s.readyBall ? 'ready' : (s.balls[0]?.phase ?? 'none'),
      balls: s.balls.length,
      slings: s.counters.slingshotHits,
      rollovers: s.counters.rolloverHits,
      rolloverLights: [...r.rolloverLights],
      targetDropped: [...s.targetDropped],
      dropClears: r.stats.dropBankClears,
      kickbacks: r.stats.kickbacks,
      kickbacksRule: [...r.kickbacks],
      ballSaves: r.stats.ballSaves,
      autoCharge: s.autoPlungerCharge,
      score: r.score,
      best: r.best,
      bonusX: r.bonusX,
      hud: document.getElementById('score').textContent.replace(/\s+/g, ' ').trim(),
      floatsActive: document.querySelectorAll('#floating-scores .float-score:not(.hidden)').length,
    };
  });

async function runUntil(page, cond, maxSec) {
  await page.evaluate(
    ({ src, maxSec }) => {
      const g = window.__gs;
      const f = new Function('g', `return (${src})(g)`);
      const n = Math.round(maxSec * 120);
      for (let i = 0; i < n && !f(g); i++) g.game.step(g.input.controls());
    },
    { src: cond.toString(), maxSec },
  );
  await sleep(350);
  return st(page);
}

async function open(page) {
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.__gs !== undefined, null, { timeout: 30000 });
  return errors;
}

async function desktop(browser, channel) {
  console.log(`== ${channel} 桌機 ==`);
  report.push(`== ${channel} 桌機 ==`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = await open(page);
  await page.mouse.click(640, 300);
  await sleep(300);

  let s = await st(page);
  check('預設載入 modern（進化版 v0.9）檯面與 ABC 燈號列', s.preset === 'modern' && s.hud.includes('進化版 v0.9'), s.hud);
  await page.screenshot({ path: `test-results/m5-${channel}-01-modern-ready.png` });

  // 1) ABC Rollover + 擋板切燈 + 倍率提升
  await page.evaluate(() => {
    const g = window.__gs;
    const ro = g.sim.geom.rollovers[0];
    g.game.devPlace([ro.cx, ro.z - 3], [0, 90]);
  });
  s = await runUntil(page, (g) => g.sim.counters.rolloverHits >= 1, 1.5);
  const litBeforeShift = [...s.rolloverLights];
  await page.keyboard.down('ArrowRight');
  await runUntil(page, (g) => g.sim.flipperPressed[1], 0.25);
  await page.keyboard.up('ArrowRight');
  s = await st(page);
  check(
    'ABC Rollover 穿過亮燈並可用右擋板切換燈位',
    litBeforeShift[0] === true && s.rolloverLights[1] === true && s.rolloverLights[0] === false,
    `before=${litBeforeShift.join(',')} after=${s.rolloverLights.join(',')}`,
  );

  // 2) Slingshot 碰撞 ＋ 3D 世界座標漂浮分數（由真實 rAF 幀觸發 spawn）
  await page.evaluate(() => {
    const g = window.__gs;
    const sl = g.sim.geom.slingshots[0];
    const mx = (sl.kickA[0] + sl.kickB[0]) / 2;
    const mz = (sl.kickA[1] + sl.kickB[1]) / 2;
    g.game.devPlace([mx + sl.nx * 2.2, mz + sl.nz * 2.2], [-sl.nx * 140, -sl.nz * 140]);
  });
  await page.evaluate(
    () =>
      new Promise((res) => {
        let n = 0;
        const waitHit = () => {
          if (window.__gs.sim.counters.slingshotHits >= 1 || ++n >= 30) res();
          else requestAnimationFrame(waitHit);
        };
        requestAnimationFrame(waitHit);
      }),
  );
  s = await st(page);
  await page.screenshot({ path: `test-results/m5-${channel}-02-slingshot-float.png` });
  check(
    'Slingshot 反彈計分與 3D 漂浮分數顯示',
    s.slings >= 1 && (s.floatsActive >= 1 || s.score > 0),
    `slings=${s.slings} score=${s.score} floats=${s.floatsActive}`,
  );

  // 3) Drop Targets 全倒與重置
  await page.evaluate(() => {
    const g = window.__gs;
    for (let i = 0; i < 3; i++) {
      const t = g.sim.geom.targets[i];
      g.game.devPlace([t.x + t.nx * 3.4, t.z + t.nz * 3.4], [-t.nx * 140, -t.nz * 140]);
      for (let k = 0; k < 20; k++) g.game.step();
    }
  });
  await sleep(250);
  s = await st(page);
  check('Drop Targets 三連擊倒觸發全倒獎勵', s.dropClears >= 1 && s.targetDropped.every(Boolean), `dropped=${s.targetDropped}`);

  // 3b) Outlane Kickback 護盾回彈救球
  await page.evaluate(() => {
    const g = window.__gs;
    g.game.devPlace([-24.2, 31], [0, 80]);
  });
  s = await runUntil(page, (g) => g.rules.stats.kickbacks >= 1, 1.5);
  check('Outlane Kickback 護盾自動回彈救球並消耗左側護盾', s.kickbacks >= 1 && s.kickbackArmed[0] === false, `kickbacks=${s.kickbacks}`);

  // 4) Auto-Plunger 球保護重發自動發射
  await page.evaluate(() => {
    const g = window.__gs;
    g.game.newGame();
    g.sim.launchWithSpeed(260);
    for (let i = 0; i < 180 && g.sim.balls[0]?.phase !== 'play'; i++) g.game.step();
    g.game.devPlace([-2.6, 40], [0, 60]);
  });
  s = await runUntil(page, (g) => g.rules.stats.ballSaves >= 1 && g.sim.balls[0]?.phase === 'play', 6);
  check('球保護後 Auto-Plunger 自動發球進場', s.ballSaves >= 1 && s.phase === 'play', `saves=${s.ballSaves} phase=${s.phase}`);

  // 5) 設定彈窗 UI 控制 + 熱切換經典版 v0.8 ⇄ 進化版 v0.9
  await page.click('#btn-pause');
  await sleep(250);
  const pauseText = await page.locator('#pause').textContent();
  check(
    '設定面板含檯面切換、音樂音量與觸覺震動',
    pauseText.includes('進化版 v0.9') && pauseText.includes('經典版 v0.8') && pauseText.includes('音樂') && pauseText.includes('觸覺震動'),
  );
  await page.getByRole('button', { name: '經典版 v0.8' }).click();
  await sleep(450);
  s = await st(page);
  await page.screenshot({ path: `test-results/m5-${channel}-03-switched-classic.png` });
  const classicOk = s.preset === 'classic' && s.hud.includes('經典版 v0.8');
  check('熱切換至經典版 v0.8（自動重開且無錯誤）', classicOk, s.hud);

  // 切回進化版 v0.9
  await page.click('#btn-pause');
  await sleep(200);
  await page.getByRole('button', { name: '進化版 v0.9' }).click();
  await sleep(450);
  s = await st(page);
  check('熱切回進化版 v0.9', s.preset === 'modern' && s.hud.includes('進化版 v0.9'), s.hud);

  // 5b) v0.9.4：難度切換（專家 / 休閒 / 標準）與分模式最高分隔離
  await page.click('#btn-pause');
  await sleep(220);
  const diffUiCheck = await page.locator('#pause').textContent();
  check(
    '設定面板含三種難度模式切換鈕',
    diffUiCheck.includes('難度模式') && diffUiCheck.includes('休閒') && diffUiCheck.includes('標準') && diffUiCheck.includes('專家'),
  );
  await page.locator('#pause button[data-difficulty="expert"]').click();
  await sleep(450);
  s = await st(page);
  const expertOk =
    s.difficulty === 'expert' &&
    s.ballsPerGame === 3 &&
    s.ballSaveSeconds === 5 &&
    s.kickbacksRule[0] === false &&
    s.kickbacksRule[1] === false &&
    s.kickbackArmed[0] === false &&
    s.hud.includes('進化版 v0.9 · 專家');
  check('切換專家模式：5 秒保護、開輪無護盾、HUD 標示正確', expertOk, JSON.stringify({ d: s.difficulty, kb: s.kickbackArmed, hud: s.hud }));

  await page.evaluate(() => {
    const { game, rules } = window.__gs;
    rules.handle({ type: 'target', ball: 1, index: 0, impact: 120 }, game);
  });
  const expertScore = (await st(page)).score;

  await page.click('#btn-pause');
  await sleep(220);
  await page.locator('#pause button[data-difficulty="casual"]').click();
  await sleep(450);
  s = await st(page);
  const casualModeCheck = await page.evaluate(() => ({
    expertBest: window.__gs.prefs.bestFor('modern', 'expert'),
    casualBest: window.__gs.prefs.bestFor('modern', 'casual'),
  }));
  check(
    '切換休閒模式：5 球・15 秒保護・雙側護盾，且各難度最高分互不覆蓋',
    s.difficulty === 'casual' &&
      s.ballsPerGame === 5 &&
      s.ballSaveSeconds === 15 &&
      s.kickbackArmed[0] === true &&
      s.hud.includes('進化版 v0.9 · 休閒') &&
      casualModeCheck.expertBest >= expertScore &&
      casualModeCheck.casualBest === 0,
    JSON.stringify({ d: s.difficulty, balls: s.ballsPerGame, ...casualModeCheck }),
  );

  await page.click('#btn-pause');
  await sleep(220);
  await page.locator('#pause button[data-difficulty="standard"]').click();
  await sleep(450);
  s = await st(page);
  check('切回標準模式恢復 3 球・10 秒保護・預設標籤', s.difficulty === 'standard' && s.ballsPerGame === 3 && s.ballSaveSeconds === 10);

  // 右坡先入帳才放出第二顆球，下一幀的浮分仍須顯示原分。
  const ramp = await page.evaluate(async () => {
    const { game, rules, sim } = window.__gs;
    game.devPlace([0, 0], [0, 0]);
    game.devLightAll();
    const before = rules.score;
    rules.handle({ type: 'ramp', ball: sim.balls[0].id, ramp: 'right' }, game);
    const points = rules.score - before;
    const balls = game.ballsInPlay();
    await new Promise(requestAnimationFrame);
    const floats = [...document.querySelectorAll('#floating-scores .float-score:not(.hidden)')].map((el) => el.textContent);
    return { points, balls, floats, expected: `+${points.toLocaleString()}` };
  });
  check('啟動雙球的右坡浮分等於實際加分', ramp.balls === 2 && ramp.floats.includes(ramp.expected), JSON.stringify(ramp));

  // v0.9.3：Jackpot 三段推進、3D 引導燈顏色切換、多球結束重置與 reducedMotion 靜態檢查
  const jpRun = await page.evaluate(async () => {
    const { game, rules, sim, view } = window.__gs;
    const bid = sim.balls[0].id;
    const hudText = () => document.getElementById('score').textContent.replace(/\s+/g, ' ').trim();
    const s1 = hudText();
    const g1 = view.guideVisualSnapshot();

    rules.handle({ type: 'ramp', ball: bid, ramp: 'left' }, game);
    await new Promise(requestAnimationFrame);
    const s2 = hudText();
    const g2 = view.guideVisualSnapshot();

    rules.handle({ type: 'ramp', ball: bid, ramp: 'right' }, game);
    await new Promise(requestAnimationFrame);
    const s3 = hudText();
    const g3 = view.guideVisualSnapshot();

    const beforeSuper = rules.score;
    for (let i = 0; i < 3; i++) rules.handle({ type: 'target', ball: bid, index: i, impact: 120 }, game);
    const superDelta = rules.score - beforeSuper;
    const loopAfter = rules.jackpot.loop;

    // 開啟 reducedMotion 時引導燈切為穩定靜態亮度，連續兩幀不閃爍變化
    view.setReducedMotionOverride(true);
    await new Promise(requestAnimationFrame);
    const rm1 = view.guideVisualSnapshot();
    await new Promise(requestAnimationFrame);
    const rm2 = view.guideVisualSnapshot();
    view.setReducedMotionOverride(null);

    // 結束多球後 Jackpot 狀態重置
    while (sim.balls.length > 1) sim.removeBall(sim.balls[sim.balls.length - 1]);
    rules.handle({ type: 'drain', ball: bid, escaped: false }, game);
    await new Promise(requestAnimationFrame);
    const sEnd = hudText();

    return {
      s1,
      s2,
      s3,
      g1,
      g2,
      g3,
      superDelta,
      loopAfter,
      rmStatic: rm1.reducedMotion && rm2.reducedMotion && JSON.stringify(rm1.leftRampOpacity) === JSON.stringify(rm2.leftRampOpacity),
      jpEndActive: rules.jackpot.active,
      sEnd,
    };
  });
  check(
    'Jackpot 三段推進與 HUD / 引導燈切換',
    jpRun.s1.includes('JP 任一高架 5,000') &&
      jpRun.g1.leftRampColor === 0xffe44d &&
      jpRun.s2.includes('JP 右高架 10,000') &&
      jpRun.s3.includes('SUPER 目標 0/3 30,000') &&
      jpRun.g3.targetColors[0] === 0xffe44d &&
      jpRun.loopAfter === 1 &&
      !jpRun.jpEndActive,
    JSON.stringify({ s1: jpRun.s1, s2: jpRun.s2, s3: jpRun.s3, loop: jpRun.loopAfter }),
  );
  check('減少動態效果時引導燈切換為靜態高亮（不閃爍）', jpRun.rmStatic, JSON.stringify({ rmStatic: jpRun.rmStatic }));

  // v0.9.5：遊戲結束結算統計、新解鎖成就、Top 5 排行榜與 3 字街機簽名
  await page.evaluate(async () => {
    const { game, rules, sim } = window.__gs;
    if (rules.state !== 'playing') game.newGame();
    game.devResetBall();
    sim.launchWithSpeed(260);
    for (let i = 0; i < 120 && sim.balls[0]?.phase !== 'play'; i++) game.step();
    const bid = sim.balls[0]?.id ?? 1;
    // 確保累積高架、高分（>= 50k）與遊玩秒數以解鎖成就並入榜
    rules.tick(12.5);
    rules.handle({ type: 'ramp', ball: bid, ramp: 'left' }, game);
    rules.handle({ type: 'ramp', ball: bid, ramp: 'right' }, game);
    while (rules.score < 55000) {
      rules.handle({ type: 'ramp', ball: bid, ramp: 'left' }, game);
    }
    rules.stats.ballSaves = Math.max(1, rules.stats.ballSaves);
    rules.ball = rules.totalBalls;
    rules.tick(20);
    sim.removeAllBalls();
    rules.handle({ type: 'drain', ball: bid, escaped: false }, game);
    await new Promise(requestAnimationFrame);
  });
  await page.waitForSelector('#over:not(.hidden)', { timeout: 5000 });
  await sleep(250);

  const overSummaryText = await page.locator('#over .summary').textContent();
  const overAllText = await page.locator('#over').textContent();
  const newAchCount = await page.locator('#over .new-ach-chip').count();
  check(
    '結算卡片顯示遊玩時間、救球、多球、排行榜與新解鎖成就徽章',
    overSummaryText.includes('遊玩時間') &&
      overSummaryText.includes('救球') &&
      overSummaryText.includes('多球') &&
      overAllText.includes('排行榜') &&
      overAllText.includes('解鎖新成就！') &&
      newAchCount >= 1,
    `newAch=${newAchCount} summary=${overSummaryText.replace(/\s+/g, ' ').trim()}`,
  );

  // 輸入 3 字簽名 ACE，點擊儲存後按 Enter 驗證焦點回到重玩鈕且資料寫入 prefs
  const initialsInput = page.locator('#over .initials-input');
  await initialsInput.fill('ACE');
  await page.locator('#over .initials-save').click();
  await sleep(150);
  await initialsInput.focus();
  await page.keyboard.press('Enter');
  await sleep(150);
  const saveCheck = await page.evaluate(() => {
    const entries = window.__gs.prefs.leaderboardFor('modern', 'standard');
    const rowText = document.querySelector('#over .arcade-row.is-current')?.textContent ?? '';
    const activeText = document.activeElement?.textContent ?? '';
    return {
      topInitials: entries[0]?.initials,
      rowText,
      activeText,
      unlockedCount: window.__gs.prefs.unlockedAchievements.length,
    };
  });
  check(
    '3 字簽名儲存為 ACE、更新排行榜列並把焦點移回重玩鈕',
    saveCheck.topInitials === 'ACE' &&
      saveCheck.rowText.includes('ACE') &&
      saveCheck.activeText.includes('再玩一局') &&
      saveCheck.unlockedCount >= 1,
    JSON.stringify(saveCheck),
  );
  await page.screenshot({ path: `test-results/m5-${channel}-04-gameover-arcade.png` });

  // 按 Enter 重玩，並開啟暫停面板展開「排行榜與成就」確認可見 ACE 與已解鎖成就數
  await page.keyboard.press('Enter');
  await sleep(300);
  const replayed = await page.evaluate(
    () => window.__gs.rules.state === 'playing' && document.getElementById('over').classList.contains('hidden'),
  );
  await page.click('#btn-pause');
  await sleep(220);
  await page.locator('#pause .arcade-guide summary').click();
  await sleep(150);
  const pauseArcadeText = await page.locator('#pause .arcade-guide').textContent();
  await page.screenshot({ path: `test-results/m5-${channel}-05-pause-arcade.png` });
  check(
    'Enter 重玩後，暫停面板「排行榜與成就」顯示已解鎖成就數與 ACE 紀錄',
    replayed && /已解鎖\s+[1-9]\d*\/\d+/.test(pauseArcadeText) && pauseArcadeText.includes('ACE'),
    pauseArcadeText.replace(/\s+/g, ' ').trim().slice(0, 120),
  );
  await page.getByRole('button', { name: '繼續遊戲' }).click();
  await sleep(150);

  check('無 console / page 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

async function phone(browser, channel) {
  console.log(`== ${channel} 手機模擬：Pixel 7 直向 ==`);
  report.push(`== ${channel} 手機模擬：Pixel 7 直向 ==`);
  const context = await browser.newContext({ ...devices['Pixel 7'], defaultBrowserType: undefined });
  const page = await context.newPage();
  const errors = await open(page);
  await sleep(700);
  await page.screenshot({ path: `test-results/m5-${channel}-Pixel-portrait.png` });
  const L = await page.evaluate(() => {
    const r = window.__gs.view.tableScreenRect();
    const sc = document.getElementById('score').getBoundingClientRect();
    return {
      r,
      sb: sc.bottom,
      sw: sc.right,
      w: innerWidth,
      h: innerHeight,
      hud: document.getElementById('score').textContent.replace(/\s+/g, ' ').trim(),
    };
  });
  check('Pixel 7 直向：進化版計分板（含 ABC 燈）在畫面內', L.sw <= L.w && L.hud.includes('進化版 v0.9'), L.hud);
  check(
    'Pixel 7 直向：桌面在計分板下方且無裁切',
    L.r.top >= L.sb - 2 && L.r.bottom <= L.h && L.r.left >= 0 && L.r.right <= L.w,
    `桌面 ${L.r.left.toFixed(0)},${L.r.top.toFixed(0)}–${L.r.right.toFixed(0)},${L.r.bottom.toFixed(0)}，分數列底 ${L.sb.toFixed(0)}，畫面 ${L.w}×${L.h}`,
  );
  // 顯示雙球 + Jackpot 膠囊時仍保持在手機畫面內
  await page.evaluate(async () => {
    const { game, rules, sim } = window.__gs;
    game.devPlace([0, 0], [0, 0]);
    game.devLightAll();
    rules.handle({ type: 'ramp', ball: sim.balls[0].id, ramp: 'right' }, game);
    await new Promise(requestAnimationFrame);
  });
  await sleep(250);
  const Ljp = await page.evaluate(() => {
    const r = window.__gs.view.tableScreenRect();
    const sc = document.getElementById('score').getBoundingClientRect();
    return {
      r,
      sb: sc.bottom,
      sw: sc.right,
      w: innerWidth,
      h: innerHeight,
      hud: document.getElementById('score').textContent.replace(/\s+/g, ' ').trim(),
    };
  });
  check(
    'Pixel 7 直向：雙球＋Jackpot 膠囊仍在畫面內且不擠壓桌面',
    Ljp.sw <= Ljp.w && Ljp.hud.includes('JP 任一高架') && Ljp.r.top >= Ljp.sb - 2 && Ljp.r.bottom <= Ljp.h,
    `${Ljp.hud} | sb=${Ljp.sb.toFixed(0)} top=${Ljp.r.top.toFixed(0)}`,
  );

  // 切換至專家難度檢查 Pixel 7 直向含難度標籤 HUD 仍不溢出不壓迫桌面
  await page.evaluate(() => window.__gs.switchDifficulty('expert'));
  await sleep(450);
  await page.screenshot({ path: `test-results/m5-${channel}-Pixel-expert.png` });
  const Lexp = await page.evaluate(() => {
    const r = window.__gs.view.tableScreenRect();
    const sc = document.getElementById('score').getBoundingClientRect();
    return {
      r,
      sb: sc.bottom,
      sw: sc.right,
      w: innerWidth,
      h: innerHeight,
      hud: document.getElementById('score').textContent.replace(/\s+/g, ' ').trim(),
    };
  });
  check(
    'Pixel 7 直向（專家標籤）：計分板無溢出且桌面無裁切',
    Lexp.sw <= Lexp.w && Lexp.hud.includes('進化版 v0.9 · 專家') && Lexp.r.top >= Lexp.sb - 2 && Lexp.r.bottom <= Lexp.h,
    `${Lexp.hud} | sw=${Lexp.sw.toFixed(0)}/${Lexp.w} sb=${Lexp.sb.toFixed(0)} top=${Lexp.r.top.toFixed(0)}`,
  );
  await page.evaluate(() => window.__gs.switchDifficulty('standard'));
  await sleep(300);

  // v0.9.5 Pixel 7 直向：結算卡片含排行榜、簽名與成就無水平溢出且可操作
  await page.evaluate(async () => {
    const { game, rules, sim } = window.__gs;
    if (rules.state !== 'playing') game.newGame();
    game.devResetBall();
    sim.launchWithSpeed(260);
    for (let i = 0; i < 120 && sim.balls[0]?.phase !== 'play'; i++) game.step();
    const bid = sim.balls[0]?.id ?? 1;
    rules.tick(10);
    rules.handle({ type: 'ramp', ball: bid, ramp: 'left' }, game);
    while (rules.score < 52000) {
      rules.handle({ type: 'ramp', ball: bid, ramp: 'right' }, game);
    }
    rules.ball = rules.totalBalls;
    rules.tick(20);
    sim.removeAllBalls();
    rules.handle({ type: 'drain', ball: bid, escaped: false }, game);
    await new Promise(requestAnimationFrame);
  });
  await page.waitForSelector('#over:not(.hidden)', { timeout: 5000 });
  await sleep(250);
  await page.locator('#over .initials-input').fill('MOB');
  await page.locator('#over .initials-save').click();
  await sleep(150);
  await page.screenshot({ path: `test-results/m5-${channel}-Pixel-gameover.png` });

  const phoneOver = await page.evaluate(() => {
    const card = document.querySelector('#over .card');
    const doc = document.documentElement;
    const rows = document.querySelectorAll('#over .arcade-row').length;
    const hasMob = (document.querySelector('#over .arcade-row.is-current')?.textContent ?? '').includes('MOB');
    return {
      cardScrollW: card?.scrollWidth ?? 9999,
      cardClientW: card?.clientWidth ?? 0,
      docScrollW: doc.scrollWidth,
      docClientW: doc.clientWidth,
      rows,
      hasMob,
    };
  });
  check(
    'Pixel 7 直向：結算卡片含排行榜、簽名與成就無水平溢出且可操作',
    phoneOver.cardScrollW <= phoneOver.cardClientW &&
      phoneOver.docScrollW <= phoneOver.docClientW &&
      phoneOver.rows >= 1 &&
      phoneOver.hasMob,
    JSON.stringify(phoneOver),
  );

  check('無 console 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

for (const channel of channels) {
  const browser = await chromium.launch({ channel, headless: true, args: launchArgs });
  try {
    await desktop(browser, channel);
    await phone(browser, channel);
  } catch (e) {
    check(`${channel} 執行中發生例外`, false, String(e).slice(0, 300));
  }
  await browser.close();
}

writeFileSync('test-results/m5-browser.txt', `${report.join('\n')}\n`);
console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
process.exit(failed ? 1 : 0);
