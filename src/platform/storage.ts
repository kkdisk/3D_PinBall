import { ACHIEVEMENTS, type AchievementId } from '../game/achievements';
import { parseDifficulty, type Difficulty, type TablePreset } from '../tableConfig';

/**
 * 本機保存：最高分（依「檯面 × 難度」分開保存並相容舊版資料）、分模式 Top 5 排行榜、
 * 最後簽名、已解鎖成就、靜音、音量、BGM、畫質與震動設定。
 * （localStorage；無痕模式或被封鎖時安靜退回記憶體）。
 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type ModeKey = `${TablePreset}:${Difficulty}`;

/** 每個模式排行榜保留的最高名次筆數 */
export const LEADERBOARD_LIMIT = 5;

/** 單筆排行榜紀錄 */
export interface LeaderboardEntry {
  initials: string;
  score: number;
  date: string;
  maxCombo: number;
  missions: number;
  playSeconds: number;
}

const KEY = 'gravity-station.v1';
const PRESETS: readonly TablePreset[] = ['classic', 'modern'];
const DIFFICULTIES_LIST: readonly Difficulty[] = ['casual', 'standard', 'expert'];
const VALID_ACHIEVEMENTS = new Set<AchievementId>(ACHIEVEMENTS.map((a) => a.id));

interface Saved {
  best: number;
  bestByTable: { classic: number; modern: number };
  bestByMode: Partial<Record<ModeKey, number>>;
  lastInitials: string;
  leaderboards: Partial<Record<ModeKey, LeaderboardEntry[]>>;
  achievements: AchievementId[];
  tablePreset: TablePreset;
  difficulty: Difficulty;
  muted: boolean;
  volume: number;
  bgmVolume: number;
  haptics: boolean;
  bloom: boolean | null;
  reducedMotion: boolean | null;
}

const cleanScore = (n: unknown): number => {
  const num = Number(n);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
};

const cleanNonNegInt = (n: unknown): number => {
  const num = Number(n);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : 0;
};

const cleanNonNegNumber = (n: unknown): number => {
  const num = Number(n);
  return Number.isFinite(num) && num >= 0 ? num : 0;
};

const modeKey = (preset: TablePreset, difficulty: Difficulty): ModeKey => `${preset}:${difficulty}`;

/**
 * 清洗 3 字街機簽名：去除前後空白並轉大寫，僅保留 A-Z 與 0-9 最多 3 字元，若為空則回傳 'AAA'。
 */
export function sanitizeInitials(raw: string): string {
  const source = typeof raw === 'string' ? raw : '';
  const cleaned = source
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 3);
  return cleaned.length > 0 ? cleaned : 'AAA';
}

function cleanEntry(raw: unknown): LeaderboardEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const score = cleanScore(r.score);
  if (score <= 0) return null;
  return {
    initials: sanitizeInitials(typeof r.initials === 'string' ? r.initials : ''),
    score,
    date: typeof r.date === 'string' ? r.date : '',
    maxCombo: cleanNonNegInt(r.maxCombo),
    missions: cleanNonNegInt(r.missions),
    playSeconds: cleanNonNegNumber(r.playSeconds),
  };
}

function cloneEntries(entries: readonly LeaderboardEntry[]): LeaderboardEntry[] {
  return entries.map((e) => ({ ...e }));
}

export class LocalPrefs {
  private data: Saved = {
    best: 0,
    bestByTable: { classic: 0, modern: 0 },
    bestByMode: {},
    lastInitials: 'AAA',
    leaderboards: {},
    achievements: [],
    tablePreset: 'modern',
    difficulty: 'standard',
    muted: false,
    volume: 1,
    bgmVolume: 0.55,
    haptics: true,
    bloom: null,
    reducedMotion: null,
  };
  /** 最近一次寫入是否成功（HUD／測試用） */
  persisted = false;

  constructor(private readonly store: KeyValueStore | null = defaultStore()) {
    try {
      const raw = this.store?.getItem(KEY);
      if (raw) {
        const v = JSON.parse(raw) as Partial<Saved>;
        const legacyBest = cleanScore(v.best);
        const byTable = v.bestByTable && typeof v.bestByTable === 'object' ? v.bestByTable : undefined;
        const classicBest = Math.max(byTable ? cleanScore(byTable.classic) : legacyBest, byTable ? 0 : legacyBest);
        const modernBest = byTable ? cleanScore(byTable.modern) : 0;

        const bestByMode: Partial<Record<ModeKey, number>> = {};
        if (v.bestByMode && typeof v.bestByMode === 'object') {
          for (const preset of PRESETS) {
            for (const diff of DIFFICULTIES_LIST) {
              const k = modeKey(preset, diff);
              const val = cleanScore((v.bestByMode as Record<string, unknown>)[k]);
              if (val > 0) bestByMode[k] = val;
            }
          }
        }
        // 將舊版經典／進化版紀錄自動遷移至 standard 難度榜（取較高者）
        const migratedClassic = Math.max(bestByMode['classic:standard'] ?? 0, classicBest);
        const migratedModern = Math.max(bestByMode['modern:standard'] ?? 0, modernBest);
        if (migratedClassic > 0) bestByMode['classic:standard'] = migratedClassic;
        if (migratedModern > 0) bestByMode['modern:standard'] = migratedModern;

        this.data.bestByTable = { classic: migratedClassic, modern: migratedModern };
        this.data.bestByMode = bestByMode;
        const modeMax = Math.max(0, ...Object.values(bestByMode).map((x) => x ?? 0));
        this.data.best = Math.max(legacyBest, migratedClassic, migratedModern, modeMax);

        this.data.lastInitials = typeof v.lastInitials === 'string' ? sanitizeInitials(v.lastInitials) : 'AAA';

        // 讀取並清洗排行榜，或由舊版最高分自動遷移第 1 筆紀錄
        const leaderboards: Partial<Record<ModeKey, LeaderboardEntry[]>> = {};
        const rawBoards = v.leaderboards && typeof v.leaderboards === 'object' && !Array.isArray(v.leaderboards) ? v.leaderboards : null;
        for (const preset of PRESETS) {
          for (const diff of DIFFICULTIES_LIST) {
            const k = modeKey(preset, diff);
            const rawList = rawBoards ? (rawBoards as Record<string, unknown>)[k] : undefined;
            if (Array.isArray(rawList)) {
              const cleaned = rawList
                .map((item) => cleanEntry(item))
                .filter((item): item is LeaderboardEntry => item !== null)
                .sort((a, b) => b.score - a.score)
                .slice(0, LEADERBOARD_LIMIT);
              if (cleaned.length > 0) {
                leaderboards[k] = cleaned;
                continue;
              }
            }
            const oldBest = bestByMode[k] ?? 0;
            if (oldBest > 0) {
              leaderboards[k] = [
                {
                  initials: 'OLD',
                  score: oldBest,
                  date: '',
                  maxCombo: 1,
                  missions: 0,
                  playSeconds: 0,
                },
              ];
            }
          }
        }
        this.data.leaderboards = leaderboards;

        // 讀取並清洗成就陣列（去重、忽略非預期型別與未知 ID）
        const achievements: AchievementId[] = [];
        const seenAchievements = new Set<AchievementId>();
        if (Array.isArray(v.achievements)) {
          for (const item of v.achievements) {
            if (typeof item === 'string' && VALID_ACHIEVEMENTS.has(item as AchievementId)) {
              const id = item as AchievementId;
              if (!seenAchievements.has(id)) {
                seenAchievements.add(id);
                achievements.push(id);
              }
            }
          }
        }
        this.data.achievements = achievements;

        this.data.tablePreset = v.tablePreset === 'classic' || v.tablePreset === 'modern' ? v.tablePreset : 'modern';
        this.data.difficulty = parseDifficulty(v.difficulty) ?? 'standard';
        this.data.muted = v.muted === true;
        const vol = Number(v.volume);
        this.data.volume = Number.isFinite(vol) ? Math.min(1, Math.max(0, vol)) : 1;
        const bgm = Number(v.bgmVolume);
        this.data.bgmVolume = Number.isFinite(bgm) ? Math.min(1, Math.max(0, bgm)) : 0.55;
        this.data.haptics = typeof v.haptics === 'boolean' ? v.haptics : true;
        this.data.bloom = typeof v.bloom === 'boolean' ? v.bloom : null;
        this.data.reducedMotion = typeof v.reducedMotion === 'boolean' ? v.reducedMotion : null;
        this.persisted = true;
      }
    } catch {
      // 壞掉的資料或讀不到：當作沒有
    }
  }

  get best(): number {
    return this.data.best;
  }

  bestFor(preset: TablePreset, difficulty: Difficulty = 'standard'): number {
    const val = this.data.bestByMode[modeKey(preset, difficulty)];
    if (val !== undefined) return val;
    return difficulty === 'standard' ? this.data.bestByTable[preset] : 0;
  }

  get lastInitials(): string {
    return this.data.lastInitials;
  }

  setLastInitials(raw: string): void {
    this.data.lastInitials = sanitizeInitials(raw);
    this.write();
  }

  /** 取得指定模式排行榜（回傳淺拷貝陣列） */
  leaderboardFor(preset: TablePreset, difficulty: Difficulty = 'standard'): LeaderboardEntry[] {
    const list = this.data.leaderboards[modeKey(preset, difficulty)];
    return list ? cloneEntries(list) : [];
  }

  /** 判斷分數是否可進入指定模式 Top 5 排行榜 */
  qualifiesForLeaderboard(preset: TablePreset, score: number, difficulty: Difficulty = 'standard'): boolean {
    const clean = cleanScore(score);
    if (clean <= 0) return false;
    const list = this.data.leaderboards[modeKey(preset, difficulty)] ?? [];
    if (list.length < LEADERBOARD_LIMIT) return true;
    return clean > list[LEADERBOARD_LIMIT - 1].score;
  }

  /** 提交成績至指定模式 Top 5 排行榜；回傳名次 1..5，未入榜回傳 -1 */
  submitLeaderboard(preset: TablePreset, difficulty: Difficulty, entry: LeaderboardEntry): { rank: number; entries: LeaderboardEntry[] } {
    const cleaned = cleanEntry(entry);
    if (!cleaned) {
      return { rank: -1, entries: this.leaderboardFor(preset, difficulty) };
    }
    const key = modeKey(preset, difficulty);
    const current = this.data.leaderboards[key] ?? [];
    const sorted = [...current, cleaned].sort((a, b) => b.score - a.score).slice(0, LEADERBOARD_LIMIT);
    const idx = sorted.indexOf(cleaned);
    if (idx === -1) {
      return { rank: -1, entries: this.leaderboardFor(preset, difficulty) };
    }

    this.data.leaderboards[key] = sorted;
    this.data.lastInitials = cleaned.initials;
    if (!this.offerBestFor(preset, cleaned.score, difficulty)) {
      this.write();
    }
    return { rank: idx + 1, entries: cloneEntries(sorted) };
  }

  /** 修改指定名次 1..5 的簽名並更新 lastInitials */
  updateLeaderboardInitials(preset: TablePreset, difficulty: Difficulty, rank: number, rawInitials: string): LeaderboardEntry[] {
    const key = modeKey(preset, difficulty);
    const list = this.data.leaderboards[key];
    if (!list || !Number.isInteger(rank) || rank < 1 || rank > list.length || rank > LEADERBOARD_LIMIT) {
      return this.leaderboardFor(preset, difficulty);
    }
    const initials = sanitizeInitials(rawInitials);
    const next = list.map((item, idx) => (idx === rank - 1 ? { ...item, initials } : item));
    this.data.leaderboards[key] = next;
    this.data.lastInitials = initials;
    this.write();
    return cloneEntries(next);
  }

  /** 取得已解鎖成就識別碼列表（回傳淺拷貝） */
  get unlockedAchievements(): AchievementId[] {
    return [...this.data.achievements];
  }

  /** 寫入新解鎖成就（自動去重與忽略無效值），僅回傳本次新解鎖的 ID 陣列 */
  unlockAchievements(ids: readonly AchievementId[]): AchievementId[] {
    const existing = new Set<AchievementId>(this.data.achievements);
    const newlyUnlocked: AchievementId[] = [];
    for (const id of ids) {
      if (VALID_ACHIEVEMENTS.has(id) && !existing.has(id)) {
        existing.add(id);
        this.data.achievements.push(id);
        newlyUnlocked.push(id);
      }
    }
    if (newlyUnlocked.length > 0) {
      this.write();
    }
    return newlyUnlocked;
  }

  get tablePreset(): TablePreset {
    return this.data.tablePreset;
  }

  get difficulty(): Difficulty {
    return this.data.difficulty;
  }

  get muted(): boolean {
    return this.data.muted;
  }

  get volume(): number {
    return this.data.volume;
  }

  get bgmVolume(): number {
    return this.data.bgmVolume;
  }

  get haptics(): boolean {
    return this.data.haptics;
  }

  get bloom(): boolean | null {
    return this.data.bloom;
  }

  get reducedMotion(): boolean | null {
    return this.data.reducedMotion;
  }

  /** 只在比較高時寫入；回傳是否更新 */
  offerBest(score: number): boolean {
    if (!(score > this.data.best)) return false;
    this.data.best = Math.floor(score);
    this.write();
    return true;
  }

  /** 依目前檯面與難度模式保存最高分 */
  offerBestFor(preset: TablePreset, score: number, difficulty: Difficulty = 'standard'): boolean {
    const clean = cleanScore(score);
    const key = modeKey(preset, difficulty);
    const prev = this.bestFor(preset, difficulty);
    if (!(clean > prev)) return false;
    this.data.bestByMode[key] = clean;
    if (difficulty === 'standard') this.data.bestByTable[preset] = clean;
    this.data.best = Math.max(this.data.best, clean);
    this.write();
    return true;
  }

  setTablePreset(preset: TablePreset): void {
    this.data.tablePreset = preset;
    this.write();
  }

  setDifficulty(difficulty: Difficulty): void {
    this.data.difficulty = difficulty;
    this.write();
  }

  setMuted(m: boolean): void {
    this.data.muted = m;
    this.write();
  }

  setVolume(v: number): void {
    this.data.volume = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
    this.write();
  }

  setBgmVolume(v: number): void {
    this.data.bgmVolume = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.55;
    this.write();
  }

  setHaptics(enabled: boolean): void {
    this.data.haptics = enabled;
    this.write();
  }

  setBloom(b: boolean | null): void {
    this.data.bloom = b;
    this.write();
  }

  setReducedMotion(r: boolean | null): void {
    this.data.reducedMotion = r;
    this.write();
  }

  private write(): void {
    try {
      this.store?.setItem(KEY, JSON.stringify(this.data));
      this.persisted = !!this.store;
    } catch {
      this.persisted = false;
    }
  }
}

function defaultStore(): KeyValueStore | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}
