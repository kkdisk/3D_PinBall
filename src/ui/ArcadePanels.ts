/**
 * 街機結算排行榜、3 字街機簽名與成就牆 UI 元件。
 * 採用結構型別介面接收資料，不直接相依於儲存層或規則實作模組。
 */
import { el, setText } from './dom';

/** 排行榜單筆顯示資料 */
export interface ArcadeEntryView {
  readonly initials: string;
  readonly score: number;
  readonly date: string;
  readonly maxCombo: number;
  readonly missions: number;
  readonly playSeconds: number;
}

/** 成就牆單筆顯示資料 */
export interface ArcadeAchievementView {
  readonly id: string;
  readonly title: string;
  readonly desc: string;
  readonly icon: string;
  readonly unlocked: boolean;
}

/** 遊戲結束畫面街機區塊渲染資料 */
export interface GameOverReportData {
  readonly modeLabel: string;
  readonly playSeconds: number;
  readonly savesCount: number;
  readonly multiballTotal: number;
  readonly rank: number;
  readonly entries: readonly ArcadeEntryView[];
  readonly defaultInitials: string;
  readonly newlyUnlocked: readonly ArcadeAchievementView[];
  readonly onSaveInitials: (initials: string) => readonly ArcadeEntryView[];
  readonly onDoneFocus?: () => void;
}

const LEADERBOARD_DISPLAY_LIMIT = 5;

/** 將非負秒數格式化為 MM:SS（例如 01:25） */
export function formatPlayTime(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** 建立並更新 Top 5 排行榜列清單，無紀錄時顯示「尚無紀錄」 */
function renderLeaderboardRows(boardEl: HTMLElement, entries: readonly ArcadeEntryView[], highlightRank = -1): void {
  const visibleEntries = entries.slice(0, LEADERBOARD_DISPLAY_LIMIT);
  if (visibleEntries.length === 0) {
    boardEl.replaceChildren(el('div', 'arcade-empty', ['尚無紀錄']));
    return;
  }

  const rows = visibleEntries.map((entry, idx) => {
    const rankNum = idx + 1;
    const isCurrent = rankNum === highlightRank;
    const row = el('div', isCurrent ? 'arcade-row is-current' : 'arcade-row');

    const rankEl = el('span', 'arcade-rank', [`#${rankNum}`]);
    const initialsEl = el('span', 'arcade-initials', [entry.initials || 'AAA']);
    const scoreEl = el('span', 'arcade-score', [entry.score.toLocaleString()]);

    const detailsParts = [`×${Math.max(1, entry.maxCombo)}`, `${entry.missions}任`, formatPlayTime(entry.playSeconds)];
    if (entry.date) detailsParts.push(entry.date);
    const subEl = el('span', 'arcade-sub', [detailsParts.join(' · ')]);

    row.append(rankEl, initialsEl, scoreEl, subEl);
    return row;
  });

  boardEl.replaceChildren(...rows);
}

/** 建立單張成就徽章卡片 */
function createAchievementChip(ach: ArcadeAchievementView): HTMLElement {
  const chip = el('div', ach.unlocked ? 'achievement-chip' : 'achievement-chip locked');
  chip.setAttribute('aria-label', `${ach.title}（${ach.unlocked ? '已解鎖' : '未解鎖'}）：${ach.desc}`);

  const iconEl = el('span', 'achievement-icon', [ach.icon]);
  iconEl.setAttribute('aria-hidden', 'true');

  const bodyEl = el('div', 'achievement-body', [el('div', 'achievement-title', [ach.title]), el('div', 'achievement-desc', [ach.desc])]);

  chip.append(iconEl, bodyEl);
  return chip;
}

/** 遊戲結束畫面：新成就提示、本局戰報、Top 5 排行榜與 3 字街機簽名表單 */
export class GameOverArcadeSection {
  readonly root: HTMLElement;

  private readonly newAchEl: HTMLElement;
  private readonly newAchListEl: HTMLElement;
  private readonly metaEl: HTMLElement;
  private readonly headTitleEl: HTMLElement;
  private readonly headBadgeEl: HTMLElement;
  private readonly initialsFormEl: HTMLElement;
  private readonly initialsLabelEl: HTMLLabelElement;
  private readonly initialsInputEl: HTMLInputElement;
  private readonly initialsSaveBtn: HTMLButtonElement;
  private readonly initialsStatusEl: HTMLElement;
  private readonly boardEl: HTMLElement;

  private currentData: GameOverReportData | null = null;

  constructor() {
    this.newAchListEl = el('div', 'new-ach-list');
    this.newAchEl = el('div', 'new-achievements hidden', [el('div', 'new-ach-title', ['解鎖新成就！']), this.newAchListEl]);

    this.metaEl = el('div', 'arcade-meta');

    this.headTitleEl = el('span', 'arcade-head-title', ['排行榜']);
    this.headBadgeEl = el('span', 'arcade-head-badge', ['TOP 5']);
    const headEl = el('div', 'arcade-head', [this.headTitleEl, this.headBadgeEl]);

    this.initialsLabelEl = el('label', 'initials-label', ['入榜！簽名：']);
    this.initialsInputEl = document.createElement('input');
    this.initialsInputEl.type = 'text';
    this.initialsInputEl.className = 'initials-input';
    this.initialsInputEl.maxLength = 3;
    this.initialsInputEl.autocomplete = 'off';
    this.initialsInputEl.autocapitalize = 'characters';
    this.initialsInputEl.spellcheck = false;
    this.initialsInputEl.setAttribute('aria-label', '3 字街機簽名');

    const inputId = 'arcade-initials-input';
    this.initialsInputEl.id = inputId;
    this.initialsLabelEl.htmlFor = inputId;

    this.initialsSaveBtn = el('button', 'initials-save', ['儲存']);
    this.initialsSaveBtn.type = 'button';

    this.initialsStatusEl = el('span', 'initials-status hidden', ['已儲存']);
    this.initialsStatusEl.setAttribute('role', 'status');
    this.initialsStatusEl.setAttribute('aria-live', 'polite');

    this.initialsFormEl = el('div', 'initials-form hidden', [
      this.initialsLabelEl,
      this.initialsInputEl,
      this.initialsSaveBtn,
      this.initialsStatusEl,
    ]);

    this.boardEl = el('div', 'arcade-board');

    this.root = el('section', 'arcade-section', [this.newAchEl, this.metaEl, headEl, this.initialsFormEl, this.boardEl]);

    this.bindInputEvents();
  }

  private bindInputEvents(): void {
    // 攔截輸入框上的鍵盤事件，避免冒泡到全域遊戲快捷鍵（空白鍵、Enter、方向鍵等）
    this.initialsInputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submitInitials(true);
      }
    });
    this.initialsInputEl.addEventListener('keyup', (e) => {
      e.stopPropagation();
    });
    this.initialsInputEl.addEventListener('keypress', (e) => {
      e.stopPropagation();
    });
    this.initialsInputEl.addEventListener('input', () => {
      this.initialsStatusEl.classList.add('hidden');
    });

    this.initialsSaveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.submitInitials(false);
    });
  }

  private submitInitials(fromEnter: boolean): void {
    const data = this.currentData;
    if (!data || data.rank < 1 || data.rank > LEADERBOARD_DISPLAY_LIMIT) return;

    const updatedEntries = data.onSaveInitials(this.initialsInputEl.value);
    const savedEntry = updatedEntries[data.rank - 1];
    if (savedEntry) {
      this.initialsInputEl.value = savedEntry.initials;
    }

    renderLeaderboardRows(this.boardEl, updatedEntries, data.rank);
    setText(this.initialsStatusEl, '已儲存');
    this.initialsStatusEl.classList.remove('hidden');

    if (fromEnter) {
      data.onDoneFocus?.();
    }
  }

  /** 依結算資料重新繪製區塊；注意此方法絕不自動對輸入框呼叫 focus() */
  render(data: GameOverReportData): void {
    this.currentData = data;

    // 1. 新解鎖成就徽章條
    const hasNewAch = data.newlyUnlocked.length > 0;
    this.newAchEl.classList.toggle('hidden', !hasNewAch);
    if (hasNewAch) {
      this.newAchListEl.replaceChildren(
        ...data.newlyUnlocked.map((ach) => {
          const badge = el('span', 'new-ach-chip', [`${ach.icon} ${ach.title}`]);
          badge.title = ach.desc;
          return badge;
        }),
      );
    } else {
      this.newAchListEl.replaceChildren();
    }

    // 2. 本局延伸戰報資訊（時間、救援次數、多球總次）
    setText(this.metaEl, `時長 ${formatPlayTime(data.playSeconds)} · 護盾救援 ${data.savesCount} · 多球 ${data.multiballTotal}`);

    // 3. 排行榜標題與名次徽章
    const inBoard = data.rank >= 1 && data.rank <= LEADERBOARD_DISPLAY_LIMIT;
    setText(this.headTitleEl, `${data.modeLabel} 排行榜`);
    setText(this.headBadgeEl, inBoard ? `第 ${data.rank} 名` : 'TOP 5');

    // 4. 3 字街機簽名表單（僅前 5 名入榜時顯示）
    this.initialsFormEl.classList.toggle('hidden', !inBoard);
    this.initialsStatusEl.classList.add('hidden');
    if (inBoard) {
      setText(this.initialsLabelEl, `入榜第 ${data.rank} 名！簽名：`);
      this.initialsInputEl.value = data.defaultInitials;
    }

    // 5. Top 5 排行榜清單
    renderLeaderboardRows(this.boardEl, data.entries, inBoard ? data.rank : -1);
  }
}

/** 暫停／設定畫面：可折疊的當前模式排行榜與成就牆 */
export class PauseArcadeSection {
  readonly root: HTMLDetailsElement;

  private readonly summaryEl: HTMLElement;
  private readonly headTitleEl: HTMLElement;
  private readonly boardEl: HTMLElement;
  private readonly achGridEl: HTMLElement;

  constructor() {
    this.summaryEl = el('summary', undefined, ['排行榜與成就（已解鎖 0/0）']);
    this.headTitleEl = el('span', 'arcade-head-title', ['當前模式 TOP 5']);
    const headEl = el('div', 'arcade-head', [this.headTitleEl, el('span', 'arcade-head-badge', ['TOP 5'])]);

    this.boardEl = el('div', 'arcade-board');
    const achTitleEl = el('div', 'arcade-subhead', ['成就牆']);
    this.achGridEl = el('div', 'achievement-grid');

    this.root = el('details', 'rules-guide arcade-guide', [this.summaryEl, headEl, this.boardEl, achTitleEl, this.achGridEl]);
  }

  /** 更新當前模式排行榜與全成就狀態 */
  render(modeLabel: string, entries: readonly ArcadeEntryView[], achievements: readonly ArcadeAchievementView[]): void {
    const unlockedCount = achievements.filter((ach) => ach.unlocked).length;
    setText(this.summaryEl, `排行榜與成就（已解鎖 ${unlockedCount}/${achievements.length}）`);
    setText(this.headTitleEl, `${modeLabel} 排行榜`);

    renderLeaderboardRows(this.boardEl, entries);
    this.achGridEl.replaceChildren(...achievements.map((ach) => createAchievementChip(ach)));
  }
}
