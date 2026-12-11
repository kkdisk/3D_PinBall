/**
 * 音效：全部用 WebAudio 即時合成（不載入外部音檔）。
 * 瀏覽器規定要有使用者手勢才能出聲：第一次按鍵／觸控時呼叫 unlock()。
 * 靜音時 play() 直接略過；沒有 AudioContext 的環境（Node 測試）也安全。
 */
export type SoundName =
  | 'flipper'
  | 'bumper'
  | 'target'
  | 'ramp'
  | 'rampEnter'
  | 'skill'
  | 'multiball'
  | 'launch'
  | 'drain'
  | 'ballLost'
  | 'nudge'
  | 'gameOver'
  | 'start'
  | 'combo'
  | 'mission'
  | 'extraBall'
  | 'ballSave'
  | 'tiltWarn'
  | 'tilt'
  | 'spinner'
  | 'lockLit'
  | 'lock'
  | 'multiball3'
  | 'wizardStart'
  | 'wizardEnd';

type Ctx = AudioContext;

export class Sfx {
  muted: boolean;
  private volumeLevel = 1;
  private ctx: Ctx | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noise: AudioBuffer | null = null;
  private readonly lastAt = new Map<SoundName, number>();
  /** 實際送出的音效次數（測試用；靜音或節流時不算） */
  readonly played: Record<string, number> = {};

  constructor(muted = false, volume = 1) {
    this.muted = muted;
    this.volumeLevel = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
  }

  get volume(): number {
    return this.volumeLevel;
  }

  setVolume(v: number): void {
    this.volumeLevel = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
    if (this.master) this.master.gain.value = 0.35 * this.volumeLevel;
  }

  get state(): string {
    return this.ctx?.state ?? 'none';
  }

  /** 在使用者手勢裡呼叫：建立或喚醒 AudioContext；回傳是否已進入 running */
  unlock(): boolean {
    const AC: typeof AudioContext | undefined =
      typeof window !== 'undefined'
        ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (!AC) return false;
    if (!this.ctx) {
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.35 * this.volumeLevel;
      if (typeof this.ctx.createDynamicsCompressor === 'function') {
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -12;
        comp.knee.value = 18;
        comp.ratio.value = 8;
        comp.attack.value = 0.003;
        comp.release.value = 0.15;
        this.compressor = comp;
        this.master.connect(comp);
        comp.connect(this.ctx.destination);
      } else {
        this.master.connect(this.ctx.destination);
      }
      const len = Math.floor(this.ctx.sampleRate * 0.5);
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      let seed = 12345;
      for (let i = 0; i < len; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        d[i] = (seed / 0x7fffffff) * 2 - 1;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx.state === 'running';
  }

  suspend(): void {
    if (this.ctx?.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    }
  }

  resume(): void {
    if (!this.muted && this.ctx?.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  dispose(): void {
    this.master?.disconnect();
    this.compressor?.disconnect();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.master = null;
    this.compressor = null;
    this.noise = null;
    this.lastAt.clear();
  }

  play(name: SoundName, intensity = 1, pan = 0): void {
    if (this.muted) return;
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    // 同一種音效 30 ms 內只出一次（多球同時碰撞不爆音）
    const last = this.lastAt.get(name) ?? -1;
    if (now - last < 0.03) return;
    this.lastAt.set(name, now);
    this.played[name] = (this.played[name] ?? 0) + 1;
    const k = Math.min(1.5, Math.max(0.3, intensity));
    const p = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    switch (name) {
      case 'flipper':
        this.tone('square', 150, 70, 0.05, 0.25, 0, p);
        this.burst(0.025, 2500, 0.18, p);
        break;
      case 'bumper':
        this.tone('sine', 680, 260, 0.12, 0.5 * k, 0, p);
        this.tone('triangle', 1360, 900, 0.06, 0.15 * k, 0, p);
        this.burst(0.04, 4000, 0.2 * k, p);
        break;
      case 'target':
        this.tone('triangle', 1175, 1175, 0.25, 0.35, 0, p);
        this.tone('sine', 1760, 1760, 0.3, 0.2, 0.03, p);
        break;
      case 'rampEnter':
        this.sweep(0.35, 400, 2400, 0.12, p);
        break;
      case 'ramp':
        this.arp([523, 659, 784, 1047], 0.07, 'triangle', 0.3, p);
        break;
      case 'skill':
        this.arp([784, 988, 1175, 1568], 0.06, 'square', 0.18, p);
        break;
      case 'multiball':
        this.arp([392, 523, 659, 784, 1047, 1319], 0.09, 'sawtooth', 0.16);
        this.arp([196, 262, 330, 392], 0.13, 'triangle', 0.25);
        break;
      case 'launch':
        this.sweep(0.25 + 0.2 * k, 300, 1800 * k, 0.2, p);
        break;
      case 'drain':
        this.tone('sawtooth', 330, 80, 0.45, 0.2);
        break;
      case 'ballLost':
        this.arp([392, 330, 262, 196], 0.12, 'triangle', 0.3);
        break;
      case 'nudge':
        this.tone('sine', 90, 45, 0.12, 0.6);
        this.burst(0.06, 600, 0.25);
        break;
      case 'gameOver':
        this.arp([523, 466, 392, 330, 262], 0.16, 'triangle', 0.3);
        break;
      case 'start':
        this.arp([262, 392, 523], 0.08, 'triangle', 0.25);
        break;
      case 'combo':
        // k＝連續數，越連越高
        this.arp([659 * k, 880 * k], 0.06, 'square', 0.16);
        break;
      case 'mission':
        this.arp([523, 659, 784, 1047, 784, 1047, 1319], 0.08, 'triangle', 0.3);
        break;
      case 'extraBall':
        this.arp([784, 1047, 1319, 1568, 2093], 0.1, 'sine', 0.3);
        break;
      case 'ballSave':
        this.arp([440, 660, 880], 0.07, 'sine', 0.28);
        break;
      case 'tiltWarn':
        this.tone('square', 220, 220, 0.18, 0.22);
        break;
      case 'spinner':
        // k＝圈數比例：轉越多越亮
        this.tone('square', 900 + 500 * k, 1400 + 600 * k, 0.04, 0.12, 0, p);
        break;
      case 'lockLit':
        this.arp([587, 880, 1175], 0.06, 'triangle', 0.24);
        break;
      case 'lock':
        this.arp([330, 494, 659, 988], 0.07, 'square', 0.18);
        this.burst(0.08, 1200, 0.15);
        break;
      case 'multiball3':
        this.arp([392, 523, 659, 784, 1047, 1319, 1568, 2093], 0.08, 'sawtooth', 0.16);
        break;
      case 'wizardStart':
        this.sweep(0.8, 200, 3200, 0.22);
        this.arp([523, 659, 784, 1047, 1319, 1568], 0.1, 'sawtooth', 0.18);
        break;
      case 'wizardEnd':
        this.arp([1568, 1319, 1047, 784, 1047, 1568, 2093], 0.09, 'triangle', 0.28);
        break;
      case 'tilt':
        this.tone('sawtooth', 160, 60, 0.9, 0.3);
        this.burst(0.3, 300, 0.3);
        break;
    }
  }

  private connectOut(node: AudioNode, pan: number): StereoPannerNode | null {
    const ctx = this.ctx!;
    if (Math.abs(pan) > 0.02 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      node.connect(panner).connect(this.master!);
      return panner;
    }
    node.connect(this.master!);
    return null;
  }

  private env(g: GainNode, t0: number, dur: number, vol: number): void {
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0, pan = 0): void {
    const ctx = this.ctx!;
    const t0 = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    this.env(g, t0, dur, vol);
    o.connect(g);
    const panner = this.connectOut(g, pan);
    o.onended = () => {
      o.disconnect();
      g.disconnect();
      panner?.disconnect();
    };
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  }

  private burst(dur: number, cutoff: number, vol: number, pan = 0): void {
    const ctx = this.ctx!;
    const t0 = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = cutoff;
    const g = ctx.createGain();
    this.env(g, t0, dur, vol);
    src.connect(f).connect(g);
    const panner = this.connectOut(g, pan);
    src.onended = () => {
      src.disconnect();
      f.disconnect();
      g.disconnect();
      panner?.disconnect();
    };
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  private sweep(dur: number, f0: number, f1: number, vol: number, pan = 0): void {
    const ctx = this.ctx!;
    const t0 = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 4;
    f.frequency.setValueAtTime(f0, t0);
    f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t0 + dur);
    const g = ctx.createGain();
    this.env(g, t0, dur, vol);
    src.connect(f).connect(g);
    const panner = this.connectOut(g, pan);
    src.onended = () => {
      src.disconnect();
      f.disconnect();
      g.disconnect();
      panner?.disconnect();
    };
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  private arp(freqs: number[], step: number, type: OscillatorType, vol: number, pan = 0): void {
    freqs.forEach((f, i) => {
      this.tone(type, f, f, step * 1.8, vol, i * step, pan);
    });
  }
}
