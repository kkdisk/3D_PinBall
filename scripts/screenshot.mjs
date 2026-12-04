// 截一張目前畫面：node scripts/screenshot.mjs [輸出檔] [寬] [高]
import { chromium } from 'playwright-core';
const out = process.argv[2] ?? 'test-results/screenshot.png';
const w = Number(process.argv[3] ?? 1280);
const h = Number(process.argv[4] ?? 860);
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage();
await p.goto(process.argv[5] ?? 'http://127.0.0.1:5173/');
await p.waitForFunction(() => window.__gs !== undefined);
await new Promise((r) => setTimeout(r, 1500));
await p.screenshot({ path: out });
await b.close();
console.log('saved', out);
