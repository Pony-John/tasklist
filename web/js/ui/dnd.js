/**
 * 拖拽：只负责「谁被拖、落到哪个位置」，落点算完就交给回调。
 * 它不知道任务、分组的业务含义，也不知道怎么发请求——换一种拖拽库时只替换这个文件。
 *
 * 约定：
 *   - 可拖元素带 data-drag-kind="task|group"
 *   - 可放容器带 data-drop-list="tasks|groups"，任务容器另有 data-group-id
 *
 * 两个容易踩的坑，这里都处理了：
 *
 * 1. 方向轴不同。分组卡片是横向平铺的（网格多列），判断「插到前半还是后半」看 X；
 *    任务行是纵向堆叠的，看 Y。用错轴会出现「放右边却插到前面」。
 *
 * 2. 原生 DnD 的 drop 很脆。drop 只在「松手那一刻，指针所在元素刚收到过一次被
 *    preventDefault 的 dragover」时才派发。鼠标快速划过时，浏览器常常只发了
 *    dragenter 而没发 dragover，于是一松手就什么也不发生（这就是「拖拽有动画、
 *    位置没变化」的典型原因）。所以这里不把 drop 当唯一入口：dragend 一定会触发，
 *    它带着最终坐标，我们用 elementFromPoint 自己算一次落点，作为兜底。
 *    两条路径共用同一个 commitAt()，保证「预览看到的」和「实际落下的」一致。
 */

const MARK_CLASSES = ['is-drop-target', 'is-drop-before', 'is-drop-after'];

export function enableDnd({ onTaskDrop, onGroupDrop }) {
  let drag = null;          // { kind, id }
  let draggingEl = null;
  let dropped = false;      // 本次拖拽是否已经提交过
  let cancelled = false;    // 是否按了 Esc 取消
  let markNode = null;      // 当前落点标记节点，增量清理用
  let markCls = '';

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
  }

  /** 指针越过 row 的中线了吗。axis='x' 看左右，axis='y' 看上下 */
  function isAfter(row, point, axis) {
    const rect = row.getBoundingClientRect();
    return axis === 'x'
      ? point.x - rect.left > rect.width / 2
      : point.y - rect.top > rect.height / 2;
  }

  /** 任务拖拽的落点：整张卡片都算落区，真正的容器是卡片里的 card__list */
  function resolveTaskList(el) {
    const list = el.closest('[data-drop-list="tasks"]');
    if (list) return list;
    const card = el.closest('.card');
    return card ? card.querySelector('[data-drop-list="tasks"]') : null;
  }

  /** 屏幕坐标 → 落点描述。返回 null 表示这里不接受放置 */
  function hitTest(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const el = document.elementFromPoint(x, y);
    if (!el) return null;

    if (drag.kind === 'group') {
      const board = el.closest('[data-drop-list="groups"]');
      if (!board) return null;
      return {
        list: board,
        row: el.closest('[data-drag-kind="group"]'),
        axis: 'x',
        key: 'groupId',
        selector: '[data-drag-kind="group"]',
      };
    }

    const list = resolveTaskList(el);
    if (!list) return null;
    return {
      list,
      row: el.closest('[data-task-id]'),
      axis: 'y',
      key: 'taskId',
      selector: '[data-task-id]',
    };
  }

  /** 唯一提交点：算 index、清痕迹、回调。返回是否真的落了 */
  function commitAt(x, y) {
    const hit = hitTest(x, y);
    if (!hit) return false;

    const { list, row, axis, key, selector } = hit;
    const rows = [...list.querySelectorAll(selector)];
    const ids = rows.map((item) => item.dataset[key]).filter((id) => id !== drag.id);

    let index = ids.length;
    if (row && row.dataset[key] !== drag.id) {
      const at = ids.indexOf(row.dataset[key]);
      if (at >= 0) index = at + (isAfter(row, { x, y }, axis) ? 1 : 0);
    }

    const kind = drag.kind;
    const id = drag.id;
    const toGroupId = kind === 'task' ? list.dataset.groupId : null;

    clearAll();

    if (kind === 'group' && onGroupDrop) onGroupDrop({ groupId: id, index });
    else if (kind === 'task' && onTaskDrop) onTaskDrop({ taskId: id, toGroupId, index });
    return true;
  }

  // ---------------------------------------------------------------- 生命周期

  document.addEventListener('dragstart', (event) => {
    const handle = event.target.closest('[data-drag-kind]');
    if (!handle) return;

    if (handle.dataset.dragKind === 'group') {
      drag = { kind: 'group', id: handle.dataset.groupId };
    } else {
      const row = handle.closest('[data-task-id]');
      if (!row) return;
      drag = { kind: 'task', id: row.dataset.taskId };
    }

    draggingEl = handle;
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

    // 先无条件允许放置：禁止落在卡片之间的空隙、页面空白处时被浏览器判为「不可放」
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';

    const hit = hitTest(event.clientX, event.clientY);
    if (!hit) return;

    if (hit.row && hit.row.dataset[hit.key] !== drag.id) {
      mark(hit.row, isAfter(hit.row, { x: event.clientX, y: event.clientY }, hit.axis) ? 'is-drop-after' : 'is-drop-before');
    } else {
      mark(hit.list, 'is-drop-target');
    }
  });

  document.addEventListener('drop', (event) => {
    if (!drag) return;
    event.preventDefault();
    dropped = true;
    commitAt(event.clientX, event.clientY);
  });

  document.addEventListener('dragend', (event) => {
    // drop 没被派发时的兜底：用最终坐标自己算一次
    if (drag && !dropped && !cancelled) {
      const ok = commitAt(event.clientX, event.clientY);
      if (!ok) clearAll();
      return;
    }
    clearAll();
  });
}
