/**
 * emoji 选择面板（飘在分组标题旁边的小浮层）
 *
 * 只做一件事：把 emoji-data.js 里的本地资源铺成一个可点的面板，选完回调。
 * 不碰数据、不发请求——保存由调用方（main.js）负责。
 *
 * 关闭方式有三种，都是“意料之中”的：点面板外、按 Esc、点右上角 ×。
 */

import { el } from './dom.js';
import { EMOJI_GROUPS } from './emoji-data.js';

let active = null;

export function closeEmojiPicker() {
  if (!active) return;
  const { node, onPointerDown, onKeyDown } = active;
  active = null;
  document.removeEventListener('pointerdown', onPointerDown, true);
  document.removeEventListener('keydown', onKeyDown, true);
  node.remove();
}

/**
 * @param {object} options
 * @param {HTMLElement} options.anchor   贴着哪个元素弹出（通常是卡片标题前的图标位）
 * @param {string|null} options.current  当前图标（有值时显示“清除”）
 * @param {(emoji:string)=>void} options.onPick
 * @param {()=>void} [options.onClear]
 */
export function openEmojiPicker({ anchor, current = null, onPick, onClear }) {
  closeEmojiPicker();
  if (!anchor || !anchor.isConnected) return;

  const node = el('div', { class: 'emoji-pop', role: 'dialog', 'aria-label': '选择分组图标' });
  const grid = el('div', { class: 'emoji-pop__scroll' });

  for (const group of EMOJI_GROUPS) {
    grid.append(
      el('div', { class: 'emoji-pop__group' }, [
        el('div', { class: 'emoji-pop__group-label', text: group.label }),
        el('div', { class: 'emoji-pop__grid' }, group.items.map((emoji) => el('button', {
          type: 'button',
          class: 'emoji-pop__item',
          'data-emoji': emoji,
          'data-selected': emoji === current ? '1' : null,
          title: emoji,
          text: emoji,
        }))),
      ]),
    );
  }

  const closeBtn = el('button', { type: 'button', class: 'emoji-pop__close', 'aria-label': '关闭', text: '×' });
  const head = el('div', { class: 'emoji-pop__head' }, [
    el('span', { class: 'emoji-pop__title', text: '分组图标' }),
    closeBtn,
  ]);

  const footer = el('div', { class: 'emoji-pop__foot' }, [
    current
      ? el('button', { type: 'button', class: 'btn btn--mini btn--quiet', 'data-emoji-clear': '1', text: '清除图标' })
      : el('span', { class: 'emoji-pop__hint', text: '点一个表情立刻生效' }),
  ]);

  node.append(head, grid, footer);
  document.body.append(node);

  // ---- 定位：默认在图标下方左对齐；下方放不下就翻到上方；左右夹在视口内
  const rect = anchor.getBoundingClientRect();
  const margin = 8;
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - margin) top = Math.max(margin, rect.top - height - 6);
  node.style.left = `${Math.round(left)}px`;
  node.style.top = `${Math.round(top)}px`;

  const finish = (emoji) => {
    closeEmojiPicker();
    if (emoji === null) { if (onClear) onClear(); return; }
    if (onPick) onPick(emoji);
  };

  node.addEventListener('click', (event) => {
    const item = event.target.closest('[data-emoji]');
    if (item) {
      event.preventDefault();
      event.stopPropagation();
      finish(item.dataset.emoji);
      return;
    }
    if (event.target.closest('[data-emoji-clear]')) {
      event.preventDefault();
      event.stopPropagation();
      finish(null);
      return;
    }
    if (event.target.closest('.emoji-pop__close')) {
      event.preventDefault();
      closeEmojiPicker();
    }
  });

  const onPointerDown = (event) => {
    if (node.contains(event.target) || anchor.contains(event.target)) return;
    closeEmojiPicker();
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeEmojiPicker();
    }
  };
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);

  active = { node, onPointerDown, onKeyDown };
  grid.querySelector('.emoji-pop__item')?.focus({ preventScroll: true });
}
