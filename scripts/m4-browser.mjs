// M4 瀏覽器測試（本機 Chrome / Edge 無頭）：轉輪、鎖球→三球、重力風暴，與手機直向的分數列。
//  桌機：
//   - 分數列有鎖球燈。
//   - 球穿過轉輪 → 計分、轉片真的在轉。
//   - K 點亮鎖球燈 → 左環形高架測試球（4）→ 鎖球：收球、送新球。
//   - 再一次 → 三球（三顆在檯、×3）→ 依序落下只扣一球。
//   - G 開始重力風暴 → 狀態列、格線變色、得分 ×3 → 結束給獎勵、恢復原狀。
//  手機模擬（Pixel 7 直向）：鎖球燈＋三球＋風暴狀態列時，分數列仍在畫面內，桌面在分數列下方。
//
// 用法：先 `npm run dev`，再 `npm run test:m4`（或 node scripts/m4-browser.mjs [網址] [chrome,msedge]）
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
      inPlay: s.balls.filter((b) => b.phase === 'play').length,
      balls: s.balls.length,
      drains: s.counters.drains,
      spins: s.counters.spins,
      turns: s.spinnerTurns,
      score: r.score,
      ball: r.ball,
      state: r.state,
      lockLit: r.lockLit,
      locked: r.locked,
      multiball: r.multiball,
      mbBalls: r.multiballBalls,
      mult: r.multiplier(g.game),
      wizard: r.wizardActive,
      wizardScore: r.wizardScore,
      floorHex: g.view.floorMat.emissive.getHex(),
      stats: { ...r.stats },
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
/**
 * 在頁面裡直接推進模擬，直到條件成立或超過 maxSec（模擬秒）。
 * 不靠畫面幀率：軟體渲染在負載高的機器上可能只有個位數 fps，又不追補長間隔，模擬會比牆鐘慢幾十倍。
 * 這裡驗的是 M4 的規則與畫面狀態；真實主迴圈的時間行為由 test:m2 / test:m3 驗。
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
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // 讓畫面（分數列、轉片、格線顏色）跟上兩幀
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
  check('分數列有鎖球燈（0 顆）', /鎖/.test(s.hud) && !s.lockLit, s.hud);

  // --- 轉輪 ---
  const cfgSp = await page.evaluate(() => window.__gs.cfg.spinner);
  await page.evaluate((sp) => window.__gs.game.devPlace([(sp.x0 + sp.x1) / 2, sp.z + 6], [0, -220]), cfgSp);
  s = await runUntil(page, (g) => g.sim.counters.spins > 0, 1);
  if (!(s.spins > 0)) s = null;
  const turns0 = s?.turns ?? 0;
  await runUntil(page, () => false, 0.1);
  await page.screenshot({ path: `test-results/m4-${channel}-01-spinner.png` });
  const s2 = await st(page);
  check(
    '球往上穿過轉輪 → 轉輪計分、轉片在轉',
    !!s && s.stats.spins > 0 && s.score >= s.stats.spins * 30 && s2.turns !== 0 && s2.turns !== turns0,
    s ? `spins=${s.stats.spins} score=${s.score} turns ${turns0.toFixed(2)}→${s2.turns.toFixed(2)}` : '逾時',
  );

  // --- 鎖球 ---
  await page.keyboard.press('KeyK');
  s = await waitFor(page, (x) => x.lockLit && x.hud.includes('亮'), 5000);
  check('K：鎖球燈亮，分數列顯示「亮」', !!s, s?.hud ?? '逾時');
  await page.evaluate(() => window.__gs.action('rampLeft')); // 同 4 鍵：左環形高架測試球
  s = await runUntil(page, (g) => g.rules.locked === 1, 10);
  await page.screenshot({ path: `test-results/m4-${channel}-02-locked.png` });
  const lockOk = s.locked === 1 && !s.lockLit;
  s = await runUntil(page, (g) => !!g.sim.readyBall && g.sim.balls.length === 1, 5);
  if (!(s.phase === 'ready' && s.balls === 1)) s = null;
  check(
    '鎖球燈亮時完成左環形高架 → 鎖住 1 顆、燈熄、送新球到發射道、不扣球',
    lockOk && !!s && s.ball === 1 && s.stats.ballsLost === 0,
    s ? `locked=${s.locked} phase=${s.phase} ball=${s.ball} drains=${s.drains}` : '逾時',
  );

  // --- 三球 ---
  const d0 = (await st(page)).drains;
  await page.keyboard.press('KeyK');
  await waitFor(page, (x) => x.lockLit, 5000);
  await page.evaluate(() => window.__gs.action('rampLeft'));
  s = await runUntil(page, (g) => g.sim.balls.filter((b) => b.phase === 'play').length === 3, 10);
  if (s.inPlay !== 3) s = null;
  await page.screenshot({ path: `test-results/m4-${channel}-03-three-ball.png` });
  check(
    '第 2 次鎖球 → 三球：三顆在檯、倍率 ×3、分數列顯示三球',
    !!s && s.mbBalls === 3 && s.mult === 3 && s.hud.includes('三球 ×3'),
    s ? `inPlay=${s.inPlay} mult=${s.mult} | ${s.hud}` : '逾時',
  );
  s = await runUntil(page, (g) => g.rules.ball === 2 && !!g.sim.readyBall, 40);
  if (!(s.ball === 2 && s.phase === 'ready')) s = null;
  check(
    '三顆依序落下 → 只扣一個球輪',
    !!s && s.drains - d0 === 3 && s.stats.ballsLost === 1 && !s.multiball,
    s ? `drains+${s.drains - d0} lost=${s.stats.ballsLost}` : '逾時',
  );

  // --- 重力風暴 ---
  await page.keyboard.press('KeyG');
  s = await waitFor(page, (x) => x.wizard && x.hud.includes('重力風暴'), 5000);
  await page.evaluate(() => window.__gs.action('feedLeft')); // 同 6 鍵：內回球道送一顆球，讓畫面有球
  await runUntil(page, () => false, 0.3);
  await page.screenshot({ path: `test-results/m4-${channel}-04-wizard.png` });
  check(
    'G：重力風暴開始，狀態列顯示倒數、格線變洋紅',
    !!s && s.floorHex === 0xff3df0,
    s ? `${s.hud} floor=#${s.floorHex.toString(16)}` : '逾時',
  );
  const w = await page.evaluate(() => {
    const g = window.__gs;
    const before = g.rules.score;
    g.rules.handle({ type: 'bumper', ball: 0, index: 0 }, g.game);
    return g.rules.score - before;
  });
  check('重力風暴中得分 ×3（彈跳柱 100 → 300）', w === 300, `+${w}`);
  // 縮短剩餘時間到 1 秒，等它結束
  await page.evaluate(() => {
    const r = window.__gs.rules;
    r.wizardUntil = r.time + 1;
  });
  s = await runUntil(page, (g) => !g.rules.wizardActive, 3);
  if (s.wizard) s = null;
  check(
    '重力風暴結束 → 給獎勵、格線恢復',
    !!s && s.stats.wizardBonus > 0 && s.floorHex !== 0xff3df0,
    s ? `wizardBonus=${s.stats.wizardBonus} floor=#${s.floorHex.toString(16)}` : '逾時',
  );
  check('無 console 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

async function phone(browser, channel) {
  console.log(`== ${channel} 手機模擬：Pixel 7 直向 ==`);
  report.push(`== ${channel} 手機模擬：Pixel 7 直向 ==`);
  const context = await browser.newContext({ ...devices['Pixel 7'], defaultBrowserType: undefined });
  const page = await context.newPage();
  const errors = await open(page);
  await sleep(800);
  // 分數列最滿：鎖球燈亮＋1 顆鎖住＋三球＋重力風暴
  await page.evaluate(() => {
    const g = window.__gs;
    g.rules.locked = 1;
    g.rules.lockLit = true;
    g.rules.multiball = true;
    g.rules.multiballBalls = 3;
    g.game.devWizard();
  });
  await sleep(800);
  await page.screenshot({ path: `test-results/m4-${channel}-Pixel-portrait.png` });
  const L = await page.evaluate(() => {
    const r = window.__gs.view.tableScreenRect();
    const sc = document.getElementById('score').getBoundingClientRect();
    return {
      r,
      sb: sc.bottom,
      sw: sc.right,
      w: innerWidth,
      h: innerHeight,
      hud: document.getElementById('score').textContent.replace(/\s+/g, ' '),
    };
  });
  check('直向：分數列（鎖球＋三球＋風暴）在畫面內', L.sw <= L.w && L.hud.includes('重力風暴') && L.hud.includes('鎖'), L.hud.trim());
  check(
    '直向：桌面仍在分數列下方、畫面內',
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
writeFileSync('test-results/m4-browser.txt', report.join('\n') + '\n');
console.log(failed ? `${failed} 項失敗` : '全部通過');
process.exit(failed ? 1 : 0);
