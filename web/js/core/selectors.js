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

/** 该组活任务的 ID 序列，拖拽重排时原样交给后端 */
export function orderedTaskIds(state, groupId) {
  return tasksOf(state, groupId).map((task) => task.task_id);
}

/** 分组 ID 序列，拖拽重排时交给后端（必须全量） */
export function orderedGroupIds(state) {
  return sortedGroups(state).map((group) => group.group_id);
}
