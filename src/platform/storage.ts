/**
 * 本機保存：最高分與靜音設定（localStorage；無痕模式或被封鎖時安靜退回記憶體）。
 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEY = 'gravity-station.v1';

interface Saved {
  best: number;
  muted: boolean;
  volume: number;
  bloom: boolean | null;
  reducedMotion: boolean | null;
}

export class LocalPrefs {
  private data: Saved = { best: 0, muted: false, volume: 1, bloom: null, reducedMotion: null };
  /** 最近一次寫入是否成功（HUD／測試用） */
  persisted = false;

  constructor(private readonly store: KeyValueStore | null = defaultStore()) {
    try {
      const raw = this.store?.getItem(KEY);
      if (raw) {
        const v = JSON.parse(raw) as Partial<Saved>;
        const best = Number(v.best);
        this.data.best = Number.isFinite(best) && best > 0 ? Math.floor(best) : 0;
        this.data.muted = v.muted === true;
        const vol = Number(v.volume);
        this.data.volume = Number.isFinite(vol) ? Math.min(1, Math.max(0, vol)) : 1;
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

  get muted(): boolean {
    return this.data.muted;
  }

  get volume(): number {
    return this.data.volume;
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

  setMuted(m: boolean): void {
    this.data.muted = m;
    this.write();
  }

  setVolume(v: number): void {
    this.data.volume = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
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
