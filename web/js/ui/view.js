/**
 * 视图层：state → DOM。纯渲染，不 fetch、不弹窗、不改 state。
 *
 * 布局形态：一个平铺画布，每个分组一张卡片（圆角矩形），卡片内是该组任务。
 * 换布局（看板、列表、时间轴）只改这个文件，数据层与状态层不参与。
 */

import { el, clear } from './dom.js';
import { countsOf, deletedTasksOf, sortedGroups, tasksOf } from '../core/selectors.js';
import { formatDue } from './format.js';

export function render({ state }) {
  const board = document.getElementById('board');
  clear(board);

  const groups = sortedGroups(state);
  if (groups.length === 0) {
    board.append(el('div', { class: 'empty', text: '还没有分组。点右上角「+ 新建分组」。' }));
    return;
  }

  for (const group of groups) board.append(cardEl(state, group));
}

// ---------------------------------------------------------------- 帽子色号

const TONE_COUNT = 8;     // 色板总数，对应 tokens.css 的 --hat-1..8
const AUTO_TONE_MAX = 6;  // 没存色号时只用前 6 色（最稳的一组，暗色下也都好看）

/** 稳定哈希：同一个 group_id 永远算出同一个数，拖动、重排都不会换色 */
function autoTone(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) % 1009;
  return (hash % AUTO_TONE_MAX) + 1;
}

/**
 * 色号来自数据（group.style.tone），不是显示顺序。
 * 没存色号（null）才退回按 group_id 取色——保证"颜色跟着分组走"。
 */
function toneOf(group) {
  const stored = group.style?.tone;
  if (Number.isInteger(stored) && stored >= 1 && stored <= TONE_COUNT) return String(stored);
  return String(autoTone(group.group_id));
}

// ---------------------------------------------------------------- 卡片

function cardEl(state, group) {
  const tone = toneOf(group);
  const counts = countsOf(state, group.group_id);
  const tasks = tasksOf(state, group.group_id);
  const deleted = deletedTasksOf(state, group.group_id);
  const lastAt = lastActivityOf(tasks);

  const head = el('header', { class: 'card__head' }, [
    el('div', { class: 'card__heading' }, [
      el('h2', { class: 'card__title', text: group.name, title: group.name }),
      el('div', { class: 'card__meta' }, [
        el('span', { class: 'card__stats', text: metaLine(counts) }),
        lastAt
          ? el('span', { class: 'card__date', text: formatDue(lastAt), title: '该分组最近一次有变化的时间' })
          : null,
      ]),
    ]),
    el('div', { class: 'card__tools' }, [
      el('button', {
        type: 'button',
        class: 'btn btn--mini btn--quiet',
        'data-action': 'edit-group',
        'data-id': group.group_id,
        text: '设置',
      }),
      group.group_id === '0'
        ? null
        : el('button', {
            type: 'button',
            class: 'btn btn--mini btn--danger',
            'data-action': 'delete-group',
            'data-id': group.group_id,
            text: '删除',
          }),
    ]),
  ]);

  // 拖拽落点容器覆盖整个列表区（含空态），比只挂在 <ul> 上更好拖
  const list = el('div', {
    class: 'card__list',
    'data-drop-list': 'tasks',
    'data-group-id': group.group_id,
  }, [
    tasks.length === 0
      ? el('div', { class: 'card__empty', text: '暂无任务，可把别的卡片里的任务拖进来' })
      : el('ul', { class: 'task-list' }, tasks.map((task) => taskRow(task))),
  ]);

  // 空备注也渲染一行占位，让所有卡片的"帽子 + 备注"总高度一致
  const note = group.note
    ? el('p', { class: 'card__note', text: group.note, title: group.note })
    : el('p', { class: 'card__note card__note--empty', text: '备注信息' });

  return el(
    'article',
    {
      class: 'card',
      'data-group-id': group.group_id,
      'data-tone': tone,
      draggable: 'true',
      'data-drag-kind': 'group',
      title: '拖动卡片可调整分组顺序',
    },
    [
      head,
      note,
      list,
      deleted.length > 0 ? trashEl(deleted) : null,
      el('footer', { class: 'card__foot' }, [
        el('button', {
          type: 'button',
          class: 'btn btn--mini btn--quiet',
          'data-action': 'new-task',
          'data-group-id': group.group_id,
          text: '+ 新建任务',
        }),
      ]),
    ],
  );
}

/** 分组最近一次变动的日期：取组内任务 created_at / completed_at 的最大值 */
function lastActivityOf(tasks) {
  let best = null;
  for (const task of tasks) {
    for (const stamp of [task.created_at, task.completed_at]) {
      if (typeof stamp === 'string' && (best === null || stamp > best)) best = stamp;
    }
  }
  return best === null ? null : best.slice(0, 10);
}

function metaLine(counts) {
  const parts = [];
  if (counts.open > 0) parts.push(`${counts.open} 待办`);
  if (counts.done > 0) parts.push(`${counts.done} 完成`);
  if (counts.suspended > 0) parts.push(`${counts.suspended} 挂起`);
  return parts.length > 0 ? parts.join(' · ') : '空分组';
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
