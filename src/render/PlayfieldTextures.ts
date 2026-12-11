/**
 * 程式化產生星雲背景貼圖與科幻航站檯面貼圖（基礎色 + 自發光 + 微粗糙度）。
 */
import * as THREE from 'three';
import type { TableConfig } from '../tableConfig';
import type { TableGeometry } from '../tableGeometry';

export interface PlayfieldTextures {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export function createNebulaTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 512;
  const ctx = cv.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 512);
  const blobs: readonly [number, number, number, string][] = [
    [190, 210, 210, 'rgba(58, 22, 118, 0.55)'],
    [330, 290, 190, 'rgba(14, 72, 130, 0.45)'],
    [260, 180, 160, 'rgba(120, 26, 128, 0.3)'],
  ];
  for (const [cx, cy, rad, col] of blobs) {
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    grad.addColorStop(0, col);
    grad.addColorStop(1, 'rgba(3, 4, 12, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildPlayfieldTextures(w: number, l: number, g: TableGeometry, cfg: TableConfig): PlayfieldTextures {
  const px = 12;
  const cw = Math.round(w * px);
  const ch = Math.round(l * px);
  const toPx = (wx: number, wz: number): [number, number] => [(wx + w / 2) * px, (wz + l / 2) * px];

  const baseCv = document.createElement('canvas');
  const emisCv = document.createElement('canvas');
  const roughCv = document.createElement('canvas');
  for (const cv of [baseCv, emisCv, roughCv]) {
    cv.width = cw;
    cv.height = ch;
  }
  const bCtx = baseCv.getContext('2d')!;
  const eCtx = emisCv.getContext('2d')!;
  const rCtx = roughCv.getContext('2d')!;

  bCtx.fillStyle = '#ffffff';
  bCtx.fillRect(0, 0, cw, ch);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, cw, ch);
  rCtx.fillStyle = '#b8b8b8';
  rCtx.fillRect(0, 0, cw, ch);

  // 細緻金屬拉絲微紋理（roughnessMap）
  rCtx.strokeStyle = '#929292';
  rCtx.lineWidth = 1;
  for (let y = 0; y < ch; y += 3) {
    rCtx.globalAlpha = y % 6 === 0 ? 0.35 : 0.18;
    rCtx.beginPath();
    rCtx.moveTo(0, y);
    rCtx.lineTo(cw, y);
    rCtx.stroke();
  }
  rCtx.globalAlpha = 1;

  // 科技方格線（直接把深藍畫入 emissiveMap，避免 emissive 乘法濾掉其他區色）
  const step = 4 * px;
  bCtx.strokeStyle = '#c8d4ff';
  bCtx.globalAlpha = 0.24;
  bCtx.lineWidth = 1.5;
  eCtx.strokeStyle = '#2048b8';
  eCtx.globalAlpha = 0.62;
  eCtx.lineWidth = 1.6;
  for (let x = 0; x <= cw; x += step) {
    bCtx.beginPath();
    bCtx.moveTo(x, 0);
    bCtx.lineTo(x, ch);
    bCtx.stroke();
    eCtx.beginPath();
    eCtx.moveTo(x, 0);
    eCtx.lineTo(x, ch);
    eCtx.stroke();
  }
  for (let y = 0; y <= ch; y += step) {
    bCtx.beginPath();
    bCtx.moveTo(0, y);
    bCtx.lineTo(cw, y);
    bCtx.stroke();
    eCtx.beginPath();
    eCtx.moveTo(0, y);
    eCtx.lineTo(cw, y);
    eCtx.stroke();
  }
  bCtx.globalAlpha = 1;
  eCtx.globalAlpha = 1;

  // 中央「Gravity Station」反應爐同心軌道圖騰
  const [rcx, rcy] = toPx(g.centerX, 6);
  for (const [radCm, col, alpha] of [
    [11, '#3898ff', 0.42],
    [8.4, '#22e6ff', 0.58],
    [5.5, '#3898ff', 0.38],
  ] as const) {
    eCtx.strokeStyle = col;
    eCtx.globalAlpha = alpha;
    eCtx.lineWidth = 2.2;
    eCtx.beginPath();
    eCtx.arc(rcx, rcy, radCm * px, 0, Math.PI * 2);
    eCtx.stroke();
    rCtx.strokeStyle = '#606060';
    rCtx.lineWidth = 4;
    rCtx.beginPath();
    rCtx.arc(rcx, rcy, radCm * px, 0, Math.PI * 2);
    rCtx.stroke();
  }
  // 反應爐刻度線
  eCtx.strokeStyle = '#22e6ff';
  eCtx.globalAlpha = 0.5;
  eCtx.lineWidth = 2;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    eCtx.beginPath();
    eCtx.moveTo(rcx + Math.cos(a) * 8.6 * px, rcy + Math.sin(a) * 8.6 * px);
    eCtx.lineTo(rcx + Math.cos(a) * 10.6 * px, rcy + Math.sin(a) * 10.6 * px);
    eCtx.stroke();
  }
  eCtx.globalAlpha = 1;

  // 彈跳柱三角核心能量環（由實際彈跳柱平均座標推導）
  const bumperCenterX = g.bumpers.length ? g.bumpers.reduce((sum, b) => sum + b.x, 0) / g.bumpers.length : g.centerX;
  const bumperCenterZ = g.bumpers.length ? g.bumpers.reduce((sum, b) => sum + b.z, 0) / g.bumpers.length : -32.3;
  const [bcx, bcy] = toPx(bumperCenterX, bumperCenterZ);
  eCtx.strokeStyle = '#4a8cff';
  eCtx.globalAlpha = 0.6;
  eCtx.lineWidth = 2.2;
  eCtx.beginPath();
  eCtx.arc(bcx, bcy, 6.2 * px, 0, Math.PI * 2);
  eCtx.stroke();
  eCtx.globalAlpha = 1;

  // 轉輪通道發光導引線
  const sp = cfg.spinner;
  const [spx0, spy] = toPx(sp.x0, sp.z);
  const [spx1] = toPx(sp.x1, sp.z);
  eCtx.strokeStyle = '#c8ff3d';
  eCtx.globalAlpha = 0.72;
  eCtx.lineWidth = 3;
  eCtx.beginPath();
  eCtx.moveTo(spx0, spy);
  eCtx.lineTo(spx1, spy);
  eCtx.stroke();
  eCtx.globalAlpha = 1;

  // 技巧路線頂部弧形通道提示
  const sk = cfg.skillShot.lane;
  const [skx, sky] = toPx(sk.centerX, (sk.topZ + sk.bottomZ) / 2);
  eCtx.strokeStyle = '#5cff9d';
  eCtx.globalAlpha = 0.55;
  eCtx.lineWidth = 2.5;
  eCtx.strokeRect(skx - (sk.gap / 2) * px, sky - 2.2 * px, sk.gap * px, 4.4 * px);
  eCtx.globalAlpha = 1;

  // 落球區警戒斜紋
  const [, drainY] = toPx(0, cfg.drain.lineZ);
  const [leftEdgeX] = toPx(-g.halfW, 0);
  const [rightPlayX] = toPx(g.playfieldRightX, 0);
  eCtx.save();
  eCtx.beginPath();
  eCtx.rect(leftEdgeX, drainY, rightPlayX - leftEdgeX, 2.2 * px);
  eCtx.clip();
  eCtx.strokeStyle = '#ff2a55';
  eCtx.globalAlpha = 0.45;
  eCtx.lineWidth = 4;
  for (let sx = leftEdgeX - 40; sx < rightPlayX + 40; sx += 16) {
    eCtx.beginPath();
    eCtx.moveTo(sx, drainY);
    eCtx.lineTo(sx + 20, drainY + 2.2 * px);
    eCtx.stroke();
  }
  eCtx.restore();

  // 發射道距離刻度標線
  const [laneX, laneTopY] = toPx(g.laneCenterX, cfg.launchLane.separatorTopZ);
  const [, laneBotY] = toPx(g.laneCenterX, cfg.launchLane.stopperZ - 2);
  eCtx.strokeStyle = '#9b5cff';
  eCtx.globalAlpha = 0.55;
  eCtx.lineWidth = 2;
  for (let y = laneTopY; y <= laneBotY; y += 4 * px) {
    eCtx.beginPath();
    eCtx.moveTo(laneX - 1.2 * px, y);
    eCtx.lineTo(laneX + 1.2 * px, y);
    eCtx.stroke();
  }
  eCtx.globalAlpha = 1;

  // Phase 2 (modern) Outlane 警戒斜紋與頂部 A/B/C 通道標籤光環
  if (cfg.outlanes.enabled) {
    const ol = cfg.outlanes;
    const drawOutlaneStrip = (x0Cm: number, x1Cm: number) => {
      const [sx0, sy0] = toPx(x0Cm, ol.dividerTopZ + 3);
      const [sx1, sy1] = toPx(x1Cm, cfg.drain.lineZ - 1);
      eCtx.save();
      eCtx.beginPath();
      eCtx.rect(sx0, sy0, sx1 - sx0, sy1 - sy0);
      eCtx.clip();
      eCtx.strokeStyle = '#ff4060';
      eCtx.globalAlpha = 0.32;
      eCtx.lineWidth = 3;
      for (let yy = sy0 - 40; yy < sy1 + 40; yy += 14) {
        eCtx.beginPath();
        eCtx.moveTo(sx0, yy);
        eCtx.lineTo(sx1, yy + 18);
        eCtx.stroke();
      }
      eCtx.restore();
    };
    drawOutlaneStrip(-g.halfW + 0.4, ol.dividerX - ol.thickness / 2);
    const rxDiv = 2 * g.centerX - ol.dividerX;
    drawOutlaneStrip(rxDiv + ol.thickness / 2, g.playfieldRightX - 0.4);
  }

  if (cfg.rollovers.enabled) {
    eCtx.save();
    eCtx.font = `700 ${Math.round(2.1 * px)}px system-ui, sans-serif`;
    eCtx.textAlign = 'center';
    eCtx.textBaseline = 'middle';
    for (const ro of g.rollovers) {
      const [rx, ry] = toPx(ro.cx, ro.z);
      eCtx.strokeStyle = '#ffd84d';
      eCtx.globalAlpha = 0.42;
      eCtx.lineWidth = 2;
      eCtx.beginPath();
      eCtx.arc(rx, ry, 1.3 * px, 0, Math.PI * 2);
      eCtx.stroke();
      eCtx.fillStyle = '#ffd84d';
      eCtx.globalAlpha = 0.65;
      eCtx.fillText(ro.label, rx, ry + 1);
    }
    eCtx.restore();
  }

  const map = new THREE.CanvasTexture(baseCv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const emissiveMap = new THREE.CanvasTexture(emisCv);
  emissiveMap.colorSpace = THREE.NoColorSpace;
  emissiveMap.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughCv);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = 4;

  return { map, emissiveMap, roughnessMap };
}
