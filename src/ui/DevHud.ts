/**
 * 開發面板 HUD（`?dev` 或 `` ` `` 開啟）：顯示球速、球數狀態、蓄力、碰撞統計與高速批次結果。
 */
import type { Game } from '../game/game';
import type { InputState } from '../input';
import type { BatchResult } from '../sim/highSpeedBatch';
import type { TableConfig } from '../tableConfig';
import { el } from './dom';

export interface DevHudMeta {
  fps: number;
  bloomEnabled: boolean;
  audioLabel: string;
  persisted: boolean;
  droppedSeconds: number;
}

export class DevHud {
  private readonly hudSpeedVal: HTMLElement;
  private readonly hudVelRow: HTMLElement;
  private readonly hudBallsPrefix: Text;
  private readonly hudPhasesBold: HTMLElement;
  private readonly hudChargeFill: HTMLElement;
  private readonly hudLeftBold: HTMLElement;
  private readonly hudRightBold: HTMLElement;
  private readonly hudCtlTail: Text;
  private readonly hudStats1Row: HTMLElement;
  private readonly hudStats2Row: HTMLElement;
  private readonly hudBadRow: HTMLElement;
  private readonly hudPerfRow: HTMLElement;
  private readonly hudBatchRow: HTMLElement;
  private batch: BatchResult | null = null;
  private batchRunning = false;

  constructor(hudEl: HTMLElement) {
    this.hudSpeedVal = el('span');
    const hudSpeedRow = el('div', 'speed', [this.hudSpeedVal, ' ', el('small', undefined, ['m/s'])]);
    this.hudVelRow = el('div');
    this.hudBallsPrefix = document.createTextNode('場上 0 顆：');
    this.hudPhasesBold = el('b', undefined, ['—']);
    const hudBallsRow = el('div', undefined, [this.hudBallsPrefix, this.hudPhasesBold]);
    this.hudChargeFill = el('span');
    const hudChargeBar = el('div', 'charge', [this.hudChargeFill]);
    this.hudLeftBold = el('b', undefined, ['□']);
    this.hudRightBold = el('b', undefined, ['□']);
    this.hudCtlTail = document.createTextNode('');
    const hudCtlRow = el('div', undefined, ['擋板 L ', this.hudLeftBold, '　R ', this.hudRightBold, this.hudCtlTail]);
    this.hudStats1Row = el('div');
    this.hudStats2Row = el('div');
    this.hudBadRow = el('div', 'dim');
    this.hudPerfRow = el('div', 'dim');
    this.hudBatchRow = el('div', 'batch hidden');
    hudEl.replaceChildren(
      hudSpeedRow,
      this.hudVelRow,
      hudBallsRow,
      hudChargeBar,
      hudCtlRow,
      this.hudStats1Row,
      this.hudStats2Row,
      this.hudBadRow,
      this.hudPerfRow,
      this.hudBatchRow,
    );
  }

  update(game: Game, input: InputState, meta: DevHudMeta): void {
    const sim = game.sim;
    const v = sim.ballSpeed();
    const c = sim.counters;
    const ctl = input.controls();
    const bad = c.tunnels + c.penetrations + c.escapes + c.stucks + c.layerHits;
    const st = game.rules.stats;
    const phaseLabel: Record<string, string> = { ready: '待發', lane: '發射道', play: '場上' };
    const phases = sim.balls.map((b) => phaseLabel[b.phase]).join('、') || '—';

    this.hudSpeedVal.textContent = (v / 100).toFixed(2);
    this.hudVelRow.textContent = `球速 ${v.toFixed(0)} cm/s　最高 ${sim.maxSpeed.toFixed(0)}　上次發球 ${sim.lastLaunchSpeed.toFixed(0)}`;
    this.hudBallsPrefix.nodeValue = `場上 ${sim.balls.length} 顆：`;
    this.hudPhasesBold.textContent = phases;
    this.hudChargeFill.style.width = `${(sim.charge * 100).toFixed(0)}%`;
    this.hudLeftBold.className = ctl.left ? 'on' : '';
    this.hudLeftBold.textContent = ctl.left ? '■' : '□';
    this.hudRightBold.className = ctl.right ? 'on' : '';
    this.hudRightBold.textContent = ctl.right ? '■' : '□';
    this.hudCtlTail.nodeValue = `　按住 ${input.pressedCount}（觸控 ${input.pointerCount}）　失焦清除 ${input.clears}`;
    this.hudStats1Row.textContent = `搖檯 ${c.nudges}　發球 ${c.launches}　落球 ${c.drains}　彈跳柱 ${st.bumperHits}　目標 ${st.targetHits}`;
    this.hudStats2Row.textContent = `高架 左 ${st.rampCompletions.left ?? 0} 右 ${st.rampCompletions.right ?? 0}　技巧 ${st.skillShots}　雙球 ${st.multiballStarts}`;
    this.hudBadRow.className = bad ? 'ng' : 'dim';
    this.hudBadRow.textContent = `穿牆/穿板 ${c.tunnels}　嵌入 ${c.penetrations}　出界 ${c.escapes}　卡死 ${c.stucks}　上下層 ${c.layerHits}`;
    this.hudPerfRow.textContent = `${meta.fps.toFixed(0)} fps　Bloom ${meta.bloomEnabled ? '開' : '關'}　音效 ${meta.audioLabel}　最高分保存 ${meta.persisted ? '是' : '否'}　未模擬 ${meta.droppedSeconds.toFixed(1)} s`;

    if (this.batchRunning) {
      this.hudBatchRow.className = 'batch';
      this.hudBatchRow.textContent = '高速批次測試執行中…';
    } else if (this.batch) {
      const fails = this.batch.runs.filter((r) => !r.passed);
      const t = this.batch.totals;
      this.hudBatchRow.className = `batch ${this.batch.passed ? 'ok' : 'ng'}`;
      const lines: (Node | string)[] = [
        `高速批次：${this.batch.passed ? '通過' : '失敗'} ${this.batch.runs.length - fails.length}/${this.batch.runs.length}` +
          `（發球 ${this.batch.launchSpeed} cm/s，落球 ${t.drains}，穿透 ${t.tunnels + t.penetrations}，` +
          `出界 ${t.escapes}，卡死 ${t.stucks}，上下層 ${t.layerHits}，${(this.batch.ms / 1000).toFixed(1)} s）`,
      ];
      for (const f of fails) {
        lines.push(el('br'), `#${f.run}: ${f.violations.map((x) => `${x.type} ${x.detail ?? ''}`).join('; ')}`);
      }
      this.hudBatchRow.replaceChildren(...lines);
    } else {
      this.hudBatchRow.className = 'batch hidden';
    }
  }

  runBatch(onRefresh: () => void, isDevPanel: () => boolean, getCfg?: () => TableConfig): void {
    if (this.batchRunning) return;
    this.batchRunning = true;
    this.batch = null;
    onRefresh();
    setTimeout(async () => {
      try {
        const { runHighSpeedBatch } = await import('../sim/highSpeedBatch');
        this.batch = runHighSpeedBatch(getCfg ? { cfg: getCfg() } : undefined);
        console.info('[high-speed batch]', this.batch);
        (window as unknown as { __lastBatch: BatchResult }).__lastBatch = this.batch;
      } catch (err) {
        console.error('[high-speed batch failed]', err);
      } finally {
        this.batchRunning = false;
        if (isDevPanel()) onRefresh();
      }
    }, 30);
  }
}
