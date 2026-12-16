/**
 * 遊戲平衡測試 CLI 報表：
 * 使用專案內建 Vite SSR 載入 TypeScript 無頭模擬模組，平行執行各難度／檯面 200 球輪對照，
 * 並輸出終端機摘要與 test-results/balance-report.{md,json}。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

function parseArgStr(name) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

function parseArgInt(name, fallback) {
  const raw = parseArgStr(name);
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const runs = parseArgInt('runs', 200);
const seed = parseArgInt('seed', 20261216);
const only = parseArgStr('only');

if (only) {
  const [preset, difficulty = 'standard'] = only.split(':');
  const server = await createServer({
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'error',
  });
  try {
    const { initRapier } = await server.ssrLoadModule('/src/sim/physics.ts');
    const { runBalanceSuite } = await server.ssrLoadModule('/src/sim/balance.ts');
    await initRapier();
    const res = runBalanceSuite({ preset, difficulty, runs, seed });
    process.stdout.write(`__BALANCE_JSON__${JSON.stringify(res)}\n`);
  } finally {
    await server.close();
  }
  process.exit(0);
}

const pct = (v) => `${(v * 100).toFixed(1)}%`;
const num = (v, d = 1) => v.toFixed(d);

const modeLabels = {
  'modern:casual': '進化版 · 休閒 (casual)',
  'modern:standard': '進化版 · 標準 (standard)',
  'modern:expert': '進化版 · 專家 (expert)',
  'classic:standard': '經典版 · 標準 (standard)',
};

const matrix = [
  { preset: 'modern', difficulty: 'casual' },
  { preset: 'modern', difficulty: 'standard' },
  { preset: 'modern', difficulty: 'expert' },
  { preset: 'classic', difficulty: 'standard' },
];

const scriptPath = fileURLToPath(import.meta.url);
const tStartAll = Date.now();

function runWorker(item) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, `--only=${item.preset}:${item.difficulty}`, `--runs=${runs}`, `--seed=${seed}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Worker ${item.preset}:${item.difficulty} exited with ${code}: ${stderr || stdout}`));
        return;
      }
      const line = stdout.split(/\r?\n/).find((l) => l.startsWith('__BALANCE_JSON__'));
      if (!line) {
        reject(new Error(`Worker ${item.preset}:${item.difficulty} missing JSON output: ${stdout}`));
        return;
      }
      resolve(JSON.parse(line.slice('__BALANCE_JSON__'.length)));
    });
  });
}

const results = await Promise.all(matrix.map(runWorker));
const totalWallSeconds = (Date.now() - tStartAll) / 1000;

const lines = [
  `# Gravity Station 遊戲平衡實測報表（${runs} 球輪／種子 ${seed}，平行耗時 ${num(totalWallSeconds)}s）`,
  '',
  '| 模式 | 總落球 | 左 Outlane 率 | 右 Outlane 率 | 總 Outlane 率 | 中央落球率 | 球保護救球率 | 護盾觸發／成功 | 平均存活 | 中位存活 | 平均擋板擊球 | 平均得分 | 中位得分 | 嚴重違規 | 擋板單幀重疊／掃軸 | 單組耗時 |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
];

for (const r of results) {
  const kbText = r.kickbackTriggers > 0 ? `${r.kickbackTriggers} / ${r.kickbackSaves} (${pct(r.kickbackSuccessRate ?? 0)})` : '0 / 0 (-)';
  const flipperText = `${r.violations.flipperPenetrations} / ${r.violations.flipperTunnels}`;
  lines.push(
    `| ${modeLabels[`${r.preset}:${r.difficulty}`]} | ${r.totalDrains} | ${pct(r.leftOutlaneRate)} (${r.leftOutlaneDrains}) | ${pct(r.rightOutlaneRate)} (${r.rightOutlaneDrains}) | ${pct(r.outlaneRate)} | ${pct(r.centerRate)} | ${pct(r.ballSaveRate)} (${r.ballSaves}/${r.runs}) | ${kbText} | ${num(r.avgSurvivalSeconds)}s | ${num(r.medianSurvivalSeconds)}s | ${num(r.avgFlipperHits)} | ${Math.round(r.avgScore).toLocaleString()} | ${Math.round(r.medianScore).toLocaleString()} | ${r.violations.criticalTotal} | ${flipperText} | ${num(r.ms / 1000)}s |`,
  );
}

lines.push(
  '',
  '> 說明：「嚴重違規」涵蓋靜態穿牆（`staticTunnels`）、靜態嵌入（`staticPenetrations`）、出界（`escapes`）、卡死（`stucks`）與上下層誤撞（`layerHits`），須嚴格為 0；「擋板單幀重疊／掃軸」係 2000°/s 高速運動學擋板於基準與進化檯面共有的觀測指標，列為後續物理微調基線。',
);

const md = `${lines.join('\n')}\n`;
mkdirSync('test-results', { recursive: true });
writeFileSync('test-results/balance-report.md', md, 'utf8');
writeFileSync(
  'test-results/balance-report.json',
  JSON.stringify({ generatedAt: new Date().toISOString(), runs, seed, totalWallSeconds, results }, null, 2),
  'utf8',
);

console.log(md);

const anyFail = results.some((r) => !r.passed || r.violations.criticalTotal > 0);
if (anyFail) {
  console.error('平衡測試未達安全性標準，請檢查 violations 明細。');
  process.exitCode = 1;
}
