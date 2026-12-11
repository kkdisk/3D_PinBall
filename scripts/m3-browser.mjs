// M3 瀏覽器測試（本機 Chrome / Edge 無頭）：
//  桌機：
//   - 狀態列顯示任務與結算倍率。
//   - 真的按空白鍵發球進場後出現「保護」；保護中落球不扣球、回到待發。
//   - 用高架測試球（4／5）完成「左右高架各一次」任務 → 結算 ×2。
//   - 完成第 2 個任務 → 加一球（球 x/4）。
//   - 真的連按 ↑ 搖檯 → 警告 → TILT：擋板按了不動；落球後下一球恢復，沒有結算。
//   - 一般落球有結算加分。
//  手機模擬：直向時狀態列可見，桌面仍在分數列下方。
//  另外可測打包後的版本（模擬 GitHub Pages 子路徑）。
//
// 用法：先 `npm run dev`，再 `npm run test:m3`
//   或 node scripts/m3-browser.mjs [網址] [chrome,msedge]
//   打包版：npm run build && npx vite preview --base /3D_PinBall/ --port 4173 --strictPort
//           node scripts/m3-browser.mjs http://127.0.0.1:4173/3D_PinBall/?dev chrome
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
      t: s.time,
      phase: s.readyBall ? 'ready' : (s.balls[0]?.phase ?? 'none'),
      balls: s.balls.length,
      charge: s.charge,
      pressed: [...s.flipperPressed],
      drains: s.counters.drains,
      nudges: s.counters.nudges,
      score: r.score,
      ball: r.ball,
      total: r.totalBalls,
      state: r.state,
      saveActive: r.saveActive,
      tilted: r.tilted,
      warnings: r.tiltWarnings,
      missionsDone: r.missionsDone,
      bonusX: r.bonusX,
      lastBonus: r.lastBonus,
      stats: { ...r.stats, rampCompletions: { ...r.stats.rampCompletions } },
      hud: document.getElementById('score').textContent.replace(/\s+/g, ' ').trim(),
    };
  });
async function waitFor(page, pred, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const s = await st(page);
    if (pred(s)) return s;
    if (Date.now() > end) return null;
    await sleep(100);
  }
}
/** 等模擬時間前進 sec 秒（軟體渲染下模擬比牆鐘慢） */
async function waitSim(page, sec) {
  const t0 = (await st(page)).t;
  await waitFor(page, (x) => x.t >= t0 + sec, 60000);
}
/**
 * 在頁面裡直接推進模擬（用目前的輸入狀態），直到條件成立或超過 maxSec（模擬秒）。
 * 不靠畫面幀率：機器負載高時軟體渲染可能只有個位數 fps，又不追補長間隔，模擬會比牆鐘慢幾十倍。
 * 按鍵仍用真的鍵盤；真實主迴圈的時間行為由 test:m2 與冒煙測試驗。
 */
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
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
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
  check('狀態列：任務、進度、結算倍率', /任務 左右高架各一次 0\/1/.test(s.hud) && s.hud.includes('結算 ×1'), s.hud);

  // --- 球保護：真的發球 → 進場出現保護 → 落球不扣球 ---
  // 真的按住空白鍵：蓄力靠模擬時間累積，按住期間也推進模擬
  await page.keyboard.down('Space');
  await waitFor(page, (x) => x.charge > 0, 10000);
  await runUntil(page, (g) => g.sim.charge >= 0.45, 2);
  await page.keyboard.up('Space');
  await waitFor(page, (x) => x.phase !== 'ready', 10000);
  s = await runUntil(page, (g) => g.rules.saveActive, 5);
  if (!s.saveActive) s = null;
  check('空白鍵發球進場 → 開始球保護，狀態列顯示倒數', !!s && /保護 \d+s/.test(s.hud), s?.hud ?? '逾時');
  await page.evaluate(() => window.__gs.game.devPlace([-2.6, 40], [0, 60]));
  s = await runUntil(page, (g) => g.rules.stats.ballSaves === 1 && !!g.sim.readyBall, 5);
  if (!(s.stats.ballSaves === 1 && s.phase === 'ready')) s = null;
  await page.screenshot({ path: `test-results/m3-${channel}-01-ball-save.png` });
  check(
    '保護中落球 → 不扣球輪、回到待發、只保護一次',
    !!s && s.ball === 1 && s.stats.ballsLost === 0 && !s.saveActive,
    s ? `ball=${s.ball} saves=${s.stats.ballSaves} lost=${s.stats.ballsLost}` : '逾時',
  );

  // --- 任務 1：左右高架各一次（高架測試球 4、5）---
  await page.evaluate(() => window.__gs.action('rampLeft')); // 同 4 鍵
  await runUntil(page, (g) => (g.rules.stats.rampCompletions.left ?? 0) >= 1, 10);
  await page.evaluate(() => window.__gs.action('rampRight')); // 同 5 鍵
  await runUntil(page, (g) => g.rules.missionsDone >= 1, 10);
  s = await waitFor(page, (x) => x.missionsDone >= 1 && x.hud.includes('結算 ×2'), 10000);
  await page.screenshot({ path: `test-results/m3-${channel}-02-mission.png` });
  check(
    '左右高架各完成一次 → 任務完成、結算 ×2、換下一個任務',
    !!s && s.bonusX === 2 && s.hud.includes('結算 ×2') && s.hud.includes('彈跳柱 10 次'),
    s ? s.hud : '逾時',
  );

  // --- 任務 2 完成 → 加球（彈跳柱 10 次：直接餵事件，只驗畫面與流程）---
  s = await page.evaluate(() => {
    const g = window.__gs;
    for (let i = 0; i < 10; i++) g.rules.handle({ type: 'bumper', ball: 0, index: 0 }, g.game);
    return null;
  });
  s = await waitFor(page, (x) => x.total === 4 && /球 1\/4/.test(x.hud), 10000);
  check('第 2 個任務完成 → 加一球，狀態列顯示 球 1/4', !!s && /球 1\/4/.test(s.hud) && s.stats.extraBalls === 1, s ? s.hud : '逾時');

  // --- 傾斜：真的連按 ↑（每次等過搖檯冷卻）直到 TILT ---
  // 按住左擋板，從左內回球道送一顆球下來停在擋板上（在檯上才能搖，也不會中途落球）
  await page.keyboard.down('ArrowLeft');
  await waitFor(page, (x) => x.pressed[0], 10000);
  await page.evaluate(() => window.__gs.action('feedLeft')); // 同 6 鍵
  await runUntil(page, () => false, 1.5);
  for (let i = 0; i < 8; i++) {
    const n0 = (await st(page)).nudges;
    await page.keyboard.press('ArrowUp');
    // 等這一幀處理完按鍵（搖檯生效）；生效後立刻看是否已 TILT
    const x = await waitFor(page, (y) => y.nudges > n0 || y.tilted, 10000);
    if (x?.tilted) break;
    await runUntil(page, () => false, 0.65); // 等過搖檯冷卻（左擋板持續按著接球）
  }
  // 左擋板一直按著：TILT 後立刻檢查（球很快會滾落，下一球輪就會解除傾斜）
  const lockState = await st(page);
  const nudgesBefore = lockState.nudges;
  await page.keyboard.press('ArrowUp');
  await sleep(600);
  const afterNudge = await st(page);
  await page.keyboard.up('ArrowLeft');
  s = lockState;
  const warned = s.stats.tiltWarnings;
  check(
    '連續搖檯 → 先警告再 TILT，狀態列顯示',
    s.tilted && warned === 2 && s.hud.includes('TILT'),
    `warnings=${warned} tilted=${s.tilted} | ${s.hud}`,
  );
  await page.screenshot({ path: `test-results/m3-${channel}-03-tilt.png` });
  check(
    'TILT 中：按住擋板不動、搖檯無效',
    lockState.tilted && lockState.pressed[0] === false && afterNudge.tilted && afterNudge.nudges === nudgesBefore,
    `tilted=${lockState.tilted}/${afterNudge.tilted} pressed=${lockState.pressed[0]} nudges ${nudgesBefore}→${afterNudge.nudges}`,
  );
  const ball0 = s.ball;
  const score0 = s.score;
  s = await runUntil(page, (g) => !!g.sim.readyBall && g.rules.ball > 1 && !g.rules.tilted, 10);
  if (!(s.ball === ball0 + 1 && s.phase === 'ready')) s = null;
  check(
    'TILT 的球落下 → 扣一球、沒有結算、下一球恢復正常',
    !!s && !s.tilted && s.lastBonus?.tilted === true && s.score === score0,
    s ? `ball=${s.ball} lastBonus=${JSON.stringify(s.lastBonus)} score ${score0}→${s.score}` : '逾時',
  );

  // --- 一般落球有結算：高架測試球完成一趟後落下（devPlace 不觸發球保護）---
  await page.evaluate(() => window.__gs.action('rampLeft')); // 同 4 鍵
  const target = ball0 + 2;
  s = await runUntil(page, new Function('g', `return g.rules.ball === ${target} && !!g.sim.readyBall`), 15);
  if (!(s.ball === target && s.phase === 'ready')) s = null;
  check(
    '一般落球 → 球輪結算（次數 × 加分 × 倍率）加到分數',
    !!s && s.lastBonus && !s.lastBonus.tilted && s.lastBonus.total > 0 && s.lastBonus.x === 3,
    s ? JSON.stringify(s.lastBonus) : '逾時',
  );

  // --- 打完：結束畫面有本局摘要 ---
  await page.evaluate(() => {
    window.__gs.rules.ball = window.__gs.rules.totalBalls;
  });
  await page.evaluate(() => window.__gs.game.devPlace([-2.6, 40], [0, 60]));
  s = await runUntil(page, (g) => g.rules.state === 'gameOver', 5);
  if (s.state !== 'gameOver') s = null;
  const overText = await page.evaluate(() => document.getElementById('over').textContent.replace(/\s+/g, ' '));
  await page.screenshot({ path: `test-results/m3-${channel}-04-game-over.png` });
  check(
    '結束畫面顯示任務數、結算總分、最多連續、加球',
    !!s && /任務 \d+/.test(overText) && overText.includes('結算 +') && overText.includes('加球 1'),
    overText.trim(),
  );
  check('無 console 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

async function phone(browser, channel) {
  const label = 'Pixel 7 直向';
  console.log(`== ${channel} 手機模擬：${label} ==`);
  report.push(`== ${channel} 手機模擬：${label} ==`);
  const context = await browser.newContext({ ...devices['Pixel 7'], defaultBrowserType: undefined });
  const page = await context.newPage();
  const errors = await open(page);
  await sleep(800);
  // 讓狀態列最長：保護倒數＋警告＋連續都出現
  await page.evaluate(() => {
    const r = window.__gs.rules;
    r.saveUntil = r.time + 9;
    r.tiltWarnings = 1;
    r.combo = 3;
  });
  await sleep(600);
  await page.screenshot({ path: `test-results/m3-${channel}-Pixel-portrait.png` });
  const L = await page.evaluate(() => {
    const r = window.__gs.view.tableScreenRect();
    const sc = document.getElementById('score').getBoundingClientRect();
    const status = document.querySelector('#score .status')?.getBoundingClientRect();
    return {
      r,
      sb: sc.bottom,
      status: status ? { top: status.top, bottom: status.bottom, w: status.width } : null,
      w: innerWidth,
      h: innerHeight,
    };
  });
  check('直向：狀態列可見、在螢幕內', !!L.status && L.status.bottom <= L.sb && L.status.w <= L.w, JSON.stringify(L.status));
  check(
    '直向：狀態列變長後桌面仍在分數列下方、畫面內',
    L.r.top >= L.sb - 2 && L.r.bottom <= L.h && L.r.left >= 0 && L.r.right <= L.w,
    `桌面 ${L.r.left.toFixed(0)},${L.r.top.toFixed(0)}–${L.r.right.toFixed(0)},${L.r.bottom.toFixed(0)}，分數列底 ${L.sb.toFixed(0)}，畫面 ${L.w}×${L.h}`,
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
writeFileSync('test-results/m3-browser.txt', report.join('\n') + '\n');
console.log(failed ? `${failed} 項失敗` : '全部通過');
process.exit(failed ? 1 : 0);
