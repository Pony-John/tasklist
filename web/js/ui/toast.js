/**
 * 轻提示：右下角飘一条，可带一个动作按钮（用于「删除后撤销」）。
 * 纯粹是呈现，不参与业务——要换成别的样式，只改这个文件和对应 CSS。
 */

import { el } from './dom.js';

export function toast(message, { type = 'info', timeout = 3200, actionLabel = null, onAction = null } = {}) {
  const stack = document.getElementById('toasts');
  if (!stack) return;

  const node = el('div', { class: 'toast', 'data-type': type, role: 'status' }, [
    el('span', { class: 'toast__text', text: message }),
  ]);

  let timer = null;
  const dismiss = () => {
    if (timer) clearTimeout(timer);
    node.remove();
  };

  if (actionLabel && onAction) {
    const action = el('button', { type: 'button', class: 'btn btn--mini', text: actionLabel });
    action.addEventListener('click', () => {
      dismiss();
      onAction();
    });
    node.append(action);
  }

  stack.append(node);
  timer = setTimeout(dismiss, timeout);
  return dismiss;
}
