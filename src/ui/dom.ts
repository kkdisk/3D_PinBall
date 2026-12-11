/** DOM 建立與無多餘寫入輔助工具 */
export function requireEl<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element: #${id}`);
  return el as T;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  children?: (Node | string)[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (children) node.append(...children);
  return node;
}

export function kbd(label: string): HTMLElement {
  return el('kbd', undefined, [label]);
}

export function setText(node: Node, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

export function setWidth(node: HTMLElement, width: string): void {
  if (node.style.width !== width) node.style.width = width;
}

export function createContextLostBanner(): (show: boolean) => void {
  let banner: HTMLDivElement | null = null;
  return (show: boolean) => {
    if (show && !banner) {
      banner = el('div', 'context-lost', ['3D 繪圖環境中斷，正在恢復中…']);
      banner.setAttribute('role', 'status');
      document.body.appendChild(banner);
    } else if (!show && banner) {
      banner.remove();
      banner = null;
    }
  };
}

export function bindLayoutSync(
  app: HTMLElement,
  scoreEl: HTMLElement,
  calloutsEl: HTMLElement,
  getTopReserve: () => number,
  onLayout: () => void,
): () => void {
  let raf = 0;
  const schedule = () => {
    if (!raf) {
      raf = requestAnimationFrame(() => {
        raf = 0;
        onLayout();
      });
    }
  };
  window.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(schedule).observe(app);
    new ResizeObserver(() => {
      const scoreRect = scoreEl.getBoundingClientRect();
      calloutsEl.style.top = `${Math.round(scoreRect.bottom + 8)}px`;
      if (Math.abs(scoreRect.bottom + 4 - getTopReserve()) > 40) schedule();
    }).observe(scoreEl);
  }
  return schedule;
}
