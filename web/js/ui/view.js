/**
 * 视图层：state → DOM。纯渲染，不 fetch、不弹窗、不改 state。
 *
 * 布局形态：左侧分组栏（可点选、可拖拽排序）+ 右侧当前分组任务区。
 * 换布局（平铺卡片、看板、时间轴）只改这个文件。
 */

import { el, clear } from './dom.js';
import { countsOf, deletedTasksOf, groupById, sortedGroups, tasksOf } from '../core/selectors.js';
import { formatDue } from './format.js';

export function render({ state, ui }) {
  renderSidebar(state, ui);
  renderContent(state, ui);
}

// ---------------------------------------------------------------- 左侧分组栏

function renderSidebar(state, ui) {
  const sidebar = document.getElementById('sidebar');
  clear(sidebar);

  const groups = sortedGroups(state);
  if (groups.length === 0) {
    sidebar.append(el('div', { class: 'empty', text: '还没有分组。点右上角「+ 新建分组」。' }));
    return;
  }

  sidebar.append(
    el('ul', { class: 'group-list' }, groups.map((group) => groupRow(state, group, ui))),
  );
}

function groupRow(state, group, ui) {
  const counts = countsOf(state, group.group_id);
  return el(
    'li',
    {
      class: `group${group.group_id === ui.activeGroupId ? ' is-active' : ''}`,
      'data-group-id': group.group_id,
      'data-action': 'select-group',
      draggable: 'true',
      'data-drag-kind': 'group',
      title: '拖动可调整分组顺序',
    },
    [
      el('span', { class: 'group__name', text: group.name }),
      el('span', { class: 'group__count', text: String(counts.open) }),
    ],
  );
}

// ---------------------------------------------------------------- 右侧任务区

function renderContent(state, ui) {
  const content = document.getElementById('content');
  clear(content);

  const groups = sortedGroups(state);
  const group = groupById(state, ui.activeGroupId) ?? groups[0];
  if (!group) return;

  const counts = countsOf(state, group.group_id);
  const tasks = tasksOf(state, group.group_id);
  const deleted = deletedTasksOf(state, group.group_id);

  const sub = `${counts.open} 待办 · ${counts.suspended} 挂起 · ${counts.done} 完成`;

  content.append(
    el('header', { class: 'content__head' }, [
      el('div', {}, [
        el('h2', { class: 'content__title', text: group.name }),
        el('p', { class: 'content__sub', text: sub }),
      ]),
      el('div', { class: 'content__tools' }, [
        el('button', {
          type: 'button',
          class: 'btn',
          'data-action': 'new-task',
          'data-group-id': group.group_id,
          text: '+ 新建任务',
        }),
        el('button', {
          type: 'button',
          class: 'btn btn--quiet',
          'data-action': 'edit-group',
          'data-id': group.group_id,
          text: '设置',
        }),
        group.group_id === '0'
          ? null
          : el('button', {
              type: 'button',
              class: 'btn btn--danger',
              'data-action': 'delete-group',
              'data-id': group.group_id,
              text: '删除',
            }),
      ]),
    ]),
  );

  content.append(
    el(
      'div',
      { class: 'task-area', 'data-drop-list': 'tasks', 'data-group-id': group.group_id },
      [
        tasks.length === 0
          ? el('div', { class: 'empty', text: '这个分组还没有任务。' })
          : el('ul', { class: 'task-list' }, tasks.map((task) => taskRow(task))),
      ],
    ),
  );

  if (deleted.length > 0) content.append(trashEl(deleted));
}

function trashEl(deleted) {
  return el('details', { class: 'trash' }, [
    el('summary', { text: `回收站 ${deleted.length} 项` }),
    el('ul', { class: 'trash-list' }, deleted.map((task) => taskRow(task))),
  ]);
}

// ---------------------------------------------------------------- 任务行

function taskRow(task) {
  const done = task.status === 'done';
  const suspended = task.status === 'suspended';
  const deleted = task.deleted_at !== null;

  const meta = [];
  if (task.due_at) meta.push(el('span', { class: 'task__due', text: formatDue(task.due_at) }));
  if (suspended && task.suspend_reason) {
    meta.push(el('span', { class: 'task__reason', text: `挂起：${task.suspend_reason}` }));
  }
  if (task.note) meta.push(el('span', { class: 'task__note', text: task.note, title: task.note }));

  return el(
    'li',
    {
      class: 'task',
      'data-task-id': task.task_id,
      'data-status': task.status,
      'data-deleted': String(deleted),
      draggable: deleted ? 'false' : 'true',
      'data-drag-kind': deleted ? null : 'task',
    },
    [
      el('button', {
        type: 'button',
        class: 'check',
        'data-action': deleted ? 'restore-task' : 'toggle-task',
        'data-id': task.task_id,
        'aria-label': deleted ? '撤销删除' : done ? '标记为未完成' : '标记为完成',
        title: deleted ? '撤销删除' : done ? '取消完成' : '标记完成',
      }),
      el('div', { class: 'task__body' }, [
        el('span', { class: 'task__title', text: task.title }),
        meta.length > 0 ? el('div', { class: 'task__meta' }, meta) : null,
      ]),
      el('div', { class: 'task__tools' }, deleted ? restoreButton(task) : taskButtons(task, suspended)),
    ],
  );
}

function taskButtons(task, suspended) {
  return [
    el('button', {
      type: 'button',
      class: 'btn btn--mini btn--quiet',
      'data-action': 'edit-task',
      'data-id': task.task_id,
      text: '编辑',
    }),
    suspended
      ? el('button', {
          type: 'button',
          class: 'btn btn--mini btn--quiet',
          'data-action': 'resume-task',
          'data-id': task.task_id,
          text: '恢复',
        })
      : el('button', {
          type: 'button',
          class: 'btn btn--mini btn--quiet',
          'data-action': 'suspend-task',
          'data-id': task.task_id,
          text: '挂起',
        }),
    el('button', {
      type: 'button',
      class: 'btn btn--mini btn--danger',
      'data-action': 'delete-task',
      'data-id': task.task_id,
      text: '删除',
    }),
  ];
}

function restoreButton(task) {
  return el('button', {
    type: 'button',
    class: 'btn btn--mini btn--quiet',
    'data-action': 'restore-task',
    'data-id': task.task_id,
    text: '撤销',
  });
}
