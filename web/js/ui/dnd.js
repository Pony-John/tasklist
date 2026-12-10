/**
 * 拖拽：只负责「谁被拖、落到哪个位置」，落点算完就交给回调。
 * 它不知道任务、分组的业务含义，也不知道怎么发请求——换一种拖拽库时只替换这个文件。
 *
 * 约定：
 *   - 可拖元素带 data-drag-kind="task|group"
 *   - 可放容器带 data-drop-list="tasks|groups"，任务容器另有 data-group-id
 *
 * 两种拖拽的手感故意不同：
 *
 * 1. 分组：像手机 App 那样「按住就实时排序」。dragover 时直接挪动 DOM 节点，
 *    其它卡片用 FLIP（先记旧位置 → 移动 → 反向位移 → 下一帧归零并缓动）平滑让位，
 *    所以松手前就能看到最终布局；被拖的卡片本身不动画，留在原位当虚线空位。
 *    不再用「卡片左/右边框变蓝」来猜插入点——位置预览本身就是提示。
 *    Esc 取消会把顺序动画式还原。
 *
 * 2. 任务：仍是「落点标记」式（行的上下描边）。任务在卡片内纵向排列，
 *    单行高度小、落点多，描边比整块位移更精确、也不容易误触。
 *
 * 另一个坑：原生 DnD 的 drop 很脆。drop 只在「松手那一刻，指针所在元素刚收到过
 * 一次被 preventDefault 的 dragover」时才派发。鼠标快速划过时常只发了 dragenter，
 * 一松手就什么都不发生。所以不把 drop 当唯一入口：
 *   - 分组的最终位置直接读 DOM（预览已经排好了，dragend 兜底提交零误差）；
 *   - 任务在 dragend 里用 elementFromPoint 重算一次落点。
 */

const MARK_CLASSES = ['is-drop-target', 'is-drop-before', 'is-drop-after'];
const FALLBACK_DURATION = '220ms';
const FALLBACK_EASE = 'cubic-bezier(0.2, 0.9, 0.3, 1)';

/** 排序动画的时长/曲线从 tokens.css 读，改主题不用改 JS */
function motion() {
  const cs = getComputedStyle(document.documentElement);
  return {
    duration: cs.getPropertyValue('--motion-sort').trim() || FALLBACK_DURATION,
    ease: cs.getPropertyValue('--ease-sort').trim() || FALLBACK_EASE,
  };
}

/** 记下容器里每张卡片的当前矩形，用于 FLIP */
function snapshotRects(board) {
  const map = new Map();
  for (const card of board.querySelectorAll('.card')) map.set(card, card.getBoundingClientRect());
  return map;
}

/** FLIP：只给「位置变了」的卡片补一段从旧位置回到新位置的动画 */
function playFlip(before, skip) {
  const { duration, ease } = motion();
  for (const [node, rect] of before) {
    if (node === skip || !node.isConnected) continue;
    const now = node.getBoundingClientRect();
    const dx = rect.left - now.left;
    const dy = rect.top - now.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;

    node.style.transition = 'none';
    node.style.transform = `translate(${dx}px, ${dy}px)`;
    node.getBoundingClientRect();            // 强制回流，让反向位移先生效
    node.style.transition = `transform ${duration} ${ease}`;
    node.style.transform = '';               // 归零 → 走完动画
  }
}

/** 动画结束后把内联样式清掉，别留给下一次交互 */
function cleanupMotion(board) {
  if (!board) return;
  for (const card of board.querySelectorAll('.card')) {
    card.style.transition = '';
    card.style.transform = '';
  }
}

export function enableDnd({ onTaskDrop, onGroupDrop }) {
  let drag = null;          // { kind, id }
  let draggingEl = null;
  let dropped = false;      // 本次拖拽是否已经提交过
  let cancelled = false;    // 是否按了 Esc 取消
  let markNode = null;      // 任务落点标记节点，增量清理用
  let markCls = '';
  let group = null;         // { board, startOrder }，分组拖拽的现场

  function clearMarks() {
    if (markNode && markCls) markNode.classList.remove(markCls);
    markNode = null;
    markCls = '';
  }

  function mark(node, cls) {
    if (markNode === node && markCls === cls) return;
    clearMarks();
    node.classList.add(cls);
    markNode = node;
    markCls = cls;
  }

  function clearAll() {
    clearMarks();
    if (draggingEl) draggingEl.classList.remove('is-dragging');
    draggingEl = null;
    drag = null;
    dropped = false;
    cancelled = false;
    group = null;
  }

  /** 指针越过 row 的中线了吗 */
  function isAfter(row, point) {
    const rect = row.getBoundingClientRect();
    return point.y - rect.top > rect.height / 2;
  }

  /** 任务拖拽的落点：整张卡片都算落区，真正的容器是卡片里的 card__list */
  function resolveTaskList(el) {
    const list = el.closest('[data-drop-list="tasks"]');
    if (list) return list;
    const card = el.closest('.card');
    return card ? card.querySelector('[data-drop-list="tasks"]') : null;
  }

  /** 屏幕坐标 → 任务落点描述。返回 null 表示这里不接受放置 */
  function hitTest(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const el = document.elementFromPoint(x, y);
    if (!el) return null;

    const list = resolveTaskList(el);
    if (!list) return null;
    return {
      list,
      row: el.closest('[data-task-id]'),
      key: 'taskId',
      selector: '[data-task-id]',
    };
  }

  /** 任务：算 index、清痕迹、回调。返回是否真的落了 */
  function commitTask(x, y) {
    const hit = hitTest(x, y);
    if (!hit) return false;

    const { list, row, key, selector } = hit;
    const rows = [...list.querySelectorAll(selector)];
    const ids = rows.map((item) => item.dataset[key]).filter((id) => id !== drag.id);

    let index = ids.length;
    if (row && row.dataset[key] !== drag.id) {
      const at = ids.indexOf(row.dataset[key]);
      if (at >= 0) index = at + (isAfter(row, { x, y }) ? 1 : 0);
    }

    const taskId = drag.id;
    const toGroupId = list.dataset.groupId;

    clearAll();

    if (onTaskDrop) onTaskDrop({ taskId, toGroupId, index });
    return true;
  }

  // ---------------------------------------------------------------- 分组实时排序

  /**
   * 按「读序」算插入位：把中心点早于指针的卡片数出来就是目标下标。
   * 同一行内比左右，跨行比上下——网格平铺下这一条规则就够用。
   */
  function previewGroup(x, y) {
    if (!group || !draggingEl) return;
    const { board } = group;
    const cards = [...board.querySelectorAll('.card')];
    if (cards.length < 2) return;

    // 指针还在自己身上（刚按下、还没移动）：不动，避免初始抖动
    const self = draggingEl.getBoundingClientRect();
    if (x >= self.left && x <= self.right && y >= self.top && y <= self.bottom) return;

    const others = cards.filter((card) => card !== draggingEl);
    let desired = 0;
    for (const card of others) {
      const rect = card.getBoundingClientRect();
      const sameBand = y >= rect.top && y <= rect.bottom;
      const isBefore = rect.top + rect.height / 2 < y || (sameBand && rect.left + rect.width / 2 < x);
      if (isBefore) desired += 1;
    }

    const current = others.filter((card) => cards.indexOf(card) < cards.indexOf(draggingEl)).length;
    if (desired === current) return;   // 已经在正确位置，不白挪一次

    // 关键：只挪「别的卡片」，绝不移动被拖的那张。
    // 原生 HTML5 拖拽里，把 drag 源节点重新挂载有概率直接中断整个拖拽（dragend 提前触发），
    // 而让周围的卡片绕开它，视觉上完全等价，还更稳。
    const before = snapshotRects(board);
    if (desired > current) {
      // 往后走：把挡在前面的 others[current..desired-1] 依次插到它前面
      for (let k = current; k < desired; k += 1) board.insertBefore(others[k], draggingEl);
    } else {
      // 往前走：把 others[desired..current-1] 依次插到它后面（倒序插入才能保持相互顺序）
      for (let k = current - 1; k >= desired; k -= 1) {
        board.insertBefore(others[k], draggingEl.nextSibling);
      }
    }
    playFlip(before, draggingEl);
  }

  /** 取消：按按下时的顺序还原，同样走动画 */
  function restoreGroup() {
    if (!group) return;
    const { board, startOrder } = group;
    const before = snapshotRects(board);
    for (const card of startOrder) if (card.isConnected) board.appendChild(card);
    playFlip(before, draggingEl);
  }

  /** 分组：最终位置直接读 DOM，预览已经排好，松手即生效 */
  function commitGroup() {
    if (!group || !draggingEl) return;
    const { board } = group;
    const index = [...board.querySelectorAll('.card')].indexOf(draggingEl);
    const groupId = drag.id;

    clearAll();
    if (onGroupDrop) onGroupDrop({ groupId, index });

    // 重绘会换掉整块 DOM；这里兜底清一次内联样式，防止「没有变化」时残留
    setTimeout(() => cleanupMotion(board), 350);
  }

  // ---------------------------------------------------------------- 生命周期

  document.addEventListener('dragstart', (event) => {
    // 按钮上的按下-拖动不该变成"拖卡片"：图标位、设置、删除都在帽子里
    if (event.target.closest('button, input, textarea, select')) {
      event.preventDefault();
      return;
    }

    const handle = event.target.closest('[data-drag-kind]');
    if (!handle) return;

    if (handle.dataset.dragKind === 'group') {
      drag = { kind: 'group', id: handle.dataset.groupId };
      draggingEl = handle;
      group = { board: handle.parentElement, startOrder: [...handle.parentElement.querySelectorAll('.card')] };
    } else {
      const row = handle.closest('[data-task-id]');
      if (!row) return;
      drag = { kind: 'task', id: row.dataset.taskId };
      draggingEl = handle;
      group = null;
    }

    dropped = false;
    cancelled = false;
    handle.classList.add('is-dragging');

    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', drag.id ?? '');
    }
  });

  // Esc 取消：浏览器会触发 dragend，但位置是当时的指针位置，不能当成「放下了」
  document.addEventListener(
    'keydown',
    (event) => {
      if (drag && event.key === 'Escape') cancelled = true;
    },
    true,
  );

  document.addEventListener('dragover', (event) => {
    if (!drag) return;

    // 先无条件允许放置：落在卡片间隙、页面空白处时不被浏览器判为「不可放」
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';

    if (drag.kind === 'group') {
      previewGroup(event.clientX, event.clientY);
      return;
    }

    const hit = hitTest(event.clientX, event.clientY);
    if (!hit) return;

    if (hit.row && hit.row.dataset[hit.key] !== drag.id) {
      mark(hit.row, isAfter(hit.row, { x: event.clientX, y: event.clientY }) ? 'is-drop-after' : 'is-drop-before');
    } else {
      mark(hit.list, 'is-drop-target');
    }
  });

  document.addEventListener('drop', (event) => {
    if (!drag) return;
    event.preventDefault();
    dropped = true;
    if (drag.kind === 'group') commitGroup();
    else commitTask(event.clientX, event.clientY);
  });

  document.addEventListener('dragend', (event) => {
    if (!drag) return;

    if (drag.kind === 'group') {
      if (cancelled) {
        const board = group?.board ?? null;
        restoreGroup();
        clearAll();
        setTimeout(() => cleanupMotion(board), 350);
        return;
      }
      if (!dropped) commitGroup();   // drop 没派发时的兜底
      return;
    }

    // 任务：drop 没被派发时的兜底，用最终坐标自己算一次
    if (!dropped && !cancelled) {
      const ok = commitTask(event.clientX, event.clientY);
      if (!ok) clearAll();
      return;
    }
    clearAll();
  });
}
