/**
 * 拖拽：只负责「谁被拖、落到哪个位置」，落点算完就交给回调。
 * 它不知道任务、分组的业务含义，也不知道怎么发请求——换一种拖拽库时只替换这个文件。
 *
 * 约定：
 *   - 可拖元素带 data-drag-kind="task|group"
 *   - 可放容器带 data-drop-list="tasks|groups"，任务容器另有 data-group-id
 *
 * 两种落点的方向不同，这里是最容易错的地方：
 *   - 分组卡片是横向平铺的（网格多列），判断「插到前半还是后半」要看 X；
 *   - 任务行是纵向堆叠的，要看 Y。
 *   用错轴会出现「点了右边却插到前面」这种别扭的手感。
 */

const MARK_CLASSES = ['is-drop-target', 'is-drop-before', 'is-drop-after'];

export function enableDnd({ onTaskDrop, onGroupDrop }) {
  let drag = null;
  let draggingEl = null;
  // 同一时刻只保留一个落点标记，记下来便于增量清除（dragover 每帧都会触发）
  let markNode = null;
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
  }

  /** 指针越过 row 的中线了吗。axis='x' 看左右，axis='y' 看上下 */
  function isAfter(row, event, axis) {
    const rect = row.getBoundingClientRect();
    return axis === 'x'
      ? event.clientX - rect.left > rect.width / 2
      : event.clientY - rect.top > rect.height / 2;
  }

  /**
   * 任务拖拽的落点：整个卡片都算落区，真正的容器是卡片里的 card__list。
   * 这样不必精确命中窄窄的列表条，拖到卡片任何位置都能落进该组。
   */
  function resolveTaskList(target) {
    const list = target.closest('[data-drop-list="tasks"]');
    if (list) return list;
    const card = target.closest('.card');
    return card ? card.querySelector('[data-drop-list="tasks"]') : null;
  }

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
    handle.classList.add('is-dragging');

    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', drag.id ?? '');
    }
  });

  document.addEventListener('dragend', clearAll);

  document.addEventListener('dragover', (event) => {
    if (!drag) return;

    // ---------------- 拖分组：横向看 X，插到卡片左右两侧
    if (drag.kind === 'group') {
      const board = event.target.closest('[data-drop-list="groups"]');
      if (!board) return;
      event.preventDefault();

      const row = event.target.closest('[data-drag-kind="group"]');
      if (row && row.dataset.groupId !== drag.id) {
        mark(row, isAfter(row, event, 'x') ? 'is-drop-after' : 'is-drop-before');
      } else if (!row) {
        mark(board, 'is-drop-target');
      }
      return;
    }

    // ---------------- 拖任务：纵向看 Y，插到任务行上下两侧
    const list = resolveTaskList(event.target);
    if (!list) return;
    event.preventDefault();

    const row = event.target.closest('[data-task-id]');
    if (row && row.dataset.taskId !== drag.id && list.contains(row)) {
      mark(row, isAfter(row, event, 'y') ? 'is-drop-after' : 'is-drop-before');
    } else {
      mark(list, 'is-drop-target');
    }
  });

  document.addEventListener('drop', (event) => {
    if (!drag) return;

    if (drag.kind === 'group') {
      const board = event.target.closest('[data-drop-list="groups"]');
      if (!board || !onGroupDrop) return;
      event.preventDefault();

      const rows = [...board.querySelectorAll('[data-drag-kind="group"]')];
      const ids = rows.map((row) => row.dataset.groupId).filter((id) => id !== drag.id);
      const target = event.target.closest('[data-drag-kind="group"]');
      let index = ids.length;

      if (target && target.dataset.groupId !== drag.id) {
        const at = ids.indexOf(target.dataset.groupId);
        if (at >= 0) index = at + (isAfter(target, event, 'x') ? 1 : 0);
      }

      const groupId = drag.id;
      clearAll();
      onGroupDrop({ groupId, index });
      return;
    }

    const list = resolveTaskList(event.target);
    if (!list || !onTaskDrop) return;
    event.preventDefault();

    const rows = [...list.querySelectorAll('[data-task-id]')];
    const ids = rows.map((row) => row.dataset.taskId).filter((id) => id !== drag.id);
    const target = event.target.closest('[data-task-id]');
    let index = ids.length;

    if (target && target.dataset.taskId !== drag.id && list.contains(target)) {
      const at = ids.indexOf(target.dataset.taskId);
      if (at >= 0) index = at + (isAfter(target, event, 'y') ? 1 : 0);
    }

    const taskId = drag.id;
    const toGroupId = list.dataset.groupId;
    clearAll();
    onTaskDrop({ taskId, toGroupId, index });
  });
}
