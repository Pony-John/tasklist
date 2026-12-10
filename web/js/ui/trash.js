/**
 * 回收站浮层：顶栏「已连接」右侧那个入口点开的列表
 *
 * 为什么从卡片底部搬到顶栏：
 *   软删除是“全局的一件事”，不是某一组的私事。放在收集箱下面，
 *   别组的删除记录就看不见了；放在顶栏，一眼知道总共有多少条待清理。
 *
 * 只做呈现 + 局部刷新；删除/撤销的真实动作由 main.js 调 actions 完成。
 */

import { el, clear } from './dom.js';

let active = null;

/** 删除时间只到分钟就够："12月9日 15:28"，秒数在回收站里没人看 */
function formatWhen(iso) {
  if (typeof iso !== 'string' || iso.length < 16) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 16);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function closeTrashPanel() {
  if (!active) return;
  const { node, onPointerDown, onKeyDown } = active;
  active = null;
  document.removeEventListener('pointerdown', onPointerDown, true);
  document.removeEventListener('keydown', onKeyDown, true);
  node.remove();
}

export function isTrashPanelOpen() {
  return Boolean(active);
}

/**
 * @param {object} options
 * @param {HTMLElement} options.anchor            入口按钮
 * @param {()=>Array<{task:object, groupName:string}>} options.getRows
 * @param {(taskId:string, refresh:()=>void)=>void} options.onRestore
 */
export function openTrashPanel({ anchor, getRows, onRestore }) {
  closeTrashPanel();
  if (!anchor || !anchor.isConnected) return null;

  const node = el('div', { class: 'trash-pop', role: 'dialog', 'aria-label': '回收站' });
  const list = el('ul', { class: 'trash-pop__list' });
  const count = el('span', { class: 'trash-pop__count', text: '0' });

  const refresh = () => {
    const rows = getRows();
    count.textContent = String(rows.length);
    clear(list);
    if (rows.length === 0) {
      list.append(el('li', { class: 'trash-pop__empty', text: '回收站是空的' }));
      return;
    }
    for (const { task, groupName } of rows) {
      list.append(el('li', { class: 'trash-row' }, [
        el('div', { class: 'trash-row__body' }, [
          el('span', { class: 'trash-row__title', text: task.title, title: task.title }),
          el('span', {
            class: 'trash-row__meta',
            text: `${groupName} · 删除于 ${formatWhen(task.deleted_at)}`,
          }),
        ]),
        el('button', {
          type: 'button',
          class: 'btn btn--mini btn--quiet',
          'data-restore-id': task.task_id,
          text: '撤销',
        }),
      ]));
    }
  };

  const closeBtn = el('button', { type: 'button', class: 'trash-pop__close', 'aria-label': '关闭', text: '×' });
  const head = el('div', { class: 'trash-pop__head' }, [
    el('span', { class: 'trash-pop__title', text: '回收站' }),
    count,
    closeBtn,
  ]);

  node.append(head, list);
  document.body.append(node);

  const rect = anchor.getBoundingClientRect();
  const margin = 8;
  const width = node.offsetWidth;
  node.style.top = `${Math.round(rect.bottom + 8)}px`;
  node.style.left = `${Math.round(Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin)))}px`;

  node.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-restore-id]');
    if (btn) {
      event.preventDefault();
      event.stopPropagation();
      if (onRestore) onRestore(btn.dataset.restoreId, refresh);
      return;
    }
    if (event.target.closest('.trash-pop__close')) {
      event.preventDefault();
      closeTrashPanel();
    }
  });

  const onPointerDown = (event) => {
    if (node.contains(event.target) || anchor.contains(event.target)) return;
    closeTrashPanel();
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeTrashPanel();
    }
  };
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);

  refresh();
  active = { node, onPointerDown, onKeyDown, refresh, anchor };
  return { refresh, close: closeTrashPanel };
}
