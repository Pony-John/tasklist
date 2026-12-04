/**
 * 演示数据生成器（只用于看效果，不是业务代码）
 *
 *   node server/seed.mjs                 # 写入 data/tasks.json（已存在则拒绝）
 *   node server/seed.mjs --force         # 删掉重建
 *   node server/seed.mjs --file data\demo.json
 *
 * 走的是 store 的公开 API，所以 ID、序号、状态附属字段全部合规，不会触发修复逻辑。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function flag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
}

const file = path.resolve(flag('file', path.join(here, '..', 'data', 'tasks.json')));
const force = process.argv.includes('--force');

if (fs.existsSync(file) && !force) {
  console.error(`数据文件已存在：${file}`);
  console.error('加 --force 覆盖重建，或用 --file 指定别的路径。');
  process.exit(1);
}
if (force && fs.existsSync(file)) fs.rmSync(file, { force: true });

const store = createStore({ file, autosaveMs: 0 });

const pad = (n) => String(n).padStart(2, '0');

/** 相对今天偏移 n 天，可带 HH:mm */
function day(offset, time) {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  const ymd = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return time ? `${ymd}T${time}` : ymd;
}

function make(groupId, title, extra = {}) {
  const task = store.createTask({
    title,
    group_id: groupId,
    due_at: extra.due ?? null,
    note: extra.note ?? null,
  });
  if (extra.done) store.setStatus(task.task_id, 'done');
  if (extra.suspended) store.suspendTask(task.task_id, extra.suspended);
  if (extra.deleted) store.deleteTask(task.task_id);
  return task;
}

// ---------------------------------------------------------------- 分组

const work = store.createGroup({ name: '工作 · 文件流转', note: '本周要清掉的公文，按流程走' }).group_id;
const fitness = store.createGroup({ name: '健身', note: '恢复训练，别逞强' }).group_id;
const study = store.createGroup({ name: '法考 / 学习', note: '每天一点，重在连续' }).group_id;
const home = store.createGroup({ name: '家里', note: '杂事，攒着一起办' }).group_id;
store.createGroup({ name: '以后再说', note: '想到但暂时不做的，先扔这儿' });

// ---------------------------------------------------------------- 收集箱

make('0', '把体检报告扫描存档');
make('0', '回电给物业确认门禁卡', { due: day(1) });
make('0', '记一下下周要交的培训心得');
make('0', '整理桌面上的票据', { note: '发票、车票分开放，报销用' });
make('0', '买一个 Type-C 转接头', { done: true });
make('0', '报名周末徒步', { deleted: true, note: '先删掉，看看回收站' });

// ---------------------------------------------------------------- 工作

make(work, '文件签字', { done: true, note: '已送办公室' });
make(work, '文件盖章', { suspended: '等待办公室盖章流程' });
make(work, '文件印发', { due: day(1), note: '去办公室找 X 主任' });
make(work, '会议通知拟稿', { due: day(2, '14:00'), note: '参会名单还在收' });
make(work, '上月台账归档', { due: day(5), note: '按月份建文件夹' });

// ---------------------------------------------------------------- 健身

make(fitness, '第 3 次私教课', { done: true });
make(fitness, '预约体测', { due: day(3) });
make(fitness, '买蛋白粉', { note: '优先乳清，别买增肌粉' });
make(fitness, '拉伸计划排期', { suspended: '等教练给周计划' });
make(fitness, '周末爬一次山', { due: day(6, '09:00'), note: '看天气，下雨改期' });

// ---------------------------------------------------------------- 学习

make(study, '《民法典》合同编笔记', { due: day(4), note: '重点看第 470-490 条' });
make(study, '整理错题本', { suspended: '等打印店把资料打出来' });
make(study, '继续教育报名', { due: day(10), note: '网站 12 月中旬截止' });
make(study, '听一遍行政法串讲', { done: true });

// ---------------------------------------------------------------- 家里

make(home, '交物业费', { due: day(2, '18:00'), note: '物业大厅只到 17:30' });
make(home, '换客厅灯泡', { note: '买 E27 螺口，暖光' });
make(home, '体检预约', { suspended: '等医院放号' });
make(home, '把旧书装箱', { done: true });

store.close();

const stats = JSON.parse(fs.readFileSync(file, 'utf8'));
console.log(`已生成演示数据：${file}`);
console.log(`  ${stats.groups.length} 个分组 / ${stats.tasks.length} 个任务（其中软删除 ${stats.tasks.filter((t) => t.deleted_at).length} 条）`);
console.log(`  启动：node server/index.mjs`);
