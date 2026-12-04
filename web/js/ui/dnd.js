/**
 * 拖拽：只负责「谁被拖、落到哪个位置」，落点算完就交给回调。
 * 它不知道任务、分组的业务含义，也不知道怎么发请求——换一种拖拽库时只替换这个文件。
 *
 * 约定：
 *   - 可拖元素带 data-drag-kind="task|group"
 *   - 可放容器带 data-drop-list="tasks|groups"，任务容器另有 data-group-id
 */
export function enableDnd({ onTaskDrop, onGroupDrop }) {
  let drag = null;
  let draggingEl = null;

  function clearDropMarks() {
    for (const node of document.querySelectorAll('.is-drop-target')) node.classList.remove('is-drop-target');
  }

  function clearAll() {
    clearDropMarks();
    if (draggingEl) draggingEl.classList.remove('is-dragging');
    draggingEl = null;
    drag = null;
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

    if (drag.kind === 'group') {
      const list = event.target.closest('[data-drop-list="groups"]');
      if (!list) return;
      event.preventDefault();
      const row = event.target.closest('[data-drag-kind="group"]');
      if (row && row.dataset.groupId !== drag.id) {
        clearDropMarks();
        row.classList.add('is-drop-target');
      }
      return;
    }

    const list = event.target.closest('[data-drop-list="tasks"]');
    if (!list) return;
    event.preventDefault();
    const row = event.target.closest('[data-task-id]');
    if (row && row.dataset.taskId !== drag.id) {
      clearDropMarks();
      row.classList.add('is-drop-target');
    }
  });

  document.addEventListener('drop', (event) => {
    if (!drag) return;

    if (drag.kind === 'group') {
      const list = event.target.closest('[data-drop-list="groups"]');
      if (!list || !onGroupDrop) return;
      event.preventDefault();

      const rows = [...list.querySelectorAll('[data-drag-kind="group"]')];
      const ids = rows.map((row) => row.dataset.groupId).filter((id) => id !== drag.id);
      const target = event.target.closest('[data-drag-kind="group"]');
      let index = ids.length;

      if (target && target.dataset.groupId !== drag.id) {
        const at = ids.indexOf(target.dataset.groupId);
        const rect = target.getBoundingClientRect();
        const after = event.clientY - rect.top > rect.height / 2;
        index = at + (after ? 1 : 0);
      }

      const groupId = drag.id;
      clearAll();
      onGroupDrop({ groupId, index });
      return;
    }

    const list = event.target.closest('[data-drop-list="tasks"]');
    if (!list || !onTaskDrop) return;
    event.preventDefault();

    const rows = [...list.querySelectorAll('[data-task-id]')];
    const ids = rows.map((row) => row.dataset.taskId).filter((id) => id !== drag.id);
    const target = event.target.closest('[data-task-id]');
    let index = ids.length;

    if (target && target.dataset.taskId !== drag.id) {
      const at = ids.indexOf(target.dataset.taskId);
      const rect = target.getBoundingClientRect();
      const after = event.clientY - rect.top > rect.height / 2;
      index = at + (after ? 1 : 0);
    }

    const taskId = drag.id;
    const toGroupId = list.dataset.groupId;
    clearAll();
    onTaskDrop({ taskId, toGroupId, index });
  });
}
