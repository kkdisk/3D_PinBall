// 瀏覽器冒煙測試：用本機已安裝的 Chrome / Edge（無頭）打開 dev server，
// 實際送鍵盤事件驗證擋板、蓄力、失焦清鍵、落球送球、高架、雙球、三球結束與重玩、高速批次，並截圖到 test-results/。
//
// 用法：先 `npm run dev`，再 `npm run test:browser`
//       可加參數：node scripts/browser-smoke.mjs http://127.0.0.1:5173/ chrome,msedge
import { chromium } from 'playwright-core';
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

for (const channel of channels) {
  console.log(`\n== ${channel} ==`);
  report.push(`\n== ${channel} ==`);
  let browser;
  try {
    browser = await chromium.launch({ channel, headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  } catch (e) {
    check(`${channel} 啟動`, false, String(e).split('\n')[0]);
    continue;
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.__gs !== undefined, null, { timeout: 30000 });
  // M0／M1 的「落球 → 下一球」驗收不含 M3 球保護（球保護另由 test:m3 驗）
  await page.evaluate(() => {
    window.__gs.cfg.rules.ballSave.seconds = 0;
  });
  await page.mouse.click(640, 300);
  await sleep(500);
  check('版本', true, await page.evaluate(() => navigator.userAgent.match(/(Chrome|Edg)\/[\d.]+/g)?.join(' ')));
  check('WebGL 畫布', await page.evaluate(() => !!document.querySelector('canvas')?.getContext('webgl2')));
  await page.screenshot({ path: `test-results/${channel}-01-ready.png` });

  const st = () =>
    page.evaluate(() => {
      const s = window.__gs.sim;
      const r = window.__gs.rules;
      return {
        phase: s.readyBall ? 'ready' : (s.balls[0]?.phase ?? 'none'),
        balls: s.balls.length,
        rules: {
          score: r.score,
          best: r.best,
          ball: r.ball,
          state: r.state,
          multiball: r.multiball,
          lights: [...r.lights],
          stats: JSON.parse(JSON.stringify(r.stats)),
        },
        charge: s.charge,
        angles: [...s.flipperAngles],
        counters: { ...s.counters },
        last: s.lastLaunchSpeed,
        ctl: window.__gs.input.controls(),
        pressed: window.__gs.input.pressedCount,
      };
    });
  const geom = await page.evaluate(() => window.__gs.sim.geom.flippers.map((f) => [f.restAngle, f.activeAngle]));
  const near = (a, b) => Math.abs(a - b) < 1e-3;
  // 無頭模式用軟體 WebGL，幀率低；擋板狀態用輪詢等待，不靠固定 sleep
  const waitAngles = async (want, ms = 12000) => {
    const t0 = Date.now();
    let s;
    do {
      s = await st();
      if (near(s.angles[0], want[0]) && near(s.angles[1], want[1])) return true;
      await sleep(60);
    } while (Date.now() - t0 < ms);
    return false;
  };
  const [L, R] = [geom[0], geom[1]]; // [rest, active]

  // --- 擋板獨立 / 同按 ---
  await page.keyboard.down('ArrowLeft');
  let s;
  check('只按 ← 左擋板舉起、右擋板不動', await waitAngles([L[1], R[0]]));
  await page.keyboard.up('ArrowLeft');
  await page.keyboard.down('ArrowRight');
  check('只按 → 右擋板舉起、左擋板回落', await waitAngles([L[0], R[1]]));
  await page.keyboard.down('ArrowLeft');
  check('←→ 同按兩擋板皆舉起', await waitAngles([L[1], R[1]]));
  await page.keyboard.up('ArrowLeft');
  await page.keyboard.up('ArrowRight');

  // --- 方向鍵 / 空白鍵不捲動頁面 ---
  const prevented = await page.evaluate(() =>
    ['ArrowLeft', 'ArrowRight', 'Space', 'ArrowDown'].map((code) => {
      const e = new KeyboardEvent('keydown', { code, key: code, cancelable: true, bubbles: true });
      window.dispatchEvent(e);
      window.dispatchEvent(new KeyboardEvent('keyup', { code, key: code, cancelable: true, bubbles: true }));
      return e.defaultPrevented;
    }),
  );
  check('方向鍵/空白鍵 preventDefault（不捲動）', prevented.every(Boolean), JSON.stringify(prevented));

  // --- 失焦清鍵 ---
  await page.keyboard.down('ArrowLeft');
  await page.keyboard.down('Space');
  await sleep(100);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await sleep(100);
  s = await st();
  check(
    '按住 ← + 空白鍵時失焦 → 按鍵狀態清空、擋板回落',
    !s.ctl.left && !s.ctl.launch && s.pressed === 0 && s.phase === 'ready',
    `pressed=${s.pressed} phase=${s.phase}`,
  );
  check('失焦後擋板回到靜止、未誤發球', (await waitAngles([L[0], R[0]])) && (await st()).counters.launches === 0);
  await page.keyboard.up('ArrowLeft');
  await page.keyboard.up('Space');

  // 分頁切走（無頭模式切分頁不會真的變 hidden，所以模擬 visibilitychange → hidden）
  await page.keyboard.down('ArrowRight');
  await sleep(100);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(200);
  s = await st();
  const stuckRight = s.ctl.right;
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const back = await waitAngles([L[0], R[0]]);
  s = await st();
  check('按住 → 時分頁隱藏 (visibilitychange) → 回來右擋板不黏住', !stuckRight && !s.ctl.right && back);
  await page.keyboard.up('ArrowRight');

  // --- 空白鍵蓄力：弱 / 中 / 滿 ---
  const launchSpeeds = [];
  const waitFrames = async (n = 2) => {
    await page.evaluate(
      (count) =>
        new Promise((res) => {
          let left = count;
          const step = () => (--left <= 0 ? res() : requestAnimationFrame(step));
          requestAnimationFrame(step);
        }),
      n,
    );
  };
  const runUntil = async (cond, maxSec, arg = null) => {
    await page.evaluate(
      ({ src, maxSec, arg }) => {
        const g = window.__gs;
        const f = new Function('g', 'arg', `return (${src})(g, arg)`);
        const n = Math.round(maxSec * 120);
        for (let i = 0; i < n && !f(g, arg); i++) g.game.step(g.input.controls());
      },
      { src: cond.toString(), maxSec, arg },
    );
    await waitFrames(2);
    return st();
  };
  for (const target of [0.03, 0.45, 0.99]) {
    await page.evaluate(() => window.__gs.action('reset'));
    const t0 = Date.now();
    while (Date.now() - t0 < 3000 && (await st()).phase !== 'ready') await sleep(30);
    await page.keyboard.down('Space');
    const t1 = Date.now();
    while (Date.now() - t1 < 5000 && (await st()).charge === 0) await sleep(20);
    await runUntil((g, want) => g.sim.charge >= want, 2, target);
    await page.keyboard.up('Space');
    await waitFrames(2);
    const t2 = Date.now();
    while (Date.now() - t2 < 3000 && (await st()).phase === 'ready') await sleep(30);
    s = await st();
    launchSpeeds.push(Math.round(s.last));
  }
  check(
    '空白鍵弱/中/滿蓄力 出球速度遞增',
    launchSpeeds[0] < launchSpeeds[1] && launchSpeeds[1] < launchSpeeds[2],
    launchSpeeds.join(' / ') + ' cm/s',
  );

  // 非待發時按空白鍵無效
  await sleep(300);
  s = await st();
  const launchesBefore = s.counters.launches;
  await page.keyboard.down('Space');
  await sleep(400);
  await page.keyboard.up('Space');
  s = await st();
  check('球不在待發時空白鍵不蓄力、不發球', s.counters.launches === launchesBefore && s.charge === 0, `phase=${s.phase}`);

  const waitFor = async (pred, ms) => {
    const t0 = Date.now();
    do {
      s = await st();
      if (pred(s)) return true;
      await sleep(100);
    } while (Date.now() - t0 < ms);
    return false;
  };

  // --- 落球 → 下一顆球只送一次（真實迴圈，計球輪）---
  await page.keyboard.press('KeyN');
  await waitFrames(2);
  const c0 = (await st()).counters;
  await page.keyboard.press('Digit2');
  await waitFrames(2);
  await runUntil((g, d0) => g.sim.counters.drains > d0, 25, c0.drains);
  await runUntil((g) => !!g.sim.readyBall, 5);
  // 再推進 0.5 秒模擬時間確認不會重複送球
  const tAfterServe = await page.evaluate(() => window.__gs.sim.time);
  await runUntil((g, targetT) => g.sim.time >= targetT, 1, tAfterServe + 0.5);
  s = await st();
  await page.screenshot({ path: `test-results/${channel}-02-after-drain.png` });
  check(
    '中力發球 → 落球 → 只送一顆新球、回到待發、進入第 2 球',
    s.counters.drains - c0.drains === 1 && s.counters.serves - c0.serves === 1 && s.phase === 'ready' && s.rules.ball === 2,
    `drains+${s.counters.drains - c0.drains} serves+${s.counters.serves - c0.serves} phase=${s.phase} ball=${s.rules.ball}`,
  );

  // --- 高架測試球（4 左、5 右）：完成一次、+1000、回到內回球道 ---
  for (const [key, id] of [
    ['Digit4', 'left'],
    ['Digit5', 'right'],
  ]) {
    await page.keyboard.press('KeyN');
    await waitFrames(2);
    const d0 = (await st()).counters.drains;
    await page.keyboard.press(key);
    await waitFrames(2);
    await runUntil((g, rampId) => (g.rules.stats.rampCompletions[rampId] ?? 0) >= 1, 15, id);
    const ok = ((await st()).rules.stats.rampCompletions[id] ?? 0) >= 1;
    await runUntil((g, drainStart) => g.sim.counters.drains > drainStart, 20, d0);
    s = await st();
    check(
      `${key === 'Digit4' ? '4 左環形高架' : '5 右直坡'} 測試球完成一次 +1000`,
      ok && s.rules.stats.rampCompletions[id] === 1 && s.rules.score >= 1000,
      `completions=${JSON.stringify(s.rules.stats.rampCompletions)} score=${s.rules.score}`,
    );
  }

  // --- 搖檯：↑ 對檯上的球作用一次，冷卻中再按無效；A / D 冷卻後可用 ---
  await page.keyboard.press('KeyN');
  await waitFrames(2);
  await page.keyboard.press('Digit6');
  await waitFrames(2);
  const n0 = (await st()).counters.nudges;
  const vz0 = await page.evaluate(() => window.__gs.sim.ballVel().z);
  await page.keyboard.press('ArrowUp');
  await waitFrames(2);
  await page.keyboard.press('KeyA'); // 冷卻中
  await waitFrames(1);
  const n1 = (await st()).counters.nudges;
  // 等冷卻：以模擬時間為準（軟體渲染＋光暈時模擬比牆鐘慢）
  const t0 = await page.evaluate(() => window.__gs.sim.time);
  await runUntil((g, targetT) => g.sim.time > targetT, 2, t0 + 0.7);
  await page.keyboard.press('KeyD');
  await waitFrames(2);
  await waitFor((x) => x.counters.nudges >= n0 + 2, 3000);
  s = await st();
  check(
    '搖檯：↑ 生效一次、冷卻中無效、冷卻後 D 生效',
    n1 - n0 === 1 && s.counters.nudges - n0 === 2,
    `nudges +${n1 - n0} → +${s.counters.nudges - n0}, vz before ${vz0.toFixed(0)}`,
  );

  // --- 雙球：M 三燈全亮 → 5 右坡 → 放出第二顆；兩顆落下只扣一球 ---
  await page.keyboard.press('KeyN');
  await waitFrames(2);
  await page.keyboard.press('KeyL');
  await waitFrames(2);
  s = await st();
  const lit = s.rules.lights.every(Boolean);
  const md0 = s.counters.drains;
  await page.keyboard.press('Digit5');
  await waitFrames(2);
  s = await runUntil((g) => g.rules.multiball && g.sim.balls.length === 2, 15);
  const mbOk = s.rules.multiball && s.balls === 2;
  await page.screenshot({ path: `test-results/${channel}-03-multiball.png` });
  await runUntil((g) => g.rules.ball === 2 && !!g.sim.readyBall, 30);
  s = await st();
  check(
    '三燈＋右坡 → 雙球（兩顆在檯）→ 依序落下只扣一個球輪',
    lit && mbOk && s.rules.stats.multiballStarts === 1 && s.rules.ball === 2 && s.counters.drains - md0 === 2,
    `starts=${s.rules.stats.multiballStarts} drains+${s.counters.drains - md0} ball=${s.rules.ball} score=${s.rules.score}`,
  );

  // --- 第三球落下 → 結束畫面 → Enter 重玩，保留最高分 ---
  const before = await st();
  await page.evaluate(() => {
    window.__gs.rules.ball = 3;
  });
  await page.keyboard.press('Digit2');
  await waitFrames(2);
  s = await runUntil((g) => g.rules.state === 'gameOver', 30);
  const over = s.rules.state === 'gameOver';
  const overVisible = await page.evaluate(
    () =>
      !document.getElementById('over').classList.contains('hidden') && document.getElementById('over').textContent.includes('GAME OVER'),
  );
  await page.screenshot({ path: `test-results/${channel}-04-game-over.png` });
  const finalScore = s.rules.score;
  await page.keyboard.down('Space');
  await waitFrames(2);
  await page.keyboard.up('Space');
  await waitFrames(1);
  const noLaunch = (await st()).counters.launches === s.counters.launches;
  await page.keyboard.press('Enter');
  await waitFrames(2);
  s = await st();
  check(
    '第三球落下 → 結束畫面顯示分數；結束時發射無效；Enter 重玩清分數、保留最高分',
    over &&
      overVisible &&
      noLaunch &&
      s.rules.state === 'playing' &&
      s.rules.score === 0 &&
      s.rules.ball === 1 &&
      s.rules.best >= finalScore &&
      s.rules.best >= before.rules.score &&
      s.phase === 'ready',
    `over=${over} overlay=${overVisible} noLaunch=${noLaunch} final=${finalScore} best=${s.rules.best}`,
  );
  const hudText = await page.evaluate(() => document.getElementById('score').textContent);
  check('計分 HUD 顯示分數、球數、燈號', /球 1\/3/.test(hudText) && hudText.includes('燈'), hudText.replace(/\s+/g, ' ').trim());

  // --- 高速測試球（T）---
  await page.keyboard.press('KeyT');
  await waitFrames(2);
  const tKeyT = await page.evaluate(() => window.__gs.sim.time);
  await runUntil((g, targetT) => g.sim.time >= targetT, 1, tKeyT + 0.35);
  await page.keyboard.press('KeyC');
  await waitFrames(2);
  await page.screenshot({ path: `test-results/${channel}-05-highspeed-colliders.png` });
  await page.keyboard.press('KeyC');
  await waitFrames(1);

  // --- 高速批次（瀏覽器內，與 vitest 同一份程式）---
  const batch = await page.evaluate(async () => {
    const b = await window.__gs.runBatch();
    return { passed: b.passed, runs: b.runs.length, ok: b.runs.filter((r) => r.passed).length, totals: b.totals, ms: b.ms };
  });
  check(
    `瀏覽器內高速批次 ${batch.runs} 次`,
    batch.passed,
    `${batch.ok}/${batch.runs} 通過，落球 ${batch.totals.drains}、送球 ${batch.totals.serves}、穿透 ${batch.totals.tunnels + batch.totals.penetrations}、出界 ${batch.totals.escapes}、卡死 ${batch.totals.stucks}、上下層 ${batch.totals.layerHits}、${Math.round(batch.ms)} ms`,
  );

  s = await st();
  const live = s.counters;
  check(
    '試玩過程中 0 穿牆/嵌入/出界/卡死/上下層誤撞',
    live.tunnels + live.penetrations + live.escapes + live.stucks + live.layerHits === 0,
    JSON.stringify(live),
  );
  const fps = await page.evaluate(
    () =>
      new Promise((res) => {
        let n = 0;
        const t0 = performance.now();
        const f = () => (++n < 30 ? requestAnimationFrame(f) : res(n / ((performance.now() - t0) / 1000)));
        requestAnimationFrame(f);
      }),
  );
  check('無頭軟體渲染幀率（僅供參考）', true, fps.toFixed(1) + ' fps');
  check('無 console 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
}

writeFileSync('test-results/browser-smoke.txt', report.join('\n') + '\n');
console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
process.exit(failed ? 1 : 0);
