// M2 瀏覽器測試（本機 Chrome / Edge 無頭）：
//  桌機：用真的按鍵玩完一整局 3 球 → 結束畫面 → 重新整理後最高分仍在；靜音切換並保存；音效有實際播放。
//  手機模擬（Pixel 7 直向 + 觸控）：整張桌面與分數都在畫面內、字夠大；兩指各自控制左右擋板；
//  發球鍵按住蓄力；搖檯鈕；橫向也放得下。截圖在 test-results/。
//
// 用法：先 `npm run dev`，再 `npm run test:m2`（或 node scripts/m2-browser.mjs [網址] [chrome,msedge]）
import { chromium, devices } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:5173/';
const channels = (process.argv[3] ?? 'chrome,msedge').split(',');
mkdirSync('test-results', { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const report = [];
function check(name, ok, info = '') {
  const line = `${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`;
  console.log('  ' + line);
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
      phase: s.readyBall ? 'ready' : (s.balls[0]?.phase ?? 'none'),
      balls: s.balls.length,
      charge: s.charge,
      pressed: [...s.flipperPressed],
      counters: { ...s.counters },
      score: r.score,
      best: r.best,
      ball: r.ball,
      state: r.state,
      muted: g.sfx.muted,
      audio: g.sfx.state,
      played: { ...g.sfx.played },
      stored: localStorage.getItem('gravity-station.v1'),
      ctl: g.input.controls(),
      pointers: g.input.pointerCount,
    };
  });
async function waitFor(page, pred, ms) {
  const t0 = Date.now();
  let s;
  do {
    s = await st(page);
    if (pred(s)) return s;
    await sleep(80);
  } while (Date.now() - t0 < ms);
  return null;
}
async function waitFrames(page, n = 2) {
  await page.evaluate(
    (count) =>
      new Promise((res) => {
        let left = count;
        const step = () => (--left <= 0 ? res() : requestAnimationFrame(step));
        requestAnimationFrame(step);
      }),
    n,
  );
}
async function runUntil(page, cond, maxSec, arg = null) {
  await page.evaluate(
    ({ src, maxSec, arg }) => {
      const g = window.__gs;
      const f = new Function('g', 'arg', `return (${src})(g, arg)`);
      const n = Math.round(maxSec * 120);
      for (let i = 0; i < n && !f(g, arg); i++) g.game.step(g.input.controls());
    },
    { src: cond.toString(), maxSec, arg },
  );
  await waitFrames(page, 2);
  return st(page);
}
async function open(page) {
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.__gs !== undefined, null, { timeout: 30000 });
  await sleep(400);
  return errors;
}

// ================= 桌機 =================
for (const channel of channels) {
  console.log(`\n== ${channel} 桌機 ==`);
  report.push(`\n== ${channel} 桌機 ==`);
  let browser;
  try {
    browser = await chromium.launch({ channel, headless: true, args: launchArgs });
  } catch (e) {
    check(`${channel} 啟動`, false, String(e).split('\n')[0]);
    continue;
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  let errors = await open(page);
  await page.evaluate(() => localStorage.removeItem('gravity-station.v1'));
  await page.reload();
  await page.waitForFunction(() => window.__gs !== undefined);
  await page.mouse.click(640, 300);
  await sleep(300);
  let s = await st(page);
  check(
    '開局：第 1 球、0 分、待發、本機沒有舊紀錄',
    s.ball === 1 && s.score === 0 && s.phase === 'ready' && s.best === 0,
    `best=${s.best}`,
  );

  // --- 用真的按鍵打完一局：球待發就用空白鍵蓄力發球（含 M3 球保護送回來的球），球在檯上時輪流拍擋板 ---
  const t0 = Date.now();
  let launchesByKey = 0;
  let k = 0;
  while (Date.now() - t0 < 180000) {
    const x = await st(page);
    if (x.state === 'gameOver') break;
    if (x.phase === 'ready') {
      const wantCharge = 0.5 + 0.2 * (launchesByKey % 3);
      await page.keyboard.down('Space');
      await waitFor(page, (y) => y.charge > 0, 6000);
      await runUntil(page, (g, want) => g.sim.charge >= want, 2, wantCharge);
      await page.keyboard.up('Space');
      await waitFrames(page, 2);
      // 讓球真的離開待發位置（或力道不足滾回）再繼續
      await runUntil(page, (g) => !g.sim.readyBall || g.rules.state === 'gameOver', 3);
      launchesByKey++;
      k = 0;
      continue;
    }
    if (k < 12) {
      const key = k % 2 ? 'ArrowRight' : 'ArrowLeft';
      await page.keyboard.down(key);
      await waitFrames(page, 2);
      await page.keyboard.up(key);
      await waitFrames(page, 1);
      k++;
    }
    await runUntil(page, (g) => g.rules.state === 'gameOver' || !!g.sim.readyBall, 0.8);
  }
  s = await runUntil(page, (g) => g.rules.state === 'gameOver', 30);
  if (s.state !== 'gameOver') s = null;
  const overText = await page.evaluate(() => document.getElementById('over').textContent ?? '');
  await page.screenshot({ path: `test-results/m2-${channel}-01-game-over.png` });
  check(
    '真實按鍵打完一局（3 球＋球保護／加球）→ 結束畫面顯示分數',
    !!s && overText.includes('GAME OVER'),
    s ? `分數 ${s.score}、落球 ${s.counters.drains}、按鍵發球 ${launchesByKey}、${((Date.now() - t0) / 1000).toFixed(0)} 秒` : '逾時',
  );
  const final = s?.score ?? -1;
  const stored = s?.stored ? JSON.parse(s.stored) : null;
  check('最高分寫入 localStorage', !!stored && stored.best === final && final >= 0, `stored=${s?.stored}`);

  // 讓最高分不是 0，才看得出重新整理後有沒有保住
  if (final === 0) {
    await page.evaluate(() => {
      window.__gs.rules.score = 1234;
      window.__gs.rules.best = 1234;
    });
    await sleep(300);
  }
  const bestBefore = (await st(page)).best;
  await page.keyboard.press('Enter');
  await sleep(300);
  s = await st(page);
  check(
    'Enter 重玩：分數歸零、第 1 球、最高分保留',
    s.state === 'playing' && s.score === 0 && s.ball === 1 && s.best === bestBefore,
    `best=${s.best}`,
  );

  await page.reload();
  await page.waitForFunction(() => window.__gs !== undefined);
  await sleep(500);
  s = await st(page);
  const scoreHtml = await page.evaluate(() => document.getElementById('score').textContent);
  check(
    '重新整理後最高分仍在（並顯示在分數列）',
    s.best === bestBefore && bestBefore > 0 && scoreHtml.includes(bestBefore.toLocaleString()),
    `best=${s.best} (之前 ${bestBefore})`,
  );

  // --- 音效與靜音 ---
  await page.mouse.click(640, 300);
  await page.keyboard.press('KeyR');
  await sleep(200);
  await page.keyboard.press('Digit2');
  s = await waitFor(page, (x) => (x.played.launch ?? 0) > 0, 5000);
  check(
    '使用者按鍵後音效啟動、發球有出聲',
    !!s && s.audio === 'running',
    s ? `audio=${s.audio} played=${JSON.stringify(s.played)}` : `audio=${(await st(page)).audio}`,
  );
  await page.keyboard.press('KeyM');
  s = (await waitFor(page, (x) => x.muted, 3000)) ?? (await st(page));
  const playedBefore = JSON.stringify(s.played);
  await page.keyboard.press('KeyR');
  await sleep(200);
  await page.keyboard.press('Digit2');
  await sleep(1500);
  const s2 = await st(page);
  check(
    'M 靜音：靜音後不再出聲、設定寫入',
    s.muted && JSON.stringify(s2.played) === playedBefore && JSON.parse(s2.stored).muted === true,
    `muted=${s.muted}/${s2.muted} played ${playedBefore} → ${JSON.stringify(s2.played)} stored=${s2.stored}`,
  );
  await page.reload();
  await page.waitForFunction(() => window.__gs !== undefined);
  await sleep(300);
  s = await st(page);
  const btnOff = await page.evaluate(() => document.getElementById('mute').classList.contains('off'));
  check('重新整理後仍是靜音（按鈕顯示關）', s.muted && btnOff);
  await page.click('#mute');
  await sleep(150);
  s = await st(page);
  check('點右上角按鈕取消靜音', !s.muted && JSON.parse(s.stored).muted === false);

  check('無 console 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
}

// ================= 手機模擬 =================
for (const channel of channels) {
  for (const [label, dev] of [
    ['Pixel 7 直向', devices['Pixel 7']],
    ['iPhone 13 直向', devices['iPhone 13']],
  ]) {
    console.log(`\n== ${channel} 手機模擬：${label} ==`);
    report.push(`\n== ${channel} 手機模擬：${label} ==`);
    const browser = await chromium.launch({ channel, headless: true, args: launchArgs });
    // iPhone 描述檔是 WebKit 的 UA；這裡只借它的尺寸與觸控設定
    const context = await browser.newContext({ ...dev, defaultBrowserType: undefined });
    const page = await context.newPage();
    const errors = await open(page);
    await sleep(800);
    const tag = `${channel}-${label.split(' ')[0]}`;
    await page.screenshot({ path: `test-results/m2-${tag}-01-portrait.png` });

    const L = await page.evaluate(() => {
      const r = window.__gs.view.tableScreenRect();
      const sc = document.getElementById('score').getBoundingClientRect();
      const pts = document.querySelector('#score .pts');
      const launch = document.getElementById('touch-launch').getBoundingClientRect();
      return {
        r,
        w: innerWidth,
        h: innerHeight,
        scoreBottom: sc.bottom,
        scoreVisible: sc.top >= 0 && sc.bottom <= innerHeight && sc.width > 0,
        ptsFont: parseFloat(getComputedStyle(pts).fontSize),
        rowFont: parseFloat(getComputedStyle(document.querySelector('#score .row')).fontSize),
        touch: window.__gs.touch.active,
        launchVisible: launch.width > 0,
        helpHidden: getComputedStyle(document.getElementById('help')).display === 'none',
        tableFrac: (r.right - r.left) / innerWidth,
      };
    });
    check(
      '直向：整張桌面都在畫面內、在分數列下方',
      L.r.left >= 0 && L.r.right <= L.w && L.r.top >= L.scoreBottom - 2 && L.r.bottom <= L.h,
      `桌面 ${Math.round(L.r.left)},${Math.round(L.r.top)}–${Math.round(L.r.right)},${Math.round(L.r.bottom)}，畫面 ${L.w}×${L.h}，桌面佔寬 ${(L.tableFrac * 100).toFixed(0)}%`,
    );
    check(
      '直向：分數列可見、分數字 ≥ 22px、資訊列 ≥ 11px',
      L.scoreVisible && L.ptsFont >= 22 && L.rowFont >= 11,
      `分數 ${L.ptsFont}px、資訊 ${L.rowFont}px`,
    );
    check('觸控介面出現（發球鍵），鍵盤說明隱藏', L.touch && L.launchVisible && L.helpHidden);

    const cdp = await context.newCDPSession(page);
    const touch = (type, pts) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: pts.map(([x, y, id]) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })),
      });
    const yMid = Math.round(L.h * 0.6);
    const xl = Math.round(L.w * 0.2);
    const xr = Math.round(L.w * 0.7);
    // 兩指同時：左半＋右半
    await touch('touchStart', [[xl, yMid, 1]]);
    await touch('touchStart', [
      [xl, yMid, 1],
      [xr, yMid, 2],
    ]);
    let s = await waitFor(page, (x) => x.pressed[0] && x.pressed[1], 3000);
    check('兩指同時按：左右擋板都舉起', !!s, s ? `觸控點 ${s.pointers}` : JSON.stringify((await st(page)).pressed));
    // 放開左手指，右手指仍按著（CDP 的 touchEnd 只放開列出的手指）
    await touch('touchEnd', [[xl, yMid, 1]]);
    s = await waitFor(page, (x) => !x.pressed[0] && x.pressed[1], 3000);
    check('放開左手指：左擋板落下、右擋板仍舉起（兩指各自獨立）', !!s);
    // 右手指滑到左半邊：仍算右擋板（不換邊）
    await touch('touchMove', [[xl, yMid, 2]]);
    await sleep(200);
    s = await st(page);
    check('手指滑到另一半不會換邊', s.ctl.right && !s.ctl.left);
    await touch('touchEnd', [[xl, yMid, 2]]);
    s = await waitFor(page, (x) => !x.pressed[0] && !x.pressed[1] && x.pointers === 0, 3000);
    check('全部放開：兩擋板落下、沒有殘留觸控', !!s);
    // 一指按住左擋板、另一指按發球鍵蓄力（同時兩個 pointer）
    const lb = await page.evaluate(() => {
      const r = document.getElementById('touch-launch').getBoundingClientRect();
      return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
    });
    const launches0 = (await st(page)).counters.launches;
    await touch('touchStart', [[xl, yMid, 3]]);
    await touch('touchStart', [
      [xl, yMid, 3],
      [lb[0], lb[1], 4],
    ]);
    await waitFor(page, (x) => x.pressed[0] && x.pointers >= 2, 3000);
    s = await runUntil(page, (g) => g.sim.charge >= 0.4, 2);
    if (!(s.charge >= 0.4 && s.pressed[0])) s = null;
    check('一指按左擋板、一指按住發球鍵蓄力（同時）', !!s, s ? `charge ${s.charge.toFixed(2)}` : '');
    await touch('touchEnd', [[xl, yMid, 3]]); // 先放開左擋板那一指
    s = await waitFor(page, (x) => !x.pressed[0], 3000);
    const stillCharging = !!s && s.charge > 0 && s.phase === 'ready';
    await touch('touchEnd', [[lb[0], lb[1], 4]]);
    s = await waitFor(page, (x) => x.counters.launches > launches0, 3000);
    check(
      '先放開擋板手指時發球鍵仍在蓄力；放開發球鍵 → 發球',
      !!s && stillCharging,
      s ? `上次發球 ${Math.round(await page.evaluate(() => window.__gs.sim.lastLaunchSpeed))} cm/s` : '',
    );
    await runUntil(page, (g) => g.sim.balls.some((b) => b.phase === 'play'), 5);
    const nb = await page.evaluate(() => {
      const r = document.getElementById('touch-nudge').getBoundingClientRect();
      return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
    });
    const nudges0 = (await st(page)).counters.nudges;
    await touch('touchStart', [[nb[0], nb[1], 5]]);
    await touch('touchEnd', [[nb[0], nb[1], 5]]);
    s = await waitFor(page, (x) => x.counters.nudges > nudges0, 3000);
    check('點「搖」鈕：搖檯一次、不會誤觸擋板', !!s && !s.pressed[0] && !s.pressed[1]);
    await page.screenshot({ path: `test-results/m2-${tag}-02-playing.png` });

    // 結束畫面的按鈕可用手指點
    await page.evaluate(() => {
      const g = window.__gs;
      g.rules.score = 4321;
      g.rules.best = Math.max(g.rules.best, 4321);
      g.rules.state = 'gameOver';
    });
    await waitFrames(page, 2);
    const btn = await page.evaluate(() => {
      const b = document.querySelector('#over button');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
    });
    await page.screenshot({ path: `test-results/m2-${tag}-03-game-over.png` });
    if (btn) {
      await touch('touchStart', [[btn[0], btn[1], 6]]);
      await touch('touchEnd', [[btn[0], btn[1], 6]]);
    }
    s = await waitFor(page, (x) => x.state === 'playing' && x.score === 0, 3000);
    check('結束畫面「再玩一局」可用手指點', !!btn && !!s);

    // 橫向
    await page.setViewportSize({ width: dev.viewport.height, height: dev.viewport.width });
    await sleep(800);
    const R = await page.evaluate(() => ({
      r: window.__gs.view.tableScreenRect(),
      w: innerWidth,
      h: innerHeight,
      sb: document.getElementById('score').getBoundingClientRect().bottom,
    }));
    await page.screenshot({ path: `test-results/m2-${tag}-04-landscape.png` });
    check(
      '橫向：整張桌面仍在畫面內',
      R.r.left >= 0 && R.r.right <= R.w && R.r.top >= R.sb - 2 && R.r.bottom <= R.h,
      `桌面高 ${Math.round(R.r.bottom - R.r.top)}px / 畫面 ${R.w}×${R.h}`,
    );
    check('無 console 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
    await browser.close();
  }
}

writeFileSync('test-results/m2-browser.txt', report.join('\n') + '\n');
console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
process.exit(failed ? 1 : 0);
