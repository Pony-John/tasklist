/**
 * 派生数据（selectors）：把原始 state 算成视图需要的形状。
 *
 * 全部是纯函数：输入 state，输出数组/数字，不读全局、不碰 DOM。
 * 好处是以后想加筛选、分组、统计，都只在这里加函数，视图层按需调用。
 */

export function sortedGroups(state) {
  return state.groups.slice().sort((a, b) => a.sort_index - b.sort_index);
}

export function groupById(state, groupId) {
  return state.groups.find((group) => group.group_id === groupId) ?? null;
}

/** 某组的任务，默认过滤软删除；按 sort_index 升序（永不用数组下标当顺序） */
export function tasksOf(state, groupId, { includeDeleted = false } = {}) {
  return state.tasks
    .filter((task) => task.group_id === groupId && (includeDeleted || task.deleted_at === null))
    .slice()
    .sort((a, b) => a.sort_index - b.sort_index);
}

/** 某组已软删除的任务 */
export function deletedTasksOf(state, groupId) {
  return state.tasks
    .filter((task) => task.group_id === groupId && task.deleted_at !== null)
    .slice()
    .sort((a, b) => a.sort_index - b.sort_index);
}

/** 某组“还在做的事”：未删除、且未完成。卡片主列表只显示这些 */
export function activeTasksOf(state, groupId) {
  return tasksOf(state, groupId).filter((task) => task.status !== 'done');
}

/** 某组已完成的任务：按完成时间从新到旧（刚完成的排在最上面，看得见它去哪了） */
export function doneTasksOf(state, groupId) {
  return tasksOf(state, groupId)
    .filter((task) => task.status === 'done')
    .sort((a, b) => {
      const left = a.completed_at ?? '';
      const right = b.completed_at ?? '';
      if (left === right) return a.sort_index - b.sort_index;
      return left < right ? 1 : -1;
    });
}

/** 全站回收站：所有已软删除的任务，按删除时间从新到旧 */
export function allDeletedTasks(state) {
  return state.tasks
    .filter((task) => task.deleted_at !== null)
    .slice()
    .sort((a, b) => {
      const left = a.deleted_at ?? '';
      const right = b.deleted_at ?? '';
      if (left === right) return b.sort_index - a.sort_index;
      return left < right ? 1 : -1;
    });
}

/** 计数：待办 = 非完成且非挂起，挂起单独统计，完成单独统计 */
export function countsOf(state, groupId) {
  const alive = tasksOf(state, groupId);
  return {
    total: alive.length,
    open: alive.filter((task) => task.status === 'normal').length,
    suspended: alive.filter((task) => task.status === 'suspended').length,
    done: alive.filter((task) => task.status === 'done').length,
  };
}

/** 全部分组的任务合计，用于侧栏顶部总数 */
export function totalCounts(state) {
  const alive = state.tasks.filter((task) => task.deleted_at === null);
  return {
    open: alive.filter((task) => task.status === 'normal').length,
    suspended: alive.filter((task) => task.status === 'suspended').length,
    done: alive.filter((task) => task.status === 'done').length,
  };
}

/**
 * 该组未完成任务的 ID 序列（= 卡片主列表里能拖的行）。
 * 已完成的任务不参与拖拽，后端也把它们固定排在尾部，所以这个序列直接就是落点语义。
 */
export function orderedTaskIds(state, groupId) {
  return activeTasksOf(state, groupId).map((task) => task.task_id);
}

/** 该组已完成任务的 ID 序列（按存储顺序），提交排序时补在后面凑齐全量 */
export function doneTaskIds(state, groupId) {
  return tasksOf(state, groupId)
    .filter((task) => task.status === 'done')
    .sort((a, b) => a.sort_index - b.sort_index)
    .map((task) => task.task_id);
}

/** 分组 ID 序列，拖拽重排时交给后端（必须全量） */
export function orderedGroupIds(state) {
  return sortedGroups(state).map((group) => group.group_id);
}
