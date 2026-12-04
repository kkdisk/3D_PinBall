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
}

export class LocalPrefs {
  private data: Saved = { best: 0, muted: false };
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
