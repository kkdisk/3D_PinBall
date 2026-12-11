/**
 * 3D 世界座標漂浮分數（World-Space Floating Score）：
 * 透過固定物件池與 GPU transform 位移在撞擊點旁顯示得分，避免高頻建立與移除 DOM 節點。
 */
export type FloatScoreTone = 'cyan' | 'amber' | 'magenta' | 'green';

interface FloatSlot {
  el: HTMLSpanElement;
  active: boolean;
  life: number;
  maxLife: number;
  x: number;
  y: number;
  reduce: boolean;
}

const POOL_SIZE = 14;
const DURATION = 0.72;

export class FloatingScoreUi {
  private readonly slots: FloatSlot[] = [];
  private cursor = 0;

  constructor(container: HTMLElement) {
    for (let i = 0; i < POOL_SIZE; i++) {
      const span = document.createElement('span');
      span.className = 'float-score hidden';
      container.appendChild(span);
      this.slots.push({ el: span, active: false, life: 0, maxLife: DURATION, x: 0, y: 0, reduce: false });
    }
  }

  spawn(x: number, y: number, text: string, tone: FloatScoreTone, reduce: boolean): void {
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % POOL_SIZE;
    slot.active = true;
    slot.life = 0;
    slot.maxLife = reduce ? 0.55 : DURATION;
    slot.x = x;
    slot.y = y;
    slot.reduce = reduce;
    slot.el.textContent = text;
    slot.el.className = `float-score tone-${tone}`;
    slot.el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) translate(-50%, -50%) scale(0.92)`;
    slot.el.style.opacity = '1';
  }

  update(dt: number): void {
    if (dt <= 0) return;
    for (const s of this.slots) {
      if (!s.active) continue;
      s.life += dt;
      if (s.life >= s.maxLife) {
        s.active = false;
        s.el.className = 'float-score hidden';
        continue;
      }
      const p = s.life / s.maxLife;
      const rise = s.reduce ? 0 : -26 * (1 - (1 - p) * (1 - p));
      const scale = s.reduce ? 1 : p < 0.2 ? 0.92 + (p / 0.2) * 0.16 : 1.08 - (p - 0.2) * 0.14;
      const alpha = p < 0.65 ? 1 : Math.max(0, 1 - (p - 0.65) / 0.35);
      s.el.style.transform = `translate3d(${Math.round(s.x)}px, ${Math.round(s.y + rise)}px, 0) translate(-50%, -50%) scale(${scale.toFixed(3)})`;
      s.el.style.opacity = alpha.toFixed(2);
    }
  }

  clear(): void {
    for (const s of this.slots) {
      s.active = false;
      s.el.className = 'float-score hidden';
    }
  }
}
