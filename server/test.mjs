/**
 * 数据层回归测试（node:test，零依赖）
 *   node --test server/test.mjs
 *
 * 覆盖：铁律 1-5、§8 常见操作、持久化、损坏恢复、HTTP 壳。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, StoreError, INBOX_ID, TONE_COUNT, localISO, normalizeDueAt, KEEP_DELETED, KEEP_COMPLETED } from './store.mjs';
import { createArchive } from './archive.mjs';
import { createServer } from './api.mjs';
import { acquireLock, LockError } from './lock.mjs';
import { createSync } from './sync.mjs';
import { createLogger } from './log.mjs';
import { nodeFetch } from './fetch-node.mjs';

// Node 16 没有全局 fetch；测试里用它打本地 API，补上同一个垫片
if (!globalThis.fetch) globalThis.fetch = (url, init) => nodeFetch(url, init, { timeoutMs: 20000 });

/** 造一个临时库：时钟每次调用 +1s，保证时间戳与 ID 可预测地递增 */
function workspace(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklist-'));
  const file = path.join(dir, 'tasks.json');
  let cursor = new Date(2026, 11, 4, 9, 0, 0).getTime();
  const clock = () => { cursor += 1000; return new Date(cursor); };
  const archiveFile = path.join(dir, 'archive.json');
  const archive = createArchive({ file: archiveFile, clock });
  const store = createStore({ file, clock, autosaveMs: 0, archive, ...options });
  return {
    store,
    archive,
    archiveFile,
    file,
    dir,
    dispose() {
      try { store.close(); } catch { /* 已关闭 */ }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function assertSortedIndexes(store, groupId) {
  const live = store.listTasks({ group_id: groupId });
  live.forEach((task, index) => {
    assert.equal(task.sort_index, index + 1, `${task.title} 的 sort_index 应为 ${index + 1}，实际 ${task.sort_index}`);
  });
  return live;
}

// ---------------------------------------------------------------- 初始化

test('首次启动：自动建收集箱并落盘', () => {
  const ws = workspace();
  try {
    assert.equal(ws.store.snapshot().schema_version, 2);
    const groups = ws.store.listGroups();
    assert.equal(groups.length, 1);
    assert.equal(groups[0].group_id, INBOX_ID);
    assert.equal(groups[0].name, '收集箱');
    assert.equal(groups[0].sort_index, 1);
    assert.equal(groups[0].note, null);
    assert.ok(fs.existsSync(ws.file), '首次启动应写出数据文件');
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

test('中文与空值：note 空串归一为 null，schema 落盘可读', () => {
  const ws = workspace();
  try {
    const task = ws.store.createTask({ title: '  写日记  ', note: '   ' });
    assert.equal(task.title, '写日记');
    assert.equal(task.note, null);
    const raw = fs.readFileSync(ws.file, 'utf8');
    assert.ok(raw.includes('"schema_version": 2'));
    assert.ok(raw.includes('写日记'));
  } finally { ws.dispose(); }
});

// ---------------------------------------------------------------- 新建与状态

test('新建任务：默认 normal、序号在组末尾、created_at 为本地 ISO', () => {
  const ws = workspace();
  try {
    const a = ws.store.createTask({ title: 'A' });
    const b = ws.store.createTask({ title: 'B' });
    assert.equal(a.group_id, INBOX_ID);
    assert.equal(a.status, 'normal');
    assert.equal(a.suspend_reason, null);
    assert.equal(a.completed_at, null);
    assert.equal(a.deleted_at, null);
    assert.equal(a.due_at, null);
    assert.match(a.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    assert.equal(a.sort_index, 1);
    assert.equal(b.sort_index, 2);
    assert.match(a.task_id, /^\d{13}-[a-z0-9]{3,5}$/, 'ID 应为 毫秒时间戳-随机后缀');
    assert.equal(ws.store.listTasks().length, 2);
  } finally { ws.dispose(); }
});

test('完成任务 / 取消完成：completed_at 同步，重复完成幂等', () => {
  const ws = workspace();
  try {
    const task = ws.store.createTask({ title: '写日记' });
    const done = ws.store.setStatus(task.task_id, 'done');
    assert.equal(done.status, 'done');
    assert.match(done.completed_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    assert.equal(done.suspend_reason, null);

    const again = ws.store.setStatus(task.task_id, 'done');
    assert.equal(again.completed_at, done.completed_at, '重复完成不应刷新完成时间');

    const undone = ws.store.setStatus(task.task_id, 'normal');
    assert.equal(undone.status, 'normal');
    assert.equal(undone.completed_at, null);
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

test('挂起必须带原因；恢复清空原因；完成态转挂起要清 completed_at', () => {
  const ws = workspace();
  try {
    const task = ws.store.createTask({ title: '文件盖章' });

    assert.throws(() => ws.store.suspendTask(task.task_id, ''), (error) => error.code === 'MISSING_REASON');
    const suspended = ws.store.suspendTask(task.task_id, ' 等待盖章流程 ');
    assert.equal(suspended.status, 'suspended');
    assert.equal(suspended.suspend_reason, '等待盖章流程');
    assert.equal(suspended.completed_at, null);

    const resumed = ws.store.resumeTask(task.task_id);
    assert.equal(resumed.status, 'normal');
    assert.equal(resumed.suspend_reason, null);

    ws.store.setStatus(task.task_id, 'done');
    const back = ws.store.setStatus(task.task_id, 'suspended', '等对方回话');
    assert.equal(back.completed_at, null, '转挂起必须清空 completed_at');
    assert.equal(back.suspend_reason, '等对方回话');
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

test('非法状态值被拒绝', () => {
  const ws = workspace();
  try {
    const task = ws.store.createTask({ title: 'X' });
    assert.throws(() => ws.store.setStatus(task.task_id, 'doing'), (error) => error.code === 'BAD_STATUS');
  } finally { ws.dispose(); }
});

// ---------------------------------------------------------------- 删除与撤销

test('软删除不删除对象，撤销后位置不变', () => {
  const ws = workspace();
  try {
    const a = ws.store.createTask({ title: 'A' });
    const b = ws.store.createTask({ title: 'B' });
    const c = ws.store.createTask({ title: 'C' });

    const deleted = ws.store.deleteTask(b.task_id);
    assert.ok(deleted.deleted_at);
    assert.equal(ws.store.listTasks().length, 2, '默认列表应过滤软删除');
    assert.equal(ws.store.listTasks({ include_deleted: true }).length, 3);

    const d = ws.store.createTask({ title: 'D' });
    assert.equal(d.sort_index, 4, '软删除项保留占位，新任务接在末尾');

    ws.store.restoreTask(b.task_id);
    const order = ws.store.listTasks().map((t) => t.title);
    assert.deepEqual(order, ['A', 'B', 'C', 'D']);
    assertSortedIndexes(ws.store, INBOX_ID);
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

// ---------------------------------------------------------------- 排序

test('组内拖拽：整组重写 1..n，已软删的顺延到末尾', () => {
  const ws = workspace();
  try {
    const a = ws.store.createTask({ title: 'A' });
    const b = ws.store.createTask({ title: 'B' });
    const c = ws.store.createTask({ title: 'C' });
    ws.store.deleteTask(b.task_id);

    const live = ws.store.reorderTasks(INBOX_ID, [c.task_id, a.task_id]);
    assert.deepEqual(live.map((t) => t.title), ['C', 'A']);
    assert.deepEqual(live.map((t) => t.sort_index), [1, 2]);
    const all = ws.store.listTasks({ include_deleted: true });
    assert.equal(all.find((t) => t.task_id === b.task_id).sort_index, 3);
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

test('组内拖拽：顺序列表必须覆盖全部活任务', () => {
  const ws = workspace();
  try {
    const a = ws.store.createTask({ title: 'A' });
    ws.store.createTask({ title: 'B' });
    assert.throws(() => ws.store.reorderTasks(INBOX_ID, [a.task_id]), (error) => error.code === 'BAD_ORDER');
    assert.throws(() => ws.store.reorderTasks(INBOX_ID, ['nope', a.task_id]), (error) => error.code === 'BAD_ORDER');
  } finally { ws.dispose(); }
});

test('分组拖拽：收集箱可移动位置，序号仍连续', () => {
  const ws = workspace();
  try {
    const g1 = ws.store.createGroup({ name: '健身' });
    const g2 = ws.store.createGroup({ name: 'XX项目' });
    const ordered = ws.store.reorderGroups([g1.group_id, INBOX_ID, g2.group_id]);
    assert.deepEqual(ordered.map((g) => g.name), ['健身', '收集箱', 'XX项目']);
    assert.deepEqual(ordered.map((g) => g.sort_index), [1, 2, 3]);
    assert.throws(() => ws.store.reorderGroups(['only-one']), (error) => error.code === 'BAD_ORDER');
  } finally { ws.dispose(); }
});

// ---------------------------------------------------------------- 跨组

test('跨组移动：只改 group_id，两组序号各自连续', () => {
  const ws = workspace();
  try {
    const group = ws.store.createGroup({ name: '项目' });
    const a = ws.store.createTask({ title: 'A' });
    const b = ws.store.createTask({ title: 'B' });
    const c = ws.store.createTask({ title: 'C' });

    const moved = ws.store.moveTask(b.task_id, group.group_id);
    assert.equal(moved.group_id, group.group_id);
    assert.equal(moved.task_id, b.task_id, '移动不改 ID');
    assertSortedIndexes(ws.store, INBOX_ID);
    assertSortedIndexes(ws.store, group.group_id);

    const ordered = ws.store.moveTask(b.task_id, group.group_id, 0);
    assert.equal(ordered.sort_index, 1);

    const movedBack = ws.store.moveTask(b.task_id, INBOX_ID, 1);
    assert.equal(movedBack.group_id, INBOX_ID);
    assert.equal(movedBack.sort_index, 2);
    assertSortedIndexes(ws.store, INBOX_ID);
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

test('已软删除的任务不可移动', () => {
  const ws = workspace();
  try {
    const group = ws.store.createGroup({ name: '项目' });
    const task = ws.store.createTask({ title: 'A' });
    ws.store.deleteTask(task.task_id);
    assert.throws(() => ws.store.moveTask(task.task_id, group.group_id), (error) => error.code === 'TASK_DELETED');
  } finally { ws.dispose(); }
});

// ---------------------------------------------------------------- 分组保护

test('删除分组：非空也允许，组内条目全部软删除并搬进收集箱，撤销可整体回到收集箱', () => {
  const ws = workspace();
  try {
    const group = ws.store.createGroup({ name: '临时组' });
    const open = ws.store.createTask({ title: '待办', group_id: group.group_id });
    const done = ws.store.createTask({ title: '做完的', group_id: group.group_id });
    ws.store.setStatus(done.task_id, 'done');
    const gone = ws.store.createTask({ title: '先前删掉的', group_id: group.group_id });
    ws.store.deleteTask(gone.task_id);

    const result = ws.store.deleteGroup(group.group_id);
    assert.equal(result.moved, 3, '三个条目（含已删除的）都要跟着搬');

    // 分组消失，但数据行一条不少，全部落在收集箱且处于软删除
    assert.equal(ws.store.listGroups().some((item) => item.group_id === group.group_id), false);
    const all = ws.store.listTasks({ include_deleted: true });
    assert.equal(all.length, 3);
    for (const task of all) {
      assert.equal(task.group_id, INBOX_ID);
      assert.ok(task.deleted_at, `${task.title} 应当被标记为软删除`);
    }
    assert.equal(ws.store.getTask(done.task_id).status, 'done', '标记删除不改写原状态');

    assert.deepEqual(ws.store.validate(), []);

    // 整组撤销：全部撤回，位置都在收集箱（原来的分组已经不存在）
    for (const item of result.tasks) ws.store.restoreTask(item.task_id);
    const alive = ws.store.listTasks();
    assert.equal(alive.length, 3);
    assert.ok(alive.every((task) => task.group_id === INBOX_ID), '撤回到收集箱');
    assert.equal(ws.store.getTask(done.task_id).status, 'done');

    assert.throws(() => ws.store.deleteGroup(INBOX_ID), (error) => error.code === 'INBOX_PROTECTED');
    assert.throws(() => ws.store.updateGroup(INBOX_ID, { name: '改个名' }), (error) => error.code === 'INBOX_PROTECTED');
    const renamed = ws.store.updateGroup(INBOX_ID, { note: '备注可以改' });
    assert.equal(renamed.note, '备注可以改');
  } finally { ws.dispose(); }
});

// ---------------------------------------------------------------- 输入校验

test('输入校验：空标题、未知字段、空串、ID 不存在', () => {
  const ws = workspace();
  try {
    assert.throws(() => ws.store.createTask({ title: '   ' }), (error) => error.code === 'BAD_TITLE');
    assert.throws(() => ws.store.createTask({ title: 'X', garbage: 1 }), (error) => error.code === 'UNKNOWN_FIELD');
    const task = ws.store.createTask({ title: 'X' });
    assert.throws(() => ws.store.updateTask(task.task_id, { color: 'red' }), (error) => error.code === 'UNKNOWN_FIELD');
    assert.equal(ws.store.getTask('missing-id'), null);
    assert.throws(() => ws.store.deleteTask('missing-id'), (error) => error.code === 'TASK_NOT_FOUND');
    assert.throws(() => ws.store.createTask({ title: 'X', group_id: 'ghost' }), (error) => error.code === 'GROUP_NOT_FOUND');
    const cleared = ws.store.updateTask(task.task_id, { note: '', due_at: null });
    assert.equal(cleared.note, null);
    assert.equal(cleared.due_at, null);
  } finally { ws.dispose(); }
});

test('due_at 格式：只接受日期或日期+HH:mm，且日期必须真实存在', () => {
  assert.equal(normalizeDueAt(null), null);
  assert.equal(normalizeDueAt('2026-12-07'), '2026-12-07');
  assert.equal(normalizeDueAt('2026-12-07T18:00'), '2026-12-07T18:00');
  assert.throws(() => normalizeDueAt('2026-02-30'), (error) => error.code === 'BAD_DATE');
  assert.throws(() => normalizeDueAt('2026-12-07T24:00'), (error) => error.code === 'BAD_DATE');
  assert.throws(() => normalizeDueAt('2026-12-07T18:00:00'), (error) => error.code === 'BAD_DATE');
  assert.throws(() => normalizeDueAt('2026/12/07'), (error) => error.code === 'BAD_DATE');
  assert.throws(() => normalizeDueAt(''), (error) => error.code === 'BAD_DATE');
});

// ---------------------------------------------------------------- 持久化

test('落盘与重载：数据一致，ID 与排序不变', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklist-persist-'));
  const file = path.join(dir, 'tasks.json');
  let cursor = new Date(2026, 11, 4, 10, 0, 0).getTime();
  const clock = () => { cursor += 1000; return new Date(cursor); };

  const first = createStore({ file, clock, autosaveMs: 0 });
  const group = first.createGroup({ name: '健身', note: '半年计划' });
  const t1 = first.createTask({ title: '课1', group_id: group.group_id, due_at: '2026-12-07' });
  first.createTask({ title: '课2', group_id: group.group_id });
  first.setStatus(t1.task_id, 'done');
  first.flush();
  const before = first.snapshot();
  first.close();

  const second = createStore({ file, clock, autosaveMs: 0 });
  try {
    assert.deepEqual(second.snapshot(), before);
    assert.deepEqual(second.validate(), []);
    assert.deepEqual(second.warnings(), []);
  } finally { second.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 个性化展示（style）

test('分组 style：默认占位完整，tone 落盘，未被传的字段保持不变', () => {
  const ws = workspace();
  try {
    const group = ws.store.createGroup({ name: '健身' });
    assert.deepEqual(group.style, { tone: null, accent: null, font_family: null, font_scale: 1, icon: null, collapsed: false });

    ws.store.updateGroup(group.group_id, { style: { tone: 3 } });
    assert.equal(ws.store.getGroup(group.group_id).style.tone, 3);

    const saved = JSON.parse(fs.readFileSync(ws.file, 'utf8'));
    assert.equal(saved.schema_version, 2);
    assert.equal(saved.groups.find((g) => g.group_id === group.group_id).style.tone, 3, 'tone 必须落到磁盘');

    ws.store.updateGroup(group.group_id, { style: { accent: '#2F6FB3' } });
    const after = ws.store.getGroup(group.group_id).style;
    assert.equal(after.accent, '#2f6fb3', '色值统一小写');
    assert.equal(after.tone, 3, 'style 是部分合并，没传的 tone 不应被清掉');
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

test('分组 style 写入校验：坏值被拒绝且不改动数据', () => {
  const ws = workspace();
  try {
    const group = ws.store.createGroup({ name: 'G' });
    const original = ws.store.getGroup(group.group_id).style;
    assert.throws(() => ws.store.updateGroup(group.group_id, { style: { tone: TONE_COUNT + 1 } }), (e) => e.code === 'BAD_STYLE');
    assert.throws(() => ws.store.updateGroup(group.group_id, { style: { tone: 0 } }), (e) => e.code === 'BAD_STYLE');
    assert.throws(() => ws.store.updateGroup(group.group_id, { style: { accent: 'red' } }), (e) => e.code === 'BAD_STYLE');
    assert.throws(() => ws.store.updateGroup(group.group_id, { style: { font_scale: 2 } }), (e) => e.code === 'BAD_STYLE');
    assert.throws(() => ws.store.updateGroup(group.group_id, { style: { glow: true } }), (e) => e.code === 'UNKNOWN_FIELD');
    assert.throws(() => ws.store.updateGroup(group.group_id, { style: 'blue' }), (e) => e.code === 'BAD_STYLE');
    assert.deepEqual(ws.store.getGroup(group.group_id).style, original);
  } finally { ws.dispose(); }
});

test('旧数据缺 style：加载补默认；坏 style 字段降级并记 warning', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklist-style-'));
  const file = path.join(dir, 'tasks.json');
  fs.writeFileSync(file, JSON.stringify({
    schema_version: 1,
    groups: [
      { group_id: '0', name: '收集箱', sort_index: 1, note: null },
      { group_id: '1764813000000-aaa', name: '带坏样式', sort_index: 2, note: null, style: { tone: 99, accent: 'blue', font_scale: 3, glow: true } },
    ],
    tasks: [
      { task_id: '1764813000001-bbb', title: 'T', group_id: '0', sort_index: 1, status: 'normal', suspend_reason: null, due_at: null, note: null, created_at: '2026-12-01T09:00:00', completed_at: null, deleted_at: null },
    ],
  }), 'utf8');

  const store = createStore({ file, autosaveMs: 0 });
  try {
    const codes = store.warnings().map((w) => w.code);
    assert.ok(codes.includes('SCHEMA_OLD'), `应有 SCHEMA_OLD，实际 ${codes.join(',')}`);
    assert.ok(codes.includes('BAD_STYLE'), '坏 tone / 坏 accent / 坏 font_scale 应记 BAD_STYLE');
    assert.ok(codes.includes('BAD_STYLE_FIELD'), '未知 style 键应记 BAD_STYLE_FIELD');

    const group = store.getGroup('1764813000000-aaa');
    assert.equal(group.style.tone, null);
    assert.equal(group.style.accent, null);
    assert.equal(group.style.font_scale, 1);
    assert.equal(store.getGroup(INBOX_ID).style.tone, null, '老数据的分组自动补齐默认 style');

    assert.deepEqual(store.getTask('1764813000001-bbb').style, { tone: null, font_scale: 1, pin: false });
    assert.deepEqual(store.validate().filter((issue) => issue.level === 'error'), []);
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('任务 style：默认占位，支持部分更新', () => {
  const ws = workspace();
  try {
    const task = ws.store.createTask({ title: 'T' });
    assert.deepEqual(task.style, { tone: null, font_scale: 1, pin: false });
    ws.store.updateTask(task.task_id, { style: { pin: true } });
    const after = ws.store.getTask(task.task_id);
    assert.equal(after.style.pin, true);
    assert.equal(after.style.font_scale, 1);
    assert.equal(after.status, 'normal', '改 style 不应影响状态');
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

test('损坏的 JSON：备份原文件、按空库启动并给出警告', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklist-corrupt-'));
  const file = path.join(dir, 'tasks.json');
  fs.writeFileSync(file, '{"schema_version": 1, "groups": [', 'utf8');

  const store = createStore({ file, autosaveMs: 0 });
  try {
    const warnings = store.warnings();
    assert.equal(warnings[0].code, 'CORRUPT_FILE');
    assert.equal(store.listGroups().length, 1);
    assert.equal(store.listGroups()[0].group_id, INBOX_ID);
    const backups = fs.readdirSync(dir).filter((name) => name.includes('.corrupt-'));
    assert.equal(backups.length, 1, '损坏文件应被备份');
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('手工污染的 JSON：加载时自动修复并留下警告，任务不丢', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklist-pollute-'));
  const file = path.join(dir, 'tasks.json');
  fs.writeFileSync(file, JSON.stringify({
    schema_version: 1,
    groups: [
      { group_id: '0', name: '收集箱', sort_index: 1, note: null },
      { group_id: 'g-x', name: '  ', sort_index: 5, note: '' },
    ],
    tasks: [
      { task_id: '1764813000000-aaa', title: '正常', group_id: '0', sort_index: 1, status: 'normal', suspend_reason: null, due_at: null, note: '', created_at: '2026-12-01T09:00:00', completed_at: null, deleted_at: null },
      { task_id: '1764813000001-bbb', title: '', group_id: 'ghost', sort_index: 2, status: 'done', suspend_reason: null, due_at: '2026-13-01', note: null, created_at: '2026-12-01T09:01:00', completed_at: null, deleted_at: null },
      { task_id: '1764813000002-ccc', title: '挂起无因', group_id: '0', sort_index: 2, status: 'suspended', suspend_reason: '  ', due_at: null, note: null, created_at: '2026-12-01T09:02:00', completed_at: null, deleted_at: null },
    ],
  }), 'utf8');

  const store = createStore({ file, autosaveMs: 0 });
  try {
    const warnings = store.warnings();
    assert.ok(warnings.length >= 4, `应给出多条修复警告，实际 ${warnings.map((w) => w.code).join(',')}`);
    assert.equal(store.listTasks().length, 3, '任务不允许静默丢失');

    const ghost = store.listTasks().find((t) => t.task_id === '1764813000001-bbb');
    assert.equal(ghost.group_id, INBOX_ID, '悬浮任务归入收集箱');
    assert.equal(ghost.title, '未命名任务');
    assert.equal(ghost.due_at, null, '非法日期被清空');

    const suspended = store.listTasks().find((t) => t.task_id === '1764813000002-ccc');
    assert.equal(suspended.status, 'normal', '挂起无原因降级为 normal');

    assert.deepEqual(store.validate().filter((issue) => issue.level === 'error'), [], '修复后的数据不应有 error 级问题');
    store.listTasks({ group_id: INBOX_ID }).forEach((task, index) => {
      assert.equal(task.sort_index, index + 1, '收集箱任务序号应为连续 1..n');
    });
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('数据文件版本高于程序：拒绝读取，不覆盖文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklist-version-'));
  const file = path.join(dir, 'tasks.json');
  const content = JSON.stringify({ schema_version: 99, groups: [], tasks: [] });
  fs.writeFileSync(file, content, 'utf8');
  assert.throws(() => createStore({ file }), (error) => error.code === 'SCHEMA_TOO_NEW');
  assert.equal(fs.readFileSync(file, 'utf8'), content, '拒绝读取时不得改写原文件');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- HTTP 壳

test('HTTP 接口：健康检查、创建、软删、409 保护', async () => {
  const ws = workspace();
  const server = createServer(ws.store);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;

  try {
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.data.status, 'ok');

    const created = await (await fetch(`${base}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '接口任务', due_at: '2026-12-07T18:00' }),
    })).json();
    assert.equal(created.ok, true);
    assert.equal(created.data.title, '接口任务');

    const state = await (await fetch(`${base}/state`)).json();
    assert.equal(state.data.tasks.length, 1);

    const deleted = await (await fetch(`${base}/tasks/${created.data.task_id}`, { method: 'DELETE' })).json();
    assert.equal(deleted.ok, true);
    assert.ok(deleted.data.deleted_at);

    const group = await (await fetch(`${base}/groups`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '临时' }),
    })).json();
    const placeholder = await (await fetch(`${base}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '占位', group_id: group.data.group_id }),
    })).json();
    // 非空分组也允许删除：接口返回被搬走的条目，全部落进收集箱且软删除
    const removed = await fetch(`${base}/groups/${group.data.group_id}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const removedBody = await removed.json();
    assert.equal(removedBody.data.moved, 1);
    assert.equal(removedBody.data.tasks[0].task_id, placeholder.data.task_id);
    const afterDelete = await (await fetch(`${base}/state`)).json();
    const movedTask = afterDelete.data.tasks.find((item) => item.task_id === placeholder.data.task_id);
    assert.equal(movedTask.group_id, INBOX_ID);
    assert.ok(movedTask.deleted_at);

    const inboxRename = await fetch(`${base}/groups/0`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '改名' }),
    });
    assert.equal(inboxRename.status, 409);

    const bad = await fetch(`${base}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{oops',
    });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, 'BAD_JSON');
  } finally {
    server.close();
    ws.dispose();
  }
});

// ---------------------------------------------------------------- 实例锁

test('实例锁：占用时拒绝启动、死进程锁可回收、释放后消失', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklock-'));
  const lockPath = path.join(dir, 'server.lock');
  try {
    const first = acquireLock({ lockPath, pid: 1111, heartbeatMs: 60_000, isAlive: () => true });
    assert.equal(fs.existsSync(lockPath), true);

    assert.throws(
      () => acquireLock({ lockPath, pid: 2222, heartbeatMs: 60_000, isAlive: () => true }),
      (error) => error instanceof LockError && error.code === 'LOCK_HELD',
    );

    first.release();
    assert.equal(fs.existsSync(lockPath), false, 'release 后锁文件应消失');

    // 伪造一个"进程已死 + 心跳过期"的残留锁
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: 999_999, host: os.hostname(), started_at: '2026-12-01T00:00:00.000Z', heartbeat_at: '2026-12-01T00:00:00.000Z',
    }), 'utf8');
    const second = acquireLock({ lockPath, pid: 3333, staleMs: 30_000, heartbeatMs: 60_000, isAlive: () => false });
    assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, 3333, '应回收陈旧锁并写入自己的 pid');
    second.release();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- 整体替换（灾难恢复）

test('replaceAll：替换前留备份、schema 过新时原文件不动', () => {
  const ws = workspace();
  try {
    ws.store.createTask({ title: '本地任务' });
    const before = ws.store.listTasks().length;

    const result = ws.store.replaceAll({
      schema_version: 1,
      groups: [],
      tasks: [],
    });
    assert.equal(result.stats.tasks, 0);
    assert.equal(ws.store.listTasks().length, 0);
    assert.equal(fs.existsSync(path.join(ws.dir, result.backup)), true, '应留下恢复前备份');
    assert.equal(JSON.parse(fs.readFileSync(path.join(ws.dir, result.backup), 'utf8')).tasks.length, before);

    const fileText = fs.readFileSync(ws.file, 'utf8');
    assert.throws(
      () => ws.store.replaceAll({ schema_version: 99, groups: [], tasks: [] }),
      (error) => error.code === 'SCHEMA_TOO_NEW',
    );
    assert.equal(fs.readFileSync(ws.file, 'utf8'), fileText, '校验失败不得改写数据文件');
  } finally {
    ws.dispose();
  }
});

// ---------------------------------------------------------------- 长尾归档

test(`归档：回收站超过 ${KEEP_DELETED} 条，最旧的移进 archive.json，主文件只留最近 30 条`, () => {
  const ws = workspace();
  try {
    const titles = [];
    for (let i = 1; i <= KEEP_DELETED + 5; i += 1) {
      const task = ws.store.createTask({ title: `T${i}` });
      titles.push(task.task_id);
      ws.store.deleteTask(task.task_id);
    }

    const snap = ws.store.snapshot();
    const dead = snap.tasks.filter((task) => task.deleted_at);
    assert.equal(dead.length, KEEP_DELETED, '主文件里只保留最近 30 条软删除');
    assert.deepEqual(dead.map((task) => task.title), Array.from({ length: KEEP_DELETED }, (_, index) => `T${index + 6}`),
      '保留的应是最新的 30 条（T6..T35）');

    const stats = ws.archive.stats();
    assert.equal(stats.records, 5, '溢出的 5 条应进归档');
    const records = ws.archive.records(10, 'deleted');
    assert.deepEqual(records.map((item) => item.task.title), ['T5', 'T4', 'T3', 'T2', 'T1'].slice(0, 5));
    assert.equal(records[0].reason, 'deleted');
    assert.equal(records[0].group_name, '收集箱');
    assert.ok(records[0].source_at, '归档记录要带上删除时刻');
    assert.ok(fs.existsSync(ws.archiveFile), '归档要真的落盘');
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

test(`归档：已完成超过 ${KEEP_COMPLETED} 条，最旧的移进 archive.json`, () => {
  const ws = workspace();
  try {
    const ids = [];
    for (let i = 1; i <= KEEP_COMPLETED + 3; i += 1) {
      const task = ws.store.createTask({ title: `D${i}` });
      ids.push(task.task_id);
      ws.store.setStatus(task.task_id, 'done');
    }

    const snap = ws.store.snapshot();
    const done = snap.tasks.filter((task) => !task.deleted_at && task.status === 'done');
    assert.equal(done.length, KEEP_COMPLETED, '主文件里只保留最近 30 条已完成');
    assert.equal(ws.archive.stats().records, 3);
    const records = ws.archive.records(10, 'completed');
    assert.deepEqual(records.map((item) => item.task.title), ['D3', 'D2', 'D1']);
    assert.equal(records[0].reason, 'completed');
    assert.ok(records[0].source_at, '归档记录要带上完成时刻');
    assert.deepEqual(ws.store.validate(), []);
  } finally { ws.dispose(); }
});

test('已完成排在未完成任务之后：拖拽 index 只数未完成的行', () => {
  const ws = workspace();
  try {
    const a = ws.store.createTask({ title: 'A' });
    const b = ws.store.createTask({ title: 'B' });
    const c = ws.store.createTask({ title: 'C' });
    ws.store.setStatus(c.task_id, 'done');

    const d = ws.store.createTask({ title: 'D' });
    // 前端看到的“第 1 个位置”= A 和 B 之间；后端必须按同一套语义落位
    ws.store.moveTask(d.task_id, INBOX_ID, 1);

    const order = ws.store.listTasks({ group_id: INBOX_ID }).map((task) => task.title);
    assert.deepEqual(order, ['A', 'D', 'B', 'C'], 'D 应落在 A 与 B 之间，C（已完成）仍在末尾');
    assertSortedIndexes(ws.store, INBOX_ID);
    assert.deepEqual(ws.store.validate(), []);
    assert.equal(ws.store.getTask(a.task_id).sort_index, 1);
    assert.equal(ws.store.getTask(b.task_id).sort_index, 3);
  } finally { ws.dispose(); }
});

test('归档：删除分组不写归档、不物理删除，条目全部搬进收集箱', () => {
  const ws = workspace();
  try {
    const group = ws.store.createGroup({ name: '临时' });
    const one = ws.store.createTask({ title: '废物一', group_id: group.group_id });
    const two = ws.store.createTask({ title: '废物二', group_id: group.group_id });
    ws.store.deleteTask(one.task_id);
    ws.store.deleteTask(two.task_id);

    const result = ws.store.deleteGroup(group.group_id);
    assert.equal(result.moved, 2);
    assert.equal(ws.store.listGroups().some((item) => item.group_id === group.group_id), false);

    // v0.9：不再“抄进归档再清除”，两条都还在收集箱里，没被物理删除
    assert.equal(ws.archive.records(10, 'deleted').length, 0, '不该产生归档记录');
    const kept = ws.store.listTasks({ include_deleted: true });
    assert.equal(kept.length, 2);
    assert.ok(kept.every((task) => task.group_id === INBOX_ID));
  } finally { ws.dispose(); }
});

// ---------------------------------------------------------------- 归档上传

test('sync：归档每天最多上传一次，上传后校验，云端只留一份', async () => {
  const ws = workspace();
  const client = memoryClient();
  const stateFile = path.join(ws.dir, 'sync-state.json');
  const sync = createSync({
    store: ws.store,
    config: SYNC_COPY,
    client,
    stateFile,
    now: () => new Date(2026, 11, 10, 9, 0, 0),
    archive: ws.archive,
  });
  try {
    for (let i = 1; i <= KEEP_DELETED + 2; i += 1) {
      const task = ws.store.createTask({ title: `T${i}` });
      ws.store.deleteTask(task.task_id);
    }
    assert.equal(ws.archive.stats().records, 2);

    // 云端先放一份昨天的旧归档，用来验证“只留一份”
    client.files.set('task-backup/archive/2026_12_09.json', '{"records":[]}');

    const first = await sync.pushArchive();
    assert.equal(first.ok, true);
    assert.equal(first.name, '2026_12_10.json');
    assert.equal(first.verified, true, '上传后要读回来比对 sha256');
    assert.equal(client.files.has('task-backup/archive/2026_12_10.json'), true);
    assert.equal(client.files.has('task-backup/archive/2026_12_09.json'), false, '旧版本要删掉');

    const again = await sync.pushArchive();
    assert.equal(again.skipped, 'already-today', '今天已经传过就不再传');
    assert.equal(sync.status().archive.last.verified, true);

    const forced = await sync.pushArchive({ force: true });
    assert.equal(forced.ok, true, '手动催传要能覆盖');
  } finally {
    await sync.stop({ finalPush: false });
    ws.dispose();
  }
});


const SYNC_COPY = {
  remoteRoot: 'task-backup',
  hourlyFrom: 6,
  hourlyTo: 23,
  keepDays: 7,
  modKeep: 3,
  debounceMs: 100,
  timeoutMs: 5000,
  pushOnExit: false,
};

function memoryClient() {
  const files = new Map();
  return {
    files,
    async ensureDir() { return true; },
    async put(key, text) { files.set(key, text); return 201; },
    async move(from, key) { files.set(key, files.get(from)); files.delete(from); return 201; },
    async putAtomic(key, text) { files.set(key, text); return 'put'; },
    async get(key) { return files.has(key) ? files.get(key) : null; },
    async head(key) { return files.has(key) ? { contentLength: files.get(key).length } : null; },
    async del(key) {
      files.delete(key);
      for (const item of [...files.keys()]) if (item.startsWith(`${key}/`)) files.delete(item);
      return true;
    },
    async propfind(dir) {
      const prefix = `${dir}/`;
      const out = new Set();
      for (const key of files.keys()) {
        if (key.startsWith(prefix)) out.add(`${dir}/${key.slice(prefix.length).split('/')[0]}`);
      }
      return [...out];
    },
  };
}

/** 云端文件名里的日期段：2026_12_09 */
const fileStamp = (date) => `${date.getFullYear()}_${String(date.getMonth() + 1).padStart(2, '0')}_${String(date.getDate()).padStart(2, '0')}`;

test('sync：latest 与 meta、小时快照扁平命名、修改快照时间戳命名', async () => {
  const ws = workspace();
  const client = memoryClient();
  const stateFile = path.join(ws.dir, 'sync-state.json');
  let clock = new Date(2026, 11, 9, 10, 30, 0);
  const sync = createSync({
    store: ws.store, config: SYNC_COPY, client, stateFile,
    now: () => clock,
  });
  try {
    const hour = await sync.push('hour');
    assert.equal(hour.ok, true);
    assert.equal(client.files.has('task-backup/latest.json'), true);
    assert.equal(client.files.has('task-backup/latest.meta.json'), true);
    // 扁平：hourly 下直接是文件，日期段用下划线，日期与小时之间 4 个下划线
    assert.equal(client.files.has('task-backup/hourly/2026_12_09____10.json'), true);

    const meta = JSON.parse(client.files.get('task-backup/latest.meta.json'));
    assert.equal(meta.reason, 'hour');
    assert.equal(typeof meta.sha256, 'string');
    assert.match(meta.exported_at, /\+08:00$|\+00:00$/);

    // 修改快照：文件名精确到秒
    clock = new Date(2026, 11, 9, 10, 30, 5);
    assert.equal((await sync.push('modify')).ok, true);
    assert.equal(client.files.has('task-backup/mod/2026_12_09____10_30_05.json'), true);

    clock = new Date(2026, 11, 9, 10, 30, 6);
    assert.equal((await sync.push('modify')).ok, true);
    assert.equal(client.files.has('task-backup/mod/2026_12_09____10_30_06.json'), true);

    // 同一秒再推一次：覆盖同名文件，不新增
    assert.equal((await sync.push('modify')).ok, true);
    const modFiles = [...client.files.keys()].filter((key) => key.startsWith('task-backup/mod/'));
    assert.equal(modFiles.length, 2);
  } finally {
    await sync.stop({ finalPush: false });
    ws.dispose();
  }
});

test('sync：小时快照按 keepDays 滚动清理（扁平文件名）', async () => {
  const ws = workspace();
  const client = memoryClient();
  const sync = createSync({
    store: ws.store, config: SYNC_COPY, client, stateFile: path.join(ws.dir, 'sync-state.json'),
    now: () => new Date(2026, 11, 9, 9, 0, 0),
  });
  try {
    for (let i = 1; i <= 12; i += 1) {
      const day = new Date(2026, 11, i);
      client.files.set(`task-backup/hourly/${fileStamp(day)}____08.json`, '{}');
    }
    await sync.pruneHourly();

    // 今天 12-09，keepDays=7 → 保留 12-03 ~ 12-09，删 12-01、12-02
    assert.equal(client.files.has('task-backup/hourly/2026_12_01____08.json'), false);
    assert.equal(client.files.has('task-backup/hourly/2026_12_02____08.json'), false);
    assert.equal(client.files.has('task-backup/hourly/2026_12_03____08.json'), true);
    assert.equal(client.files.has('task-backup/hourly/2026_12_09____08.json'), true);
  } finally {
    await sync.stop({ finalPush: false });
    ws.dispose();
  }
});

test('sync：修改快照按数量滚动，只保留最新 modKeep 份', async () => {
  const ws = workspace();
  const client = memoryClient();
  const sync = createSync({
    store: ws.store, config: SYNC_COPY, client, stateFile: path.join(ws.dir, 'sync-state.json'),
    now: () => new Date(2026, 11, 9, 12, 0, 0),
  });
  try {
    for (let i = 1; i <= 6; i += 1) {
      client.files.set(`task-backup/mod/2026_12_09____10_00_0${i}.json`, '{}');
    }
    const result = await sync.pruneMod();
    assert.equal(result.removed, 3, 'modKeep=3，6 份里应删掉最旧的 3 份');
    assert.equal(client.files.has('task-backup/mod/2026_12_09____10_00_01.json'), false);
    assert.equal(client.files.has('task-backup/mod/2026_12_09____10_00_03.json'), false);
    assert.equal(client.files.has('task-backup/mod/2026_12_09____10_00_04.json'), true);
    assert.equal(client.files.has('task-backup/mod/2026_12_09____10_00_06.json'), true);
  } finally {
    await sync.stop({ finalPush: false });
    ws.dispose();
  }
});

test('sync.pull：用云端快照替换本地并留下备份，非法键被拒绝', async () => {
  const ws = workspace();
  const client = memoryClient();
  const sync = createSync({
    store: ws.store, config: SYNC_COPY, client, stateFile: path.join(ws.dir, 'sync-state.json'),
    now: () => new Date(2026, 11, 9, 11, 0, 0),
  });
  try {
    await sync.push('modify');
    const remoteCount = JSON.parse(client.files.get('task-backup/latest.json')).tasks.length;

    ws.store.createTask({ title: '本地新增' });
    assert.equal(ws.store.listTasks().length, remoteCount + 1);

    const result = await sync.pull('latest.json');
    assert.equal(result.stats.tasks, remoteCount);
    assert.equal(fs.existsSync(path.join(ws.dir, result.backup)), true, '替换前应备份本地数据');
    assert.equal(result.sha256.length, 64);

    await assert.rejects(() => sync.pull('../secret.json'), (error) => error.code === 'BAD_KEY');
    await assert.rejects(() => sync.pull('/abs/path.json'), (error) => error.code === 'BAD_KEY');
    await assert.rejects(() => sync.pull('latest.txt'), (error) => error.code === 'BAD_KEY');
    await assert.rejects(() => sync.pull('hourly/2099-01-01/00.json'), (error) => error.code === 'REMOTE_NOT_FOUND');
  } finally {
    await sync.stop({ finalPush: false });
    ws.dispose();
  }
});

test('HTTP /api/sync：状态、立即推送、拉取需确认、未启用返回 503', async () => {
  const ws = workspace();
  const client = memoryClient();
  const sync = createSync({
    store: ws.store, config: SYNC_COPY, client, stateFile: path.join(ws.dir, 'sync-state.json'),
    now: () => new Date(2026, 11, 9, 12, 0, 0),
  });
  const server = createServer(ws.store, { sync });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;

  try {
    const status = await (await fetch(`${base}/sync`)).json();
    assert.equal(status.ok, true);
    assert.equal(status.data.remoteRoot, 'task-backup');
    assert.equal(status.data.keepDays, 7);

    const pushed = await (await fetch(`${base}/sync/push`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'modify' }),
    })).json();
    assert.equal(pushed.ok, true);
    assert.equal(pushed.data.reason, 'modify');

    const noConfirm = await fetch(`${base}/sync/pull`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(noConfirm.status, 400);
    assert.equal((await noConfirm.json()).error.code, 'CONFIRM_REQUIRED');

    const pulled = await (await fetch(`${base}/sync/pull`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'REPLACE_LOCAL' }),
    })).json();
    assert.equal(pulled.ok, true);
    assert.equal(pulled.data.key, 'latest.json');

    const badKey = await fetch(`${base}/sync/pull`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'REPLACE_LOCAL', key: '../x.json' }),
    });
    assert.equal(badKey.status, 400);
    assert.equal((await badKey.json()).error.code, 'BAD_KEY');
  } finally {
    server.close();
    ws.dispose();
  }
});

test('HTTP /api/sync：未接同步模块时返回 503', async () => {
  const ws = workspace();
  const server = createServer(ws.store);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/sync`);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'SYNC_DISABLED');
  } finally {
    server.close();
    ws.dispose();
  }
});

// ---------------------------------------------------------------- 日志

test('log：分级过滤、作用域、敏感字段打码、文件落地', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklog-'));
  const fixed = new Date(2026, 11, 9, 15, 30, 12, 345);
  const log = createLogger({ level: 'info', dir, file: 'test', keepDays: 7, console: false, now: () => fixed });
  const lines = [];
  log.addSink((line) => lines.push(line));
  const child = log.child('sync');
  try {
    child.debug('这条不该出现', { a: 1 });
    child.info('这条要出现', { tasks: 3, password: 'super-secret', token: 'abc' });
    child.error('出错了', { error: new Error('boom'), code: 'X' });
    await log.flush();

    const files = fs.readdirSync(dir);
    assert.equal(files.length, 1, `应只生成一个日志文件，实际 ${files.join(',')}`);
    const text = fs.readFileSync(path.join(dir, files[0]), 'utf8');

    assert.equal(text.includes('这条不该出现'), false, 'debug 在 info 阈值下不应落盘');
    assert.equal(text.includes('这条要出现'), true);
    assert.equal(text.includes('tasks=3'), true);
    assert.equal(text.includes('super-secret'), false, '密码明文绝不能出现在日志里');
    assert.equal(text.includes('password=***'), true);
    assert.equal(text.includes('token=***'), true);
    assert.equal(text.includes('[sync]'), true, '子作用域应带在行首');
    assert.equal(text.includes('2026-12-09 15:30:12.345'), true, '时间戳应是本地时间');
    assert.equal(lines.length, 2, 'addSink 应收到 info/error 两条');
    assert.equal(child.isEnabled('debug'), false);
    child.setLevel('debug');
    assert.equal(child.isEnabled('debug'), true);
  } finally {
    log.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- 云端校验

test('sync：meta 带 sha256/bytes/prev_sha256，verify 能识别被改过的备份', async () => {
  const ws = workspace();
  const client = memoryClient();
  const sync = createSync({
    store: ws.store,
    config: SYNC_COPY,
    client,
    stateFile: path.join(ws.dir, 'sync-state.json'),
    now: () => new Date(2026, 11, 9, 12, 0, 0),
  });
  try {
    ws.store.createTask({ title: '云端校验用任务' });
    await sync.push('hour');
    const meta1 = JSON.parse(client.files.get('task-backup/latest.meta.json'));
    assert.equal(typeof meta1.sha256, 'string');
    assert.equal(meta1.sha256.length, 64);
    assert.equal(meta1.bytes, Buffer.byteLength(client.files.get('task-backup/latest.json'), 'utf8'));
    assert.equal(meta1.prev_sha256, null, '第一份没有上一份');

    const good = await sync.verify();
    assert.equal(good.match, true);
    assert.equal(good.bytesMatch, true);
    assert.equal(good.prevSha256, null);
    assert.ok(good.counts.tasks > 0);

    await sync.push('modify');
    const meta2 = JSON.parse(client.files.get('task-backup/latest.meta.json'));
    assert.equal(meta2.prev_sha256, meta1.sha256, '第二份应记录上一份的 sha256');

    // 篡改 meta 里的 sha256，模拟"半截写 / 内容被改"
    meta2.sha256 = 'deadbeef'.repeat(8);
    client.files.set('task-backup/latest.meta.json', JSON.stringify(meta2));
    const bad = await sync.verify();
    assert.equal(bad.match, false, 'sha256 对不上必须报不匹配');
    assert.equal(bad.bytesMatch, true, '字节数没变，只是内容被动过');
  } finally {
    await sync.stop({ finalPush: false });
    ws.dispose();
  }
});

test('sync.pull：meta 不一致时拒绝覆盖本地，且 suppress 立即解除', async () => {
  const ws = workspace();
  const client = memoryClient();
  const sync = createSync({
    store: ws.store,
    config: SYNC_COPY,
    client,
    stateFile: path.join(ws.dir, 'sync-state.json'),
    now: () => new Date(2026, 11, 9, 12, 0, 0),
  });
  try {
    await sync.push('hour');
    const before = ws.store.listTasks().length;

    const meta = JSON.parse(client.files.get('task-backup/latest.meta.json'));
    meta.sha256 = 'ffffffff'.repeat(8);
    client.files.set('task-backup/latest.meta.json', JSON.stringify(meta));

    ws.store.createTask({ title: '本地改动' });
    const afterLocal = ws.store.listTasks().length;
    assert.equal(afterLocal, before + 1);

    await assert.rejects(
      () => sync.pull('latest.json'),
      (error) => error.code === 'INTEGRITY_MISMATCH' && error.status === 502,
    );
    assert.equal(ws.store.listTasks().length, afterLocal, '校验失败时本地数据不得被替换');
    assert.equal(sync.status().runtime.suppressed, false, '失败路径也必须立刻解除 suppress');
  } finally {
    await sync.stop({ finalPush: false });
    ws.dispose();
  }
});

test('sync.pull：成功后 suppress 同步解除，不用等 100ms', async () => {
  const ws = workspace();
  const client = memoryClient();
  const sync = createSync({
    store: ws.store,
    config: SYNC_COPY,
    client,
    stateFile: path.join(ws.dir, 'sync-state.json'),
    now: () => new Date(2026, 11, 9, 12, 0, 0),
  });
  try {
    ws.store.createTask({ title: '云端已有任务' });
    await sync.push('hour');
    ws.store.createTask({ title: '本地新增' });
    const result = await sync.pull();
    assert.equal(result.stats.tasks > 0, true);
    assert.equal(sync.status().runtime.suppressed, false, 'pull 返回时 suppress 应已确定解除');
  } finally {
    await sync.stop({ finalPush: false });
    ws.dispose();
  }
});

test('HTTP /api/sync/verify：无同步模块 503，有同步模块返回校验结果', async () => {
  const ws = workspace();
  const client = memoryClient();
  const sync = createSync({
    store: ws.store,
    config: SYNC_COPY,
    client,
    stateFile: path.join(ws.dir, 'sync-state.json'),
    now: () => new Date(2026, 11, 9, 12, 0, 0),
  });
  await sync.push('hour');

  const bare = createServer(ws.store);
  await new Promise((resolve) => bare.listen(0, '127.0.0.1', resolve));
  let base = `http://127.0.0.1:${bare.address().port}/api`;
  try {
    const off = await fetch(`${base}/sync/verify`);
    assert.equal(off.status, 503);
  } finally {
    bare.close();
  }

  const server = createServer(ws.store, { sync });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  try {
    const response = await fetch(`${base}/sync/verify`);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.data.match, true);
    assert.equal(payload.data.key, 'latest.json');

    const byKey = await (await fetch(`${base}/sync/verify?key=../x.json`)).json();
    assert.equal(byKey.ok, false);
    assert.equal(byKey.error.code, 'BAD_KEY');
  } finally {
    await sync.stop({ finalPush: false });
    server.close();
    ws.dispose();
  }
});

