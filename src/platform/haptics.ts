/**
 * 行動端觸覺微震動回饋（Haptics）：
 * 封裝 navigator.vibrate，包含使用者開關與高頻碰撞節流；
 * 不支援震動 API 的桌機或 iOS 裝置自動安全無操作。
 */
export type HapticKind = 'flipper' | 'bumper' | 'slingshot' | 'target' | 'nudge' | 'major';

const PATTERNS: Record<HapticKind, number | number[]> = {
  flipper: 10,
  bumper: 14,
  slingshot: 16,
  target: 12,
  nudge: 22,
  major: [25, 35, 45],
};

export class Haptics {
  enabled: boolean;
  private lastAt = -Infinity;

  constructor(enabled = true) {
    this.enabled = enabled;
  }

  get supported(): boolean {
    return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
  }

  pulse(kind: HapticKind): boolean {
    if (!this.enabled || !this.supported) return false;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (kind !== 'major' && now - this.lastAt < 25) return false;
    this.lastAt = now;
    try {
      return navigator.vibrate(PATTERNS[kind]);
    } catch {
      return false;
    }
  }
}
