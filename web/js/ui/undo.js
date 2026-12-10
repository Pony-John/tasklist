/**
 * 就地撤销按钮（1.5 秒倒计时圈）
 *
 * 为什么不做成右下角的轻提示：
 *   删除、完成都发生在某一条任务上，撤销按钮就该出现在那一条旁边——
 *   视线不用离开，手也不用去找。1.5 秒后自己消失，等于“默认接受”。
 *
 * 细节：鼠标悬停时倒计时暂停（圈也停），因为“想撤销的人不该被秒表催”。
 * 这个组件只管画和计时，撤销动作由调用方传进来。
 */

const SIZE = 46;
const RADIUS = 19;
const CIRCUMFERENCE = 120;   // 2πr ≈ 119.4，取整 120，肉眼看不出一像素的缺口

let stack = [];              // 同时存在的若干撤销按钮，用来错开位置

function svgNode(name, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

/**
 * @param {object} options
 * @param {DOMRect} options.rect        贴着哪个区域出现（通常是刚被操作的那一行的位置）
 * @param {()=>void} options.onUndo     点下去要做什么
 * @param {number} [options.duration]   倒计时毫秒数，默认 1500
 */
export function showUndo({ rect, onUndo, duration = 1500 }) {
  if (!rect) return null;

  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'undo';
  node.title = '撤销刚才这一步';
  node.setAttribute('aria-label', '撤销');

  const svg = svgNode('svg', { viewBox: `0 0 ${SIZE} ${SIZE}`, class: 'undo__ring-wrap', 'aria-hidden': 'true' });
  svg.append(
    svgNode('circle', { cx: SIZE / 2, cy: SIZE / 2, r: RADIUS, class: 'undo__track' }),
    svgNode('circle', { cx: SIZE / 2, cy: SIZE / 2, r: RADIUS, class: 'undo__ring', style: `animation-duration:${duration}ms` }),
  );

  const label = document.createElement('span');
  label.className = 'undo__label';
  label.textContent = '撤销';

  node.append(svg, label);
  document.body.append(node);

  // ---- 定位：贴在目标行的右侧；越界就往里收；和已有的按钮错开
  const margin = 6;
  let left = rect.right - SIZE / 2;
  let top = rect.top + rect.height / 2 - SIZE / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - SIZE - margin));
  top = Math.max(margin, Math.min(top, window.innerHeight - SIZE - margin));

  // 同一处连着撤销两次时，第二个往左让一格，避免完全重叠
  for (const other of stack) {
    const otherLeft = Number.parseFloat(other.style.left);
    const otherTop = Number.parseFloat(other.style.top);
    if (Math.abs(otherLeft - left) < SIZE && Math.abs(otherTop - top) < SIZE) left -= SIZE + 6;
  }
  left = Math.max(margin, left);
  node.style.left = `${Math.round(left)}px`;
  node.style.top = `${Math.round(top)}px`;
  stack.push(node);

  // ---- 计时（可暂停）
  let remaining = duration;
  let startedAt = performance.now();
  let timer = null;
  let closed = false;

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const dismiss = () => {
    if (closed) return;
    closed = true;
    clearTimer();
    node.remove();
    stack = stack.filter((item) => item !== node);
  };

  const startTimer = () => {
    startedAt = performance.now();
    timer = setTimeout(dismiss, Math.max(0, remaining));
  };

  node.addEventListener('pointerenter', () => {
    if (closed || !timer) return;
    remaining -= performance.now() - startedAt;
    clearTimer();
    node.dataset.paused = '1';    // CSS 同时把圈停住
  });

  node.addEventListener('pointerleave', () => {
    if (closed || timer || remaining <= 0) return;
    delete node.dataset.paused;
    startTimer();
  });

  node.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    dismiss();
    if (onUndo) onUndo();
  });

  startTimer();
  return dismiss;
}
