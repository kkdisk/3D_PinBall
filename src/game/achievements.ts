import type { RulesStats } from './rules';

/** 所有可解鎖成就的識別碼 */
export type AchievementId =
  | 'first_ramp'
  | 'skill_master'
  | 'combo_3'
  | 'multiball_2'
  | 'multiball_3'
  | 'jackpot_hunter'
  | 'wizard_survivor'
  | 'score_50k';

/** 單項成就的靜態定義與達成條件 */
export interface AchievementDef {
  readonly id: AchievementId;
  readonly title: string;
  readonly desc: string;
  readonly icon: string;
  readonly check: (score: number, stats: RulesStats) => boolean;
}

/** Gravity Station 全數成就清單（共 8 項） */
export const ACHIEVEMENTS: readonly AchievementDef[] = [
  {
    id: 'first_ramp',
    title: '高架初航',
    desc: '單局內任一高架完成至少 1 次',
    icon: '🚀',
    check: (_score, stats) => Object.values(stats.rampCompletions).some((count) => count >= 1),
  },
  {
    id: 'skill_master',
    title: '技巧大師',
    desc: '單局內完成至少 1 次技巧路線',
    icon: '🎯',
    check: (_score, stats) => stats.skillShots >= 1,
  },
  {
    id: 'combo_3',
    title: '連擊節奏',
    desc: '單局內高架最高連續數達 3 次以上',
    icon: '⚡',
    check: (_score, stats) => stats.maxCombo >= 3,
  },
  {
    id: 'multiball_2',
    title: '雙星齊發',
    desc: '單局內啟動至少 1 次雙球模式',
    icon: '✨',
    check: (_score, stats) => stats.multiballStarts >= 1,
  },
  {
    id: 'multiball_3',
    title: '三球制霸',
    desc: '單局內啟動至少 1 次三球模式',
    icon: '☄️',
    check: (_score, stats) => stats.multiball3Starts >= 1,
  },
  {
    id: 'jackpot_hunter',
    title: '大獎獵人',
    desc: '單局內獲得至少 1 次大獎',
    icon: '💎',
    check: (_score, stats) => stats.jackpots >= 1,
  },
  {
    id: 'wizard_survivor',
    title: '風暴倖存者',
    desc: '單局內啟動至少 1 次重力風暴',
    icon: '🌀',
    check: (_score, stats) => stats.wizardStarts >= 1,
  },
  {
    id: 'score_50k',
    title: '五萬俱樂部',
    desc: '單局總分達到 50,000 分以上',
    icon: '🏆',
    check: (score) => score >= 50_000,
  },
] as const;

/** 依單局分數與統計資料，評估所有達成條件的成就識別碼（純函式） */
export function evaluateAchievements(score: number, stats: RulesStats): AchievementId[] {
  return ACHIEVEMENTS.filter((def) => def.check(score, stats)).map((def) => def.id);
}
