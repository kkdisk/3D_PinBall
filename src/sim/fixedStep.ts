/**
 * 固定時間步長累加器：
 *  - 每幀依實際經過時間累加，換算成要跑幾個固定步。
 *  - 每幀補步有上限（maxSubSteps），超過就丟掉剩餘時間（寧可慢動作，不爆量補算）。
 *  - 單幀間隔超過 maxFrameDelta（例如分頁切回前景）時，不追補那段長間隔。
 */
export class FixedStepper {
  private acc = 0;
  /** 累計被丟棄、沒有模擬的時間（秒） */
  dropped = 0;

  constructor(
    readonly dt: number,
    readonly maxSubSteps: number,
    readonly maxFrameDelta: number,
  ) {}

  /** 目前累積進度占固定步長的比例 (0..1)，供渲染層做平滑內插 */
  get alpha(): number {
    return this.dt > 0 ? Math.min(1, Math.max(0, this.acc / this.dt)) : 1;
  }

  /** 傳入本幀經過秒數，回傳本幀要跑的固定步數 */
  advance(frameDelta: number): number {
    let delta = frameDelta;
    if (!(delta >= 0)) delta = 0;
    if (delta > this.maxFrameDelta) {
      this.dropped += delta - this.dt;
      delta = this.dt;
    }
    this.acc += delta;
    let n = Math.floor(this.acc / this.dt + 1e-9);
    if (n > this.maxSubSteps) {
      this.dropped += (n - this.maxSubSteps) * this.dt;
      n = this.maxSubSteps;
      this.acc = 0;
    } else {
      this.acc -= n * this.dt;
    }
    return n;
  }
}
