/**
 * v0.9.5 核心資料層單元測試：
 * 成就定義與評估、GameRules 遊玩時間累計、LocalPrefs Top 5 分模式排行榜、簽名清洗、舊版遷移與壞資料容錯。
 */
import { describe, expect, it } from 'vitest';
import { ACHIEVEMENTS, evaluateAchievements, type AchievementId } from '../src/game/achievements';
import { GameRules, type RulesHost, type RulesStats } from '../src/game/rules';
import { LEADERBOARD_LIMIT, LocalPrefs, sanitizeInitials, type KeyValueStore, type LeaderboardEntry } from '../src/platform/storage';
import { getTableConfig, modernTableConfig } from '../src/tableConfig';

class MemStore implements KeyValueStore {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

const makeEntry = (score: number, initials = 'JML', extra: Partial<LeaderboardEntry> = {}): LeaderboardEntry => ({
  initials,
  score,
  date: '2026-12-16',
  maxCombo: 2,
  missions: 1,
  playSeconds: 95,
  ...extra,
});

const emptyStats = (): RulesStats => ({
  ballsLost: 0,
  multiballStarts: 0,
  rampCompletions: {},
  skillShots: 0,
  targetHits: 0,
  bumperHits: 0,
  slingshotHits: 0,
  rolloverHits: 0,
  rolloverClears: 0,
  dropBankClears: 0,
  kickbacks: 0,
  ballSaves: 0,
  tiltWarnings: 0,
  tilts: 0,
  missionsCompleted: 0,
  extraBalls: 0,
  maxCombo: 0,
  bonusTotal: 0,
  spins: 0,
  locks: 0,
  multiball3Starts: 0,
  wizardStarts: 0,
  wizardBonus: 0,
  jackpots: 0,
  superJackpots: 0,
  playSeconds: 0,
});

class DummyHost implements RulesHost {
  ballsOnTable() {
    return 0;
  }
  resetTargets() {}
  ballsInPlay() {
    return 0;
  }
  scheduleServe() {}
  releaseExtraBall() {}
  lockBall() {}
}

describe('v0.9.5 成就系統與純評估函式', () => {
  it('定義完整 8 項繁體中文成就且各自對應正確條件', () => {
    expect(ACHIEVEMENTS).toHaveLength(8);
    expect(ACHIEVEMENTS.map((a) => a.title)).toEqual([
      '高架初航',
      '技巧大師',
      '連擊節奏',
      '雙星齊發',
      '三球制霸',
      '大獎獵人',
      '風暴倖存者',
      '五萬俱樂部',
    ]);

    expect(evaluateAchievements(0, emptyStats())).toEqual([]);

    const cases: Array<{ id: AchievementId; score: number; patch: Partial<RulesStats> }> = [
      { id: 'first_ramp', score: 1000, patch: { rampCompletions: { left: 1 } } },
      { id: 'skill_master', score: 500, patch: { skillShots: 1 } },
      { id: 'combo_3', score: 2000, patch: { maxCombo: 3 } },
      { id: 'multiball_2', score: 3000, patch: { multiballStarts: 1 } },
      { id: 'multiball_3', score: 4000, patch: { multiball3Starts: 1 } },
      { id: 'jackpot_hunter', score: 5000, patch: { jackpots: 1 } },
      { id: 'wizard_survivor', score: 6000, patch: { wizardStarts: 1 } },
      { id: 'score_50k', score: 50_000, patch: {} },
    ];

    for (const c of cases) {
      const stats = { ...emptyStats(), ...c.patch };
      expect(evaluateAchievements(c.score, stats)).toEqual([c.id]);
    }

    // 邊界測試：差一點不達標
    expect(evaluateAchievements(49_999, { ...emptyStats(), maxCombo: 2, rampCompletions: { right: 0 } })).toEqual([]);

    // 同時達標多項
    const multi = evaluateAchievements(62_000, {
      ...emptyStats(),
      rampCompletions: { right: 2 },
      skillShots: 1,
      maxCombo: 4,
      jackpots: 2,
    });
    expect(multi).toEqual(['first_ramp', 'skill_master', 'combo_3', 'jackpot_hunter', 'score_50k']);
  });
});

describe('v0.9.5 遊戲規則遊玩時間統計', () => {
  it('playSeconds 僅於 playing 狀態且 dt > 0 時累計，gameOver 停止，reset() 歸零', () => {
    const cfg = getTableConfig('modern', 'standard');
    const rules = new GameRules(cfg);
    const host = new DummyHost();

    expect(rules.stats.playSeconds).toBe(0);
    rules.tick(1.5);
    rules.tick(2.25);
    rules.tick(0);
    rules.tick(-1);
    expect(rules.stats.playSeconds).toBeCloseTo(3.75, 6);

    // 耗盡球數進入 gameOver
    for (let i = 0; i < cfg.rules.ballsPerGame; i++) {
      rules.handle({ type: 'drain', ball: 1, escaped: false }, host);
    }
    expect(rules.state).toBe('gameOver');
    const finalSeconds = rules.stats.playSeconds;
    rules.tick(10);
    expect(rules.stats.playSeconds).toBeCloseTo(finalSeconds, 6);

    // reset() 歸零並可重新累計
    rules.reset();
    expect(rules.state).toBe('playing');
    expect(rules.stats.playSeconds).toBe(0);
    rules.tick(0.5);
    expect(rules.stats.playSeconds).toBeCloseTo(0.5, 6);
  });
});

describe('v0.9.5 Top 5 排行榜、簽名與持久化', () => {
  it('sanitizeInitials 正確清洗與回退預設值 AAA', () => {
    expect(sanitizeInitials('  ab1  ')).toBe('AB1');
    expect(sanitizeInitials('a!b@c#d')).toBe('ABC');
    expect(sanitizeInitials('xy')).toBe('XY');
    expect(sanitizeInitials('   ')).toBe('AAA');
    expect(sanitizeInitials('!@#$')).toBe('AAA');
    expect(sanitizeInitials('9z0q')).toBe('9Z0');
  });

  it('依分數降冪排序、Top 5 上限淘汰、分模式獨立隔離並同步最高分', () => {
    const store = new MemStore();
    const prefs = new LocalPrefs(store);
    expect(LEADERBOARD_LIMIT).toBe(5);
    expect(prefs.lastInitials).toBe('AAA');

    // 依序塞入亂序分數共 6 筆至 modern:standard
    const r1 = prefs.submitLeaderboard('modern', 'standard', makeEntry(10_000, ' p1 '));
    expect(r1.rank).toBe(1);
    expect(prefs.lastInitials).toBe('P1');

    const r2 = prefs.submitLeaderboard('modern', 'standard', makeEntry(30_000, 'ace'));
    expect(r2.rank).toBe(1);

    const r3 = prefs.submitLeaderboard('modern', 'standard', makeEntry(20_000, 'bob'));
    expect(r3.rank).toBe(2);

    prefs.submitLeaderboard('modern', 'standard', makeEntry(15_000, 'cat'));
    prefs.submitLeaderboard('modern', 'standard', makeEntry(5_000, 'dog'));

    // 已滿 5 筆：大於第 5 名 (5,000) 才可入榜
    expect(prefs.qualifiesForLeaderboard('modern', 0, 'standard')).toBe(false);
    expect(prefs.qualifiesForLeaderboard('modern', 5_000, 'standard')).toBe(false);
    expect(prefs.qualifiesForLeaderboard('modern', 5_001, 'standard')).toBe(true);

    // 未入榜成績提交應回傳 -1 且不改動榜單或 lastInitials
    prefs.setLastInitials('SAV');
    const rejected = prefs.submitLeaderboard('modern', 'standard', makeEntry(4_000, 'noo'));
    expect(rejected.rank).toBe(-1);
    expect(prefs.lastInitials).toBe('SAV');

    // 擠進第 4 名，淘汰原本的 5,000
    const r6 = prefs.submitLeaderboard('modern', 'standard', makeEntry(12_000, 'fox'));
    expect(r6.rank).toBe(4);
    expect(r6.entries.map((e) => [e.initials, e.score])).toEqual([
      ['ACE', 30_000],
      ['BOB', 20_000],
      ['CAT', 15_000],
      ['FOX', 12_000],
      ['P1', 10_000],
    ]);

    // 驗證與 offerBestFor / best 同步
    expect(prefs.bestFor('modern', 'standard')).toBe(30_000);
    expect(prefs.best).toBe(30_000);

    // 驗證分模式獨立隔離（classic:standard 與 modern:expert 皆不受影響）
    expect(prefs.leaderboardFor('classic', 'standard')).toEqual([]);
    expect(prefs.leaderboardFor('modern', 'expert')).toEqual([]);
    expect(prefs.qualifiesForLeaderboard('modern', 1, 'expert')).toBe(true);
    prefs.submitLeaderboard('modern', 'expert', makeEntry(42_000, 'exp'));

    // 修改指定名次簽名並同步 lastInitials
    const updated = prefs.updateLeaderboardInitials('modern', 'standard', 2, ' z9 ');
    expect(updated[1].initials).toBe('Z9');
    expect(prefs.lastInitials).toBe('Z9');
    // 超出名次範圍應安全無效
    expect(prefs.updateLeaderboardInitials('modern', 'standard', 6, 'xxx')[1].initials).toBe('Z9');

    // leaderboardFor 回傳淺拷貝，外部修改不污染內部
    const copy = prefs.leaderboardFor('modern', 'standard');
    copy[0].score = 999_999;
    copy.pop();
    expect(prefs.leaderboardFor('modern', 'standard')).toHaveLength(5);
    expect(prefs.leaderboardFor('modern', 'standard')[0].score).toBe(30_000);

    // 重新載入驗證持久化
    const reloaded = new LocalPrefs(store);
    expect(reloaded.leaderboardFor('modern', 'standard').map((e) => e.initials)).toEqual(['ACE', 'Z9', 'CAT', 'FOX', 'P1']);
    expect(reloaded.leaderboardFor('modern', 'expert').map((e) => e.score)).toEqual([42_000]);
    expect(reloaded.lastInitials).toBe('Z9');
  });

  it('舊版 bestByTable 與 bestByMode 自動遷移為 OLD 第 1 筆紀錄', () => {
    const store = new MemStore();
    store.setItem(
      'gravity-station.v1',
      JSON.stringify({
        best: 48_000,
        bestByTable: { classic: 9_500, modern: 25_000 },
        bestByMode: { 'modern:expert': 48_000 },
        tablePreset: 'modern',
      }),
    );

    const prefs = new LocalPrefs(store);
    expect(prefs.leaderboardFor('classic', 'standard')).toEqual([
      { initials: 'OLD', score: 9_500, date: '', maxCombo: 1, missions: 0, playSeconds: 0 },
    ]);
    expect(prefs.leaderboardFor('modern', 'standard')).toEqual([
      { initials: 'OLD', score: 25_000, date: '', maxCombo: 1, missions: 0, playSeconds: 0 },
    ]);
    expect(prefs.leaderboardFor('modern', 'expert')).toEqual([
      { initials: 'OLD', score: 48_000, date: '', maxCombo: 1, missions: 0, playSeconds: 0 },
    ]);
    expect(prefs.leaderboardFor('classic', 'casual')).toEqual([]);
  });

  it('成就解鎖去重寫入與壞資料安全容錯', () => {
    const store = new MemStore();
    store.setItem(
      'gravity-station.v1',
      JSON.stringify({
        best: 12_000,
        bestByTable: { classic: 12_000, modern: 0 },
        lastInitials: '   ',
        leaderboards: {
          'modern:standard': 'corrupted-not-array',
          'classic:expert': [null, { initials: 'bad!!', score: -50 }, { initials: 'ok1', score: 7777.8, maxCombo: -3 }],
        },
        achievements: ['first_ramp', 'unknown_id', 123, 'first_ramp', 'combo_3'],
      }),
    );

    const prefs = new LocalPrefs(store);
    expect(prefs.lastInitials).toBe('AAA');
    // classic:standard 因舊 bestByTable 有 12_000 且無有效 leaderboards，仍安全遷移
    expect(prefs.leaderboardFor('classic', 'standard')[0]).toMatchObject({ initials: 'OLD', score: 12_000 });
    expect(prefs.leaderboardFor('modern', 'standard')).toEqual([]);
    expect(prefs.leaderboardFor('classic', 'expert')).toEqual([
      { initials: 'OK1', score: 7777, date: '', maxCombo: 0, missions: 0, playSeconds: 0 },
    ]);
    expect(prefs.unlockedAchievements).toEqual(['first_ramp', 'combo_3']);

    // 去重解鎖：只回傳本次新解鎖
    const newly1 = prefs.unlockAchievements(['first_ramp', 'skill_master', 'skill_master', 'score_50k']);
    expect(newly1).toEqual(['skill_master', 'score_50k']);
    expect(prefs.unlockedAchievements).toEqual(['first_ramp', 'combo_3', 'skill_master', 'score_50k']);

    const newly2 = prefs.unlockAchievements(['skill_master', 'combo_3']);
    expect(newly2).toEqual([]);

    // 完全損壞的非預期型別（leaderboards 為陣列、achievements 為字串）不拋錯
    const broken = new MemStore();
    broken.setItem(
      'gravity-station.v1',
      JSON.stringify({
        leaderboards: [1, 2, 3],
        achievements: 'not-an-array',
      }),
    );
    const safe = new LocalPrefs(broken);
    expect(safe.leaderboardFor(modernTableConfig.preset, 'standard')).toEqual([]);
    expect(safe.unlockedAchievements).toEqual([]);
  });
});
