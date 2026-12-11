/**
 * 动作层：业务动作的唯一入口。
 *
 * 每做一个动作都是同一个套路：调 api → 成功后重新拉一次 /state → 写进 store。
 * 为什么不「本地改一改就算了」：整份数据只有一两百 KB，重拉一次几毫秒，
 * 换来的是前端永远不可能和后端不一致。等你确定要优化再改成增量更新，其他层不用动。
 *
 * 这一层不碰 DOM，也不弹提示——失败就抛，由调用方决定怎么呈现。
 */

import { api } from './api.js';
import { setState } from './store.js';

export async function refresh() {
  const next = await api.getState();
  setState(next);
  return next;
}

// ---------------------------------------------------------------- 分组

export async function createGroup(name, note, style = null) {
  const payload = { name, note: note ?? null };
  if (style) payload.style = style;
  await api.createGroup(payload);
  return refresh();
}

export async function updateGroup(id, patch) {
  await api.updateGroup(id, patch);
  return refresh();
}

/** 删除分组：返回后端结果（moved 条数 + 每条 {task_id,status}），供"整组撤销"用 */
export async function deleteGroup(id) {
  const result = await api.deleteGroup(id);
  await refresh();
  return result;
}

export async function reorderGroups(ids) {
  await api.reorderGroups(ids);
  return refresh();
}

// ---------------------------------------------------------------- 任务

export async function createTask(payload) {
  await api.createTask(payload);
  return refresh();
}

export async function updateTask(id, patch) {
  await api.updateTask(id, patch);
  return refresh();
}

export async function removeTask(id) {
  await api.deleteTask(id);
  return refresh();
}

export async function restoreTask(id) {
  await api.restoreTask(id);
  return refresh();
}

/**
 * 批量恢复（整组撤销用）：逐个 POST restore，最后只刷新一次。
 * 串行而不并发，是为了让后端日志里的顺序和用户看到的一致，也避免几十个请求同时打服务。
 */
export async function restoreTasks(ids) {
  for (const id of ids) await api.restoreTask(id);
  return refresh();
}

/** 显式设置状态：完成 / 取消完成 / 恢复，都用它，语义比 toggle 明确 */
export async function setTaskStatus(id, status, reason = null) {
  await api.setStatus(id, status, reason);
  return refresh();
}

/** 完成 / 取消完成：一个按钮两种含义 */
export async function toggleDone(task) {
  const next = task.status === 'done' ? 'normal' : 'done';
  await api.setStatus(task.task_id, next);
  return refresh();
}

export async function suspendTask(id, reason) {
  await api.setStatus(id, 'suspended', reason);
  return refresh();
}

export async function resumeTask(id) {
  await api.setStatus(id, 'normal');
  return refresh();
}

export async function moveTask(taskId, groupId, index) {
  await api.moveTask(taskId, groupId, index);
  return refresh();
}

export async function reorderTasks(groupId, ids) {
  await api.reorderTasks(groupId, ids);
  return refresh();
}
