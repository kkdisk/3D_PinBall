/**
 * 鏡頭自動取景：依視窗比例與上下保留區計算最適距離與平移，使整張桌面安全置中顯示。
 */
import * as THREE from 'three';
import { deg, type TableConfig } from '../tableConfig';

export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function fitCamera(
  camera: THREE.PerspectiveCamera,
  table: THREE.Group,
  bounds: readonly THREE.Vector3[],
  cfg: TableConfig,
  viewHeight: number,
  topReservePx: number,
  bottomReservePx: number,
): void {
  const base = cfg.camera;
  const look = new THREE.Vector3(...base.lookAt);
  const dir = new THREE.Vector3(...base.position).sub(look).normalize();
  const baseDist = new THREE.Vector3(...base.position).distanceTo(look);
  const margin = 0.03;
  const topNdc = 1 - margin - (2 * topReservePx) / viewHeight;
  const botNdc = -1 + margin + (2 * bottomReservePx) / viewHeight;
  const side = 1 - margin;

  table.updateMatrixWorld(true);
  const pts = bounds.map((p) => p.clone().applyMatrix4(table.matrixWorld));
  const v = new THREE.Vector3();
  const place = (d: number, shift: THREE.Vector3) => {
    camera.position.copy(look).addScaledVector(dir, d).add(shift);
    camera.lookAt(look.clone().add(shift));
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
  };
  const ndcBox = () => {
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const p of pts) {
      v.copy(p).project(camera);
      x0 = Math.min(x0, v.x);
      x1 = Math.max(x1, v.x);
      y0 = Math.min(y0, v.y);
      y1 = Math.max(y1, v.y);
    }
    return { x0, x1, y0, y1 };
  };

  const shift = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  let d = baseDist;
  for (let iter = 0; iter < 3; iter++) {
    let lo = baseDist * 0.5;
    let hi = baseDist * 6;
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      place(mid, shift);
      const b = ndcBox();
      const fits = b.x1 - b.x0 <= 2 * side && b.y1 - b.y0 <= topNdc - botNdc;
      if (fits) hi = mid;
      else lo = mid;
    }
    d = hi;
    place(d, shift);
    const b = ndcBox();
    const cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2 - (topNdc + botNdc) / 2;
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    up.setFromMatrixColumn(camera.matrixWorld, 1);
    const halfH = Math.tan(deg(camera.fov) / 2) * d;
    const halfW = halfH * camera.aspect;
    shift.addScaledVector(right, cx * halfW).addScaledVector(up, cy * halfH);
  }
  place(d, shift);
}

export function computeTableScreenRect(
  camera: THREE.PerspectiveCamera,
  table: THREE.Group,
  bounds: readonly THREE.Vector3[],
  width: number,
  height: number,
): ScreenRect {
  table.updateMatrixWorld(true);
  const r = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const v = new THREE.Vector3();
  for (const p of bounds) {
    v.copy(p).applyMatrix4(table.matrixWorld).project(camera);
    const x = ((v.x + 1) / 2) * width;
    const y = ((1 - v.y) / 2) * height;
    r.left = Math.min(r.left, x);
    r.right = Math.max(r.right, x);
    r.top = Math.min(r.top, y);
    r.bottom = Math.max(r.bottom, y);
  }
  return r;
}
