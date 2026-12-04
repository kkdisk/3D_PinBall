import { Simulation, type Controls } from '../src/sim/simulation';
import type { FlipperSpec } from '../src/tableGeometry';

export const IDLE: Controls = { left: false, right: false, launch: false };

export function stepFor(sim: Simulation, seconds: number, controls: Controls = IDLE, each?: () => void): void {
  const n = Math.round(seconds / sim.dt);
  for (let i = 0; i < n; i++) {
    sim.step(controls);
    each?.();
  }
}

/** 擋板上方（朝桌面上方的一側）一點：沿擋板 u、離中心線 w */
export function abovePoint(spec: FlipperSpec, angle: number, u: number, w: number): { x: number; z: number } {
  const d = [Math.cos(angle), Math.sin(angle)];
  let n = [Math.sin(angle), -Math.cos(angle)];
  if (n[1] > 0) n = [-n[0], -n[1]];
  return { x: spec.pivot[0] + d[0] * u + n[0] * w, z: spec.pivot[1] + d[1] * u + n[1] * w };
}

export function violations(sim: Simulation): number {
  const c = sim.counters;
  return c.tunnels + c.penetrations + c.escapes + c.stucks + c.layerHits;
}

/** 單球情境的狀態：有待發球 → ready；否則第一顆球的 phase；沒有球 → none */
export function phaseOf(sim: Simulation): string {
  if (sim.readyBall) return 'ready';
  return sim.balls[0]?.phase ?? 'none';
}
