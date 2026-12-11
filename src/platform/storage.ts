import type { TablePreset } from '../tableConfig';

/**
 * 本機保存：最高分（依檯面分開保存並相容舊版資料）、靜音、音量、BGM、畫質與震動設定。
 * （localStorage；無痕模式或被封鎖時安靜退回記憶體）。
 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEY = 'gravity-station.v1';

interface Saved {
  best: number;
  bestByTable: { classic: number; modern: number };
  tablePreset: TablePreset;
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

export class LocalPrefs {
  private data: Saved = {
    best: 0,
    bestByTable: { classic: 0, modern: 0 },
    tablePreset: 'modern',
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
        const classicBest = byTable ? cleanScore(byTable.classic) : legacyBest;
        const modernBest = byTable ? cleanScore(byTable.modern) : 0;
        this.data.bestByTable = { classic: Math.max(classicBest, byTable ? 0 : legacyBest), modern: modernBest };
        this.data.best = Math.max(legacyBest, this.data.bestByTable.classic, this.data.bestByTable.modern);
        this.data.tablePreset = v.tablePreset === 'classic' || v.tablePreset === 'modern' ? v.tablePreset : 'modern';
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

  bestFor(preset: TablePreset): number {
    return this.data.bestByTable[preset];
  }

  get tablePreset(): TablePreset {
    return this.data.tablePreset;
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

  /** 依目前檯面模式保存最高分 */
  offerBestFor(preset: TablePreset, score: number): boolean {
    const clean = cleanScore(score);
    if (!(clean > this.data.bestByTable[preset])) return false;
    this.data.bestByTable[preset] = clean;
    this.data.best = Math.max(this.data.best, clean);
    this.write();
    return true;
  }

  setTablePreset(preset: TablePreset): void {
    this.data.tablePreset = preset;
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
