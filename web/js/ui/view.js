/**
 * 视图层：state → DOM。纯渲染，不 fetch、不弹窗、不改 state。
 *
 * 布局形态：一个平铺画布，每个分组一张卡片（圆角矩形）。
 * 卡片从上到下：帽子（图标 + 分组名）、备注、未完成任务、已完成折叠区、新建按钮。
 * 换布局（看板、列表、时间轴）只改这个文件，数据层与状态层不参与。
 */

import { el, clear } from './dom.js';
import { activeTasksOf, doneTasksOf, sortedGroups, tasksOf } from '../core/selectors.js';
import { formatDue } from './format.js';

/** 计数与最近日期那一行先不显示（需求：这版不要这行信息）。代码留着，改回 true 即可 */
const SHOW_META = false;

export function render({ state, ui }) {
  const board = document.getElementById('board');
  clear(board);

  const groups = sortedGroups(state);
  if (groups.length === 0) {
    board.append(el('div', { class: 'empty', text: '还没有分组。点右上角「+ 新建分组」。' }));
    return;
  }

  for (const group of groups) board.append(cardEl(state, group, ui));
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

function cardEl(state, group, ui) {
  const tone = toneOf(group);
  const active = activeTasksOf(state, group.group_id);
  const done = doneTasksOf(state, group.group_id);
  const doneOpen = Boolean(ui?.doneOpen?.has(group.group_id));
  const icon = typeof group.style?.icon === 'string' && group.style.icon ? group.style.icon : null;

  const head = el('header', { class: 'card__head' }, [
    el('div', { class: 'card__heading' }, [
      el('div', { class: 'card__titleline' }, [
        el('button', {
          type: 'button',
          class: 'card__icon',
          'data-action': 'pick-icon',
          'data-id': group.group_id,
          'data-empty': icon ? null : '1',
          title: icon ? '点一下换个图标' : '给这个分组挑个图标',
          'aria-label': `给分组「${group.name}」选图标`,
          text: icon ?? '＋',
        }),
        el('h2', { class: 'card__title', text: group.name, title: group.name }),
      ]),
      SHOW_META
        ? el('div', { class: 'card__meta' }, [
            el('span', { class: 'card__stats', text: metaLine(state, group.group_id) }),
            lastActivityOf(tasksOf(state, group.group_id))
              ? el('span', {
                  class: 'card__date',
                  text: formatDue(lastActivityOf(tasksOf(state, group.group_id))),
                  title: '该分组最近一次有变化的时间',
                })
              : null,
          ])
        : null,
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
    active.length === 0
      ? el('div', { class: 'card__empty', text: done.length > 0 ? '没有待办了' : '暂无任务，可把别的卡片里的任务拖进来' })
      : el('ul', { class: 'task-list' }, active.map((task) => taskRow(task))),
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
      doneEl(group, done, doneOpen),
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

function metaLine(state, groupId) {
  const alive = tasksOf(state, groupId);
  const open = alive.filter((task) => task.status === 'normal').length;
  const done = alive.filter((task) => task.status === 'done').length;
  const suspended = alive.filter((task) => task.status === 'suspended').length;
  const parts = [];
  if (open > 0) parts.push(`${open} 待办`);
  if (done > 0) parts.push(`${done} 完成`);
  if (suspended > 0) parts.push(`${suspended} 挂起`);
  return parts.length > 0 ? parts.join(' · ') : '空分组';
}

// ---------------------------------------------------------------- 已完成折叠区

/**
 * 卡片最下方的折叠区：只装已完成的任务。
 * 默认收起，点了才展开；整条按钮的高度是 36px（热区 ≥ 视觉，手指也点得中）。
 */
function doneEl(group, done, open) {
  if (done.length === 0) return null;

  return el('section', { class: 'done', 'data-open': String(open), 'data-group-id': group.group_id }, [
    el('button', {
      type: 'button',
      class: 'done__toggle',
      'data-action': 'toggle-done',
      'data-id': group.group_id,
      'aria-expanded': String(open),
    }, [
      el('span', { class: 'done__chevron', 'aria-hidden': 'true' }),
      el('span', { class: 'done__label', text: `已完成 ${done.length} 项` }),
    ]),
    open ? el('ul', { class: 'done__list' }, done.map((task) => taskRow(task, { inDone: true }))) : null,
  ]);
}

// ---------------------------------------------------------------- 任务行

function taskRow(task, { inDone = false } = {}) {
  const done = task.status === 'done';
  const suspended = task.status === 'suspended';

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
      draggable: inDone ? 'false' : 'true',
      'data-drag-kind': inDone ? null : 'task',
    },
    [
      el('button', {
        type: 'button',
        class: 'check',
        'data-action': 'toggle-task',
        'data-id': task.task_id,
        'aria-label': done ? '标记为未完成' : '标记为完成',
        title: done ? '取消完成' : '标记完成',
      }),
      el('div', { class: 'task__body' }, [
        el('span', { class: 'task__title', text: task.title }),
        meta.length > 0 ? el('div', { class: 'task__meta' }, meta) : null,
      ]),
      el('div', { class: 'task__tools' }, taskButtons(task, suspended, done)),
    ],
  );
}

function taskButtons(task, suspended, done) {
  if (done) {
    return [
      el('button', {
        type: 'button',
        class: 'btn btn--mini btn--quiet',
        'data-action': 'edit-task',
        'data-id': task.task_id,
        text: '编辑',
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
