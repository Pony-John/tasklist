/**
 * 装配层：把各层接起来，并持有「界面状态」。
 *
 * 这里做三件事：
 *   1. 事件委托：整个页面只有一个 click 监听，靠 data-action 分发。
 *   2. 流程编排：需要弹窗、动画、撤销的动作（新建、编辑、挂起、完成、删除）在这里组织。
 *   3. 界面状态：主题、是否显示已完成。这些不属于后端事实，所以不放 store。
 *
 * 一条重要的约定：数据以服务端为准，动作一发出就立刻重拉 /state。
 * 但“完成”是个例外——为了让用户先看见“打勾、划线”，再看见它飞进已完成区，
 * 重绘会被人为挂起 0.4 秒（pendingDone），数据其实早已落库。
 */

import * as actions from './core/actions.js';
import * as store from './core/store.js';
import {
  allDeletedTasks,
  deletedTasksOf,
  doneTaskIds,
  groupById,
  orderedGroupIds,
  orderedTaskIds,
  sortedGroups,
  tasksOf,
} from './core/selectors.js';
import { render } from './ui/view.js';
import { askConfirm, askForm } from './ui/dialog.js';
import { toast } from './ui/toast.js';
import { enableDnd } from './ui/dnd.js';
import { openEmojiPicker, closeEmojiPicker } from './ui/emoji.js';
import { colorPatch, colorValueOf } from './ui/swatches.js';
import { showUndo } from './ui/undo.js';
import { openTrashPanel, closeTrashPanel, isTrashPanelOpen } from './ui/trash.js';

const THEMES = ['light', 'dark', 'contrast'];
const THEME_KEY = 'tasklist.theme';
const SHOW_DONE_KEY = 'tasklist.showDone';
const DONE_MOVE_DELAY = 400;   // 打勾之后停留 0.4 秒，再挪进折叠区

// 一行版本声明：怀疑"改了没生效"时，看控制台这一行就知道浏览器到底加载了哪版
console.info('[清单] 前端 1.0.5');

const ui = {
  theme: loadTheme(),
  showDone: loadShowDone(),
  pendingDone: new Map(),      // taskId → { timer, groupId, before, rect }
};

/** 回收站浮层开着时，这个函数用来就地刷新列表（关掉就置空） */
let trashRefresh = null;

// ---------------------------------------------------------------- 启动

document.documentElement.dataset.theme = ui.theme;
store.subscribe(() => { if (ui.pendingDone.size === 0) draw(); });
enableDnd({ onTaskDrop: handleTaskDrop, onGroupDrop: handleGroupDrop });
document.addEventListener('click', onClick);

draw();
boot();

// ---------------------------------------------------------------- 渲染与连接

function draw() {
  const state = store.getState();
  render({ state, ui });
  updateTrashBadge(state);
  updateDoneToggle();
}

/** 顶栏开关：文案与 aria-pressed 跟着 ui.showDone 走 */
function updateDoneToggle() {
  const button = document.getElementById('done-toggle');
  if (!button) return;
  button.setAttribute('aria-pressed', String(ui.showDone));
  const label = document.getElementById('done-toggle-label');
  if (label) label.textContent = ui.showDone ? '隐藏已完成' : '显示已完成';
}

function updateTrashBadge(state) {
  const count = allDeletedTasks(state).length;
  const badge = document.getElementById('trash-count');
  if (badge) badge.textContent = String(count);
  const entry = document.getElementById('trash-entry');
  if (entry) {
    if (count === 0) entry.dataset.empty = '1';
    else delete entry.dataset.empty;
  }
  // 回收站浮层开着的时候，数量变了就同步刷新列表；关掉了就把刷新句柄丢掉
  if (isTrashPanelOpen()) {
    if (trashRefresh) trashRefresh();
  } else {
    trashRefresh = null;
  }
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

    case 'pick-icon':
      pickIconFlow(id, trigger);
      return;

    case 'open-trash':
      toggleTrashPanel(trigger);
      return;

    case 'toggle-show-done':
      toggleShowDone();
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
      // 卡片里已经没有删除项了，这条留给以后的入口复用
      guard(async () => {
        await actions.restoreTask(id);
        toast('已撤销删除');
      });
      return;

    default:
  }
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeEmojiPicker();
});

// ---------------------------------------------------------------- 分组图标

/** 点帽子前面的图标位：弹出本地 emoji 面板，选完立刻写进 group.style.icon */
function pickIconFlow(groupId, anchor) {
  const group = groupById(store.getState(), groupId);
  if (!group) return;
  const current = group.style?.icon ?? null;

  openEmojiPicker({
    anchor,
    current,
    onPick: (emoji) => guard(async () => {
      await actions.updateGroup(group.group_id, { style: { icon: emoji } });
    }),
    onClear: () => guard(async () => {
      await actions.updateGroup(group.group_id, { style: { icon: null } });
    }),
  });
}

// ---------------------------------------------------------------- 回收站

function toggleTrashPanel(anchor) {
  if (isTrashPanelOpen()) {
    closeTrashPanel();
    trashRefresh = null;
    return;
  }

  const panel = openTrashPanel({
    anchor,
    getRows: () => {
      const state = store.getState();
      return allDeletedTasks(state).map((task) => ({
        task,
        groupName: groupById(state, task.group_id)?.name ?? '未知分组',
      }));
    },
    onRestore: (taskId, refreshList) => {
      guard(async () => {
        await actions.restoreTask(taskId);
        refreshList();
        toast('已撤销删除');
      });
    },
  });
  trashRefresh = panel ? panel.refresh : null;
}

// ---------------------------------------------------------------- 显示 / 隐藏已完成

function toggleShowDone() {
  ui.showDone = !ui.showDone;
  saveShowDone();
  draw();
}

// ---------------------------------------------------------------- 分组流程

/** 颜色字段：色卡控件，值是 'auto' / 'tone:N' / '#hex' 三种之一 */
const TONE_FIELD = (value) => ({
  name: 'color',
  label: '帽子颜色',
  type: 'swatches',
  value,
});

async function newGroupFlow() {
  const values = await askForm({
    title: '新建分组',
    fields: [
      { name: 'name', label: '分组名', required: true, placeholder: '例如：健身' },
      TONE_FIELD('auto'),
      { name: 'note', label: '备注', type: 'textarea', placeholder: '可不填，鼠标悬停分组时显示' },
    ],
    submitText: '创建',
  });
  if (!values) return;

  await actions.createGroup(values.name, values.note || null, colorPatch(values.color));
  toast('已创建分组');
}

async function editGroupFlow(id) {
  const group = groupById(store.getState(), id);
  if (!group) return;

  const isInbox = group.group_id === '0';
  const currentColor = colorValueOf(group.style);
  const values = await askForm({
    title: `编辑分组「${group.name}」`,
    description: isInbox ? '收集箱名称固定，只能改备注与颜色。' : '',
    fields: [
      {
        name: 'name',
        label: '分组名',
        value: group.name,
        required: !isInbox,
        disabled: isInbox,
      },
      TONE_FIELD(currentColor),
      { name: 'note', label: '备注', type: 'textarea', value: group.note ?? '' },
    ],
  });
  if (!values) return;

  const patch = { note: values.note || null };
  if (!isInbox) patch.name = values.name;
  // 只在真的改了才写，避免一次无意义落盘
  if (values.color !== currentColor) patch.style = colorPatch(values.color);

  await actions.updateGroup(group.group_id, patch);
  toast('已保存');
}

async function deleteGroupFlow(id) {
  const group = groupById(store.getState(), id);
  if (!group) return;

  const live = tasksOf(store.getState(), group.group_id);
  const trash = deletedTasksOf(store.getState(), group.group_id);
  const todo = live.filter((task) => task.status !== 'done').length;
  const done = live.length - todo;

  // 先把卡片的位置记下来：删完它就不在了，撤销按钮还要贴着它原来的位置出现
  const card = document.querySelector(`.card[data-group-id="${CSS.escape(id)}"]`);
  const rect = card?.getBoundingClientRect() ?? null;

  // 非空分组现在也能删，但要说清楚“东西去哪了、能不能回来”
  const message = live.length > 0
    ? `组内 ${live.length} 个任务（${todo} 待办、${done} 已完成）会全部标记为删除并移入收集箱，分组名随之消失。`
      + (trash.length > 0 ? `它的 ${trash.length} 项回收站记录也会一起搬进收集箱。` : '')
      + '点「撤销」或到顶栏回收站，都可以把它们弄回来。'
    : (trash.length > 0
      ? `组内已没有未删除任务，但回收站里还有 ${trash.length} 项，它们会一起搬进收集箱。`
      : '这个分组是空的，删除后不可撤销。');

  const confirmed = await askConfirm({
    title: `删除分组「${group.name}」？`,
    message,
    confirmText: live.length > 0 || trash.length > 0 ? '删除并移入收集箱' : '删除分组',
    danger: true,
  });
  if (!confirmed) return;

  const result = await actions.deleteGroup(id);
  const moved = Array.isArray(result?.tasks) ? result.tasks : [];

  if (moved.length === 0) {
    toast('已删除分组');
    return;
  }

  toast(`已删除分组，${moved.length} 项移入收集箱`);
  // 整组撤销：把它们全部从回收站捞回来，位置都在收集箱（原来的分组已经不存在）
  showUndo({
    rect,
    duration: 2400,           // 一次动了很多条，给的时间比单条删除长一点
    onUndo: () => guard(async () => {
      await actions.restoreTasks(moved.map((item) => item.task_id));
      toast(`已撤销，${moved.length} 项回到收集箱`);
    }),
  });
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

// ---------------------------------------------------------------- 完成 / 取消完成

async function toggleTaskFlow(id) {
  const task = store.getState().tasks.find((item) => item.task_id === id);
  if (!task) return;
  if (task.status === 'done') return undoCompleteFlow(task);

  const row = taskRowEl(id);
  const rect = row?.getBoundingClientRect() ?? null;
  const before = taskRects(task.group_id);

  // 先不动重绘，把这一行当成“已经完成”的样子：打勾 + 划线 + 变淡
  if (row) {
    row.dataset.status = 'done';
    row.classList.add('is-checking');
  }

  // 记住它原来的状态：挂起的任务被点完成，撤销时要退回“挂起”而不是“待办”
  const prevStatus = task.status;
  const prevReason = task.suspend_reason ?? null;

  const token = { timer: null, groupId: task.group_id, before, rect, prevStatus, prevReason };
  ui.pendingDone.set(task.task_id, token);

  try {
    // 数据立刻落库；界面重绘被 pendingDone 挂着
    await actions.setTaskStatus(task.task_id, 'done');
  } catch (error) {
    ui.pendingDone.delete(task.task_id);
    if (row) {
      row.dataset.status = task.status;
      row.classList.remove('is-checking');
    }
    throw error;
  }

  // 0.4 秒后：
  //   显示已完成时 → 重绘，让它从旧位置飞进已完成区；
  //   隐藏已完成时 → 原地震一下再淡出，重绘后列表里不再有它。
  token.timer = setTimeout(() => {
    token.timer = null;
    ui.pendingDone.delete(task.task_id);
    if (ui.showDone) {
      draw();
      playTaskFlip(before, task.task_id);
      return;
    }
    leaveRowThenDraw(task.task_id);
  }, DONE_MOVE_DELAY);

  // 撤销按钮在“刚点过的那一条旁边”，1.5 秒后自动消失
  showUndo({
    rect,
    onUndo: () => guard(async () => {
      const pending = ui.pendingDone.get(task.task_id);
      if (pending?.timer) clearTimeout(pending.timer);
      ui.pendingDone.delete(task.task_id);
      const beforeRects = taskRects(task.group_id);
      // 退回点击前的状态（原先是挂起，就还是挂起，原因也照旧）
      await actions.setTaskStatus(
        task.task_id,
        token.prevStatus === 'done' ? 'normal' : token.prevStatus,
        token.prevReason,
      );
      playTaskFlip(beforeRects);
      toast('已取消完成');
    }),
  });
}

/** 隐藏已完成时：刚打勾的那一行先淡出，再从列表里拿掉，避免“啪”一下凭空消失 */
function leaveRowThenDraw(taskId) {
  const row = taskRowEl(taskId);
  if (!row) {
    draw();
    return;
  }
  row.classList.add('is-leaving');
  setTimeout(() => {
    if (row.isConnected) draw();
  }, 180);
}

/** 已完成的条目被再点一下：退回未完成（可直接看到它回到列表里） */
async function undoCompleteFlow(task) {
  // 如果它还在那 0.4 秒的等待里，先把定时器掐掉，否则稍后还会被塞进折叠区
  const pending = ui.pendingDone.get(task.task_id);
  if (pending?.timer) clearTimeout(pending.timer);
  ui.pendingDone.delete(task.task_id);

  const before = taskRects(task.group_id);
  await actions.setTaskStatus(task.task_id, 'normal');
  playTaskFlip(before);
  toast('已取消完成');
}

// ---------------------------------------------------------------- 删除 / 撤销删除

async function deleteTaskFlow(id) {
  const task = store.getState().tasks.find((item) => item.task_id === id);
  if (!task) return;

  const rect = taskRowEl(id)?.getBoundingClientRect() ?? null;
  const before = taskRects(task.group_id);

  await actions.removeTask(id);
  playTaskFlip(before);   // 剩下的行平滑上移，补上空出来的位置

  showUndo({
    rect,
    onUndo: () => guard(async () => {
      await actions.restoreTask(id);
      toast('已撤销删除');
    }),
  });
}

// ---------------------------------------------------------------- 行位置动画（FLIP）

/** 记下某张卡片里所有任务行的位置（含折叠区里的已完成行） */
function taskRects(groupId) {
  const card = document.querySelector(`.card[data-group-id="${CSS.escape(groupId)}"]`);
  const map = new Map();
  if (!card) return map;
  for (const row of card.querySelectorAll('[data-task-id]')) {
    map.set(row.dataset.taskId, row.getBoundingClientRect());
  }
  return map;
}

function taskRowEl(taskId) {
  return document.querySelector(`.card [data-task-id="${CSS.escape(taskId)}"]`);
}

/**
 * FLIP：只给“位置变了”的行补一段“从旧位置滑到新位置”的动画。
 * 被打勾的那一条额外淡入，读起来就是“它被吸进折叠区了”。
 */
function playTaskFlip(before, movedId = null) {
  if (!before || before.size === 0) return;
  const cs = getComputedStyle(document.documentElement);
  const duration = cs.getPropertyValue('--motion-sort').trim() || '220ms';
  const ease = cs.getPropertyValue('--ease-sort').trim() || 'cubic-bezier(0.2, 0.9, 0.3, 1)';

  const touched = [];
  for (const [id, rect] of before) {
    const row = document.querySelector(`.card [data-task-id="${CSS.escape(id)}"]`);
    if (!row) continue;
    const now = row.getBoundingClientRect();
    const dx = rect.left - now.left;
    const dy = rect.top - now.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;

    row.style.transition = 'none';
    row.style.transform = `translate(${dx}px, ${dy}px)`;
    row.getBoundingClientRect();                  // 强制回流，让反向位移先生效
    row.style.transition = `transform ${duration} ${ease}`;
    row.style.transform = '';
    if (id === movedId) row.classList.add('is-arriving');
    touched.push(row);
  }

  setTimeout(() => {
    for (const row of touched) {
      if (!row.isConnected) continue;
      row.style.transition = '';
      row.style.transform = '';
      row.classList.remove('is-arriving');
    }
  }, 520);
}

// ---------------------------------------------------------------- 拖拽落点

function handleTaskDrop({ taskId, toGroupId, index }) {
  guard(async () => {
    const state = store.getState();
    const task = state.tasks.find((item) => item.task_id === taskId);
    if (!task) return;

    // 先算出目标顺序，再判断是否真的变化，避免无意义的请求与重绘。
    // 注意：这里只排「未完成的行」，提交时再把已完成补在尾部（后端也是这个顺序）。
    const activeIds = orderedTaskIds(state, toGroupId).filter((id) => id !== taskId);
    const at = Math.max(0, Math.min(index, activeIds.length));
    activeIds.splice(at, 0, taskId);

    if (task.group_id === toGroupId) {
      const current = orderedTaskIds(state, toGroupId);
      if (current.join('|') === activeIds.join('|')) return;
      await actions.reorderTasks(toGroupId, [...activeIds, ...doneTaskIds(state, toGroupId)]);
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

// ---------------------------------------------------------------- 界面状态持久化

function loadShowDone() {
  try {
    return localStorage.getItem(SHOW_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveShowDone() {
  try {
    localStorage.setItem(SHOW_DONE_KEY, ui.showDone ? '1' : '0');
  } catch {
    /* 存不下就算了，只是下次回到默认的“隐藏已完成” */
  }
}
