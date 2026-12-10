/**
 * 装配层：把各层接起来，并持有「界面状态」。
 *
 * 这里做三件事：
 *   1. 事件委托：整个页面只有一个 click 监听，靠 data-action 分发。
 *   2. 流程编排：需要弹窗的动作（新建、编辑、挂起）在这里组织。
 *   3. 界面状态：当前选中分组、主题。这些不属于后端事实，所以不放 store。
 */

import * as actions from './core/actions.js';
import * as store from './core/store.js';
import { groupById, orderedGroupIds, orderedTaskIds, sortedGroups, deletedTasksOf, tasksOf } from './core/selectors.js';
import { render } from './ui/view.js';
import { askConfirm, askForm } from './ui/dialog.js';
import { toast } from './ui/toast.js';
import { enableDnd } from './ui/dnd.js';

const THEMES = ['light', 'dark', 'contrast'];
const THEME_KEY = 'tasklist.theme';

const ui = {
  theme: loadTheme(),
};

// ---------------------------------------------------------------- 启动

document.documentElement.dataset.theme = ui.theme;
store.subscribe(draw);
enableDnd({ onTaskDrop: handleTaskDrop, onGroupDrop: handleGroupDrop });
document.addEventListener('click', onClick);

draw();
boot();

// ---------------------------------------------------------------- 渲染与连接

function draw() {
  render({ state: store.getState(), ui });
}

function setConn(state, text) {
  const node = document.getElementById('conn');
  if (!node) return;
  node.dataset.state = state;
  node.textContent = text;
}

async function boot() {
  setConn('idle', '连接中…');
  try {
    await actions.refresh();
    setConn('online', '已连接');
  } catch (error) {
    setConn('offline', '未连接');
    toast(error.message ?? '连接失败', { type: 'error', timeout: 6000 });
  }
}

/** 统一兜底：任何动作抛错都变成一条红提示，不让页面崩掉 */
function guard(task) {
  Promise.resolve()
    .then(task)
    .catch((error) => {
      toast(error.message ?? '操作失败', { type: 'error', timeout: 5000 });
    });
}

// ---------------------------------------------------------------- 事件分发

function onClick(event) {
  const trigger = event.target.closest('[data-action]');
  if (!trigger) return;

  const action = trigger.dataset.action;
  const id = trigger.dataset.id ?? null;

  switch (action) {
    case 'theme':
      cycleTheme();
      return;

    case 'refresh':
      guard(async () => {
        await actions.refresh();
        setConn('online', '已连接');
        toast('已刷新');
      });
      return;

    case 'new-group':
      guard(newGroupFlow);
      return;

    case 'edit-group':
      guard(() => editGroupFlow(id));
      return;

    case 'delete-group':
      guard(() => deleteGroupFlow(id));
      return;

    case 'new-task':
      guard(() => newTaskFlow(trigger.dataset.groupId ?? '0'));
      return;

    case 'edit-task':
      guard(() => editTaskFlow(id));
      return;

    case 'toggle-task':
      guard(() => toggleTaskFlow(id));
      return;

    case 'suspend-task':
      guard(() => suspendTaskFlow(id));
      return;

    case 'resume-task':
      guard(async () => {
        await actions.resumeTask(id);
        toast('已恢复为待办');
      });
      return;

    case 'delete-task':
      guard(() => deleteTaskFlow(id));
      return;

    case 'restore-task':
      guard(async () => {
        await actions.restoreTask(id);
        toast('已撤销删除');
      });
      return;

    default:
  }
}

// ---------------------------------------------------------------- 分组流程

/** 颜色选项：值直接对应数据里的 group.style.tone（'auto' = null，交给前端按 ID 取色） */
const TONE_OPTIONS = [
  { value: 'auto', label: '自动（按分组固定）' },
  { value: '1', label: '蓝' },
  { value: '2', label: '琥珀' },
  { value: '3', label: '青绿' },
  { value: '4', label: '玫瑰' },
  { value: '5', label: '紫' },
  { value: '6', label: '橄榄' },
  { value: '7', label: '天青' },
  { value: '8', label: '灰' },
];

function toneFromForm(value) {
  return value === 'auto' ? null : Number(value);
}

async function newGroupFlow() {
  const values = await askForm({
    title: '新建分组',
    fields: [
      { name: 'name', label: '分组名', required: true, placeholder: '例如：健身' },
      { name: 'tone', label: '帽子颜色', type: 'select', value: 'auto', options: TONE_OPTIONS },
      { name: 'note', label: '备注', type: 'textarea', placeholder: '可不填，鼠标悬停分组时显示' },
    ],
    submitText: '创建',
  });
  if (!values) return;

  await actions.createGroup(values.name, values.note || null, { tone: toneFromForm(values.tone) });
  toast('已创建分组');
}

async function editGroupFlow(id) {
  const group = groupById(store.getState(), id);
  if (!group) return;

  const isInbox = group.group_id === '0';
  const currentTone = group.style?.tone ?? null;
  const values = await askForm({
    title: `分组设置「${group.name}」`,
    description: isInbox ? '收集箱名称固定，只能改备注与颜色。' : '',
    fields: [
      {
        name: 'name',
        label: '分组名',
        value: group.name,
        required: !isInbox,
        disabled: isInbox,
      },
      {
        name: 'tone',
        label: '帽子颜色',
        type: 'select',
        value: currentTone === null ? 'auto' : String(currentTone),
        options: TONE_OPTIONS,
      },
      { name: 'note', label: '备注', type: 'textarea', value: group.note ?? '' },
    ],
  });
  if (!values) return;

  const patch = { note: values.note || null };
  if (!isInbox) patch.name = values.name;
  const nextTone = toneFromForm(values.tone);
  // 只在真的改了才写，避免一次无意义落盘
  if (nextTone !== currentTone) patch.style = { tone: nextTone };

  await actions.updateGroup(group.group_id, patch);
  toast('已保存');
}

async function deleteGroupFlow(id) {
  const group = groupById(store.getState(), id);
  if (!group) return;

  const live = tasksOf(store.getState(), group.group_id);
  const trash = deletedTasksOf(store.getState(), group.group_id);

  // 组内还有未删除任务：后端本来就会拒绝（409）。
  // 这里先讲清楚"为什么删不掉、该怎么办"，而不是弹一个误导人的"确定要删吗"。
  if (live.length > 0) {
    const done = live.filter((task) => task.status === 'done').length;
    const doneText = done > 0 ? `（其中 ${done} 个已完成）` : '';
    await askConfirm({
      title: `「${group.name}」里还有 ${live.length} 个任务`,
      message: `为避免误删，非空分组不能直接删除${doneText}，服务器的删除请求会被拒绝。请先把任务拖到别的分组，或在任务行点「删除」移进回收站。`,
      confirmText: '知道了',
      hideCancel: true,
    });
    return;
  }

  // 组内只剩回收站条目：会随分组一起永久清除，必须说清楚
  const hasTrash = trash.length > 0;
  const confirmed = await askConfirm({
    title: `删除分组「${group.name}」？`,
    message: hasTrash
      ? `组内已没有未删除任务，但回收站里还有 ${trash.length} 项。删除分组会把它们一并永久清除，无法撤销。`
      : '这个分组是空的，删除后不可撤销。',
    confirmText: hasTrash ? '连回收站一起删除' : '删除分组',
    danger: true,
  });
  if (!confirmed) return;

  await actions.deleteGroup(id);
  toast(hasTrash ? `已删除分组，并清除 ${trash.length} 项回收站记录` : '已删除分组');
}

// ---------------------------------------------------------------- 任务流程

function composeDue(date, time) {
  if (!date) return null;
  return time ? `${date}T${time}` : date;
}

function groupOptions() {
  return sortedGroups(store.getState()).map((group) => ({ value: group.group_id, label: group.name }));
}

async function newTaskFlow(groupId) {
  const values = await askForm({
    title: '新建任务',
    fields: [
      { name: 'title', label: '任务', required: true, placeholder: '一句话说清要做什么' },
      { name: 'group_id', label: '分组', type: 'select', value: groupId, options: groupOptions() },
      { name: 'date', label: '截止日期', type: 'date' },
      { name: 'time', label: '截止时间', type: 'time' },
      { name: 'note', label: '备注', type: 'textarea' },
    ],
    submitText: '创建',
  });
  if (!values) return;

  await actions.createTask({
    title: values.title,
    group_id: values.group_id,
    due_at: composeDue(values.date, values.time),
    note: values.note || null,
  });
  toast('已创建任务');
}

async function editTaskFlow(id) {
  const state = store.getState();
  const task = state.tasks.find((item) => item.task_id === id);
  if (!task) return;

  const [datePart = '', timePart = ''] = (task.due_at ?? '').split('T');

  const values = await askForm({
    title: '编辑任务',
    fields: [
      { name: 'title', label: '任务', value: task.title, required: true },
      { name: 'group_id', label: '分组', type: 'select', value: task.group_id, options: groupOptions() },
      { name: 'date', label: '截止日期', type: 'date', value: datePart },
      { name: 'time', label: '截止时间', type: 'time', value: timePart },
      { name: 'note', label: '备注', type: 'textarea', value: task.note ?? '' },
    ],
  });
  if (!values) return;

  const patch = {
    title: values.title,
    due_at: composeDue(values.date, values.time),
    note: values.note || null,
  };
  if (values.group_id !== task.group_id) patch.group_id = values.group_id;

  await actions.updateTask(task.task_id, patch);
  toast('已保存');
}

async function toggleTaskFlow(id) {
  const task = store.getState().tasks.find((item) => item.task_id === id);
  if (!task) return;
  await actions.toggleDone(task);
}

async function suspendTaskFlow(id) {
  const task = store.getState().tasks.find((item) => item.task_id === id);
  if (!task) return;

  const values = await askForm({
    title: `挂起「${task.title}」`,
    description: '挂起表示在等外部条件，不是你的责任。原因必填，会显示在任务行上。',
    fields: [{ name: 'reason', label: '挂起原因', required: true, placeholder: '例如：等待盖章流程' }],
    submitText: '挂起',
  });
  if (!values) return;

  await actions.suspendTask(id, values.reason);
  toast('已挂起');
}

async function deleteTaskFlow(id) {
  await actions.removeTask(id);
  toast('已删除，可撤销', {
    actionLabel: '撤销',
    timeout: 5000,
    onAction: () => guard(() => actions.restoreTask(id)),
  });
}

// ---------------------------------------------------------------- 拖拽落点

function handleTaskDrop({ taskId, toGroupId, index }) {
  guard(async () => {
    const state = store.getState();
    const task = state.tasks.find((item) => item.task_id === taskId);
    if (!task) return;

    // 先算出目标顺序，再判断是否真的变化，避免无意义的请求与重绘
    const ids = orderedTaskIds(state, toGroupId).filter((id) => id !== taskId);
    const at = Math.max(0, Math.min(index, ids.length));
    ids.splice(at, 0, taskId);

    if (task.group_id === toGroupId) {
      const current = orderedTaskIds(state, toGroupId);
      if (current.join('|') === ids.join('|')) return;
      await actions.reorderTasks(toGroupId, ids);
      return;
    }

    await actions.moveTask(taskId, toGroupId, at);
  });
}

function handleGroupDrop({ groupId, index }) {
  guard(async () => {
    const state = store.getState();
    const ids = orderedGroupIds(state).filter((id) => id !== groupId);
    const at = Math.max(0, Math.min(index, ids.length));
    ids.splice(at, 0, groupId);

    if (orderedGroupIds(state).join('|') === ids.join('|')) return;
    await actions.reorderGroups(ids);
  });
}

// ---------------------------------------------------------------- 主题

function loadTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  return THEMES.includes(saved) ? saved : 'light';
}

function cycleTheme() {
  const next = THEMES[(THEMES.indexOf(ui.theme) + 1) % THEMES.length];
  ui.theme = next;
  document.documentElement.dataset.theme = next;
  localStorage.setItem(THEME_KEY, next);
  toast(`主题：${next}`);
}
