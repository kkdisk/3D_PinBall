// 視覺檢查用：舉起右擋板接住球（類似實際遊玩畫面），開光暈截全圖與球的特寫
// node scripts/ball-closeup.mjs [輸出前綴]   （需先 npm run dev）
import { chromium } from 'playwright-core';
const pre = process.argv[2] ?? 'test-results/ball';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
const p = await (await b.newContext({ viewport: { width: 950, height: 860 } })).newPage();
await p.goto('http://127.0.0.1:5173/?fx=high');
await p.waitForFunction(() => window.__gs !== undefined);
await p.mouse.click(475, 400);
await p.keyboard.down('ArrowRight');
await new Promise((r) => setTimeout(r, 500));
await p.evaluate(() => window.__gs.game.devPlace([13, 28], [0, 0]));
await new Promise((r) => setTimeout(r, 4000));
const pt = await p.evaluate(() => {
  const v = window.__gs.view;
  const [m] = v.balls.values();
  if (!m) return null;
  const w = m.getWorldPosition(m.position.clone()).project(v.camera);
  return { x: ((w.x + 1) / 2) * innerWidth, y: ((1 - w.y) / 2) * innerHeight };
});
await p.screenshot({ path: `${pre}-full.png` });
if (pt)
  await p.screenshot({
    path: `${pre}-zoom.png`,
    clip: { x: Math.max(0, pt.x - 140), y: Math.max(0, pt.y - 100), width: 280, height: 200 },
  });
console.log('saved', pre, pt);
await b.close();
