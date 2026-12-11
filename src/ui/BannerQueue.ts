/**
 * 重大事件橫幅排程佇列：
 *  - 同幀或連續觸發多個重大事件（例如「任務完成」與「重力風暴」）時，依序逐一顯示，避免互相覆蓋。
 *  - 當佇列尚有等待項目時，縮短目前橫幅顯示時長以維持節奏。
 */
const DEFAULT_DURATION = 1.7;
const QUEUED_DURATION = 1.1;

export class BannerQueue {
  private readonly queue: string[] = [];
  private current: string | null = null;
  private elapsed = 0;
  private duration = DEFAULT_DURATION;
  private anim: Animation | null = null;

  constructor(
    private readonly el: HTMLElement,
    private readonly isReducedMotion: () => boolean,
  ) {}

  get activeText(): string | null {
    return this.current;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  enqueue(text: string): void {
    if (!text) return;
    if (this.current === null) {
      this.show(text, DEFAULT_DURATION);
      return;
    }
    this.queue.push(text);
    // 有下一條在排隊時，縮短目前這條的顯示時間避免積壓過久
    if (this.duration > QUEUED_DURATION) this.duration = QUEUED_DURATION;
  }

  update(dt: number): void {
    if (this.current === null || dt <= 0) return;
    this.elapsed += dt;
    if (this.elapsed < this.duration) return;

    const next = this.queue.shift();
    if (next !== undefined) {
      this.show(next, this.queue.length > 0 ? QUEUED_DURATION : DEFAULT_DURATION);
    } else {
      this.current = null;
      this.elapsed = 0;
      this.el.classList.add('hidden');
    }
  }

  clear(): void {
    this.queue.length = 0;
    this.current = null;
    this.elapsed = 0;
    this.duration = DEFAULT_DURATION;
    this.anim?.cancel();
    this.anim = null;
    this.el.classList.add('hidden');
  }

  private show(text: string, durationSec: number): void {
    this.current = text;
    this.elapsed = 0;
    this.duration = durationSec;
    if (this.el.textContent !== text) this.el.textContent = text;
    this.el.classList.remove('hidden');

    if (!this.isReducedMotion() && typeof this.el.animate === 'function') {
      this.anim?.cancel();
      this.anim = this.el.animate(
        [
          { opacity: 0, transform: 'translate(-50%, 12px) scale(0.88)' },
          { opacity: 1, transform: 'translate(-50%, 0) scale(1.03)', offset: 0.15 },
          { opacity: 1, transform: 'translate(-50%, 0) scale(1)', offset: 0.82 },
          { opacity: 0, transform: 'translate(-50%, -10px) scale(0.97)' },
        ],
        { duration: Math.round(durationSec * 1000), easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
      );
    }
  }
}
