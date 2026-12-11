/**
 * 极简任务清单 · 数据层（唯一事实来源）
 *
 * 对应文档：data-layer README v1（2026-12-04）
 * 职责：内存状态 + 铁律校验 + 防抖原子落盘。不含任何 HTTP / 视图概念。
 *
 * 用法：
 *   import { createStore } from './store.mjs';
 *   const store = createStore({ file: './data/tasks.json' });
 *   store.createTask({ title: '催办物业', due_at: '2026-12-07T18:00' });
 *   store.flush();  // 防抖到点会自动落盘，退出前手动兜底
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { NULL_LOGGER } from './log.mjs';

export const SCHEMA_VERSION = 2;
export const INBOX_ID = '0';
export const STATUSES = Object.freeze(['normal', 'suspended', 'done']);

/**
 * 主数据里保留的长尾条数：最近 30 条已删除 + 最近 30 条已完成（不含已删除的）。
 * 超出的移出主文件、追加进归档（data/archive.json，见 archive.mjs）。
 * 目的：主文件永远小、写盘永远快，而历史一条不丢。
 */
export const KEEP_DELETED = 30;
export const KEEP_COMPLETED = 30;

const SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const DUE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DUE_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const ID_FORMAT = /^(?:0|\d{13}-[a-z0-9]{3,5})$/;

// ---- 个性化展示（style）：分组/任务各挂一个对象，值域由数据层守死 ----
// 当前只有 tone 真正参与渲染，其余是给后续前端留的位；先落结构，避免以后改数据结构。
export const TONE_COUNT = 8;
const GROUP_STYLE_KEYS = ['tone', 'accent', 'font_family', 'font_scale', 'icon', 'collapsed'];
const TASK_STYLE_KEYS = ['tone', 'font_scale', 'pin'];
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const FONT_SCALE_MIN = 0.8;
const FONT_SCALE_MAX = 1.5;

export class StoreError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
    this.status = status;
  }
}

const pad2 = (n) => String(n).padStart(2, '0');

/** 本地 ISO 时间（不带时区），精确到秒，如 2026-12-04T14:30:00 */
export function localISO(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
    + `T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function randomSuffix(length = 4) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += SUFFIX_ALPHABET[randomInt(0, SUFFIX_ALPHABET.length)];
  return out;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStamp(value) {
  return typeof value === 'string' && STAMP.test(value);
}

/** 写入路径：可选文本，"" / 空白 / undefined / null 一律归一为 null（铁律 5） */
function optionalText(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new StoreError('BAD_INPUT', `${field} 必须是字符串或 null`);
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** 读取修复路径：宽容版，不抛错 */
function salvageText(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

/** 写入路径：必填文本 */
function requiredText(value, field, code) {
  if (typeof value !== 'string') throw new StoreError(code, `${field} 必须是字符串`);
  const trimmed = value.trim();
  if (trimmed === '') throw new StoreError(code, `${field} 不能为空`);
  return trimmed;
}

// ---------------------------------------------------------------- style 值域

function defaultGroupStyle() {
  return { tone: null, accent: null, font_family: null, font_scale: 1, icon: null, collapsed: false };
}

function defaultTaskStyle() {
  return { tone: null, font_scale: 1, pin: false };
}

function cloneGroup(group) {
  return { ...group, style: { ...(group.style ?? {}) } };
}

function cloneTask(task) {
  return { ...task, style: { ...(task.style ?? {}) } };
}

/** 写入路径：null 表示「自动」（交给前端按 ID 稳定取色） */
function readTone(value) {
  if (value === null || value === undefined) return null;
  if (Number.isInteger(value) && value >= 1 && value <= TONE_COUNT) return value;
  throw new StoreError('BAD_STYLE', `style.tone 只接受 null 或 1..${TONE_COUNT} 的整数`);
}

/** 预留：自定义主色，null = 用预设色板 */
function readHex(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && HEX_COLOR.test(value.trim())) return value.trim().toLowerCase();
  throw new StoreError('BAD_STYLE', 'style.accent 只接受 #RRGGBB');
}

/** 预留：字号倍率，null 视同 1（跟随全局） */
function readScale(value) {
  if (value === null || value === undefined) return 1;
  if (typeof value === 'number' && Number.isFinite(value) && value >= FONT_SCALE_MIN && value <= FONT_SCALE_MAX) {
    return Math.round(value * 100) / 100;
  }
  throw new StoreError('BAD_STYLE', `style.font_scale 只接受 ${FONT_SCALE_MIN}..${FONT_SCALE_MAX} 的数字`);
}

/** 预留：短文本位（字体名、图标字符），空串归一为 null */
function readStyleText(value, field, max) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new StoreError('BAD_STYLE', `style.${field} 必须是字符串或 null`);
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > max) throw new StoreError('BAD_STYLE', `style.${field} 最长 ${max} 个字符`);
  return trimmed;
}

/** 预留：布尔开关（折叠、置顶），null 视同 false */
function readFlag(value, field) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  throw new StoreError('BAD_STYLE', `style.${field} 必须是布尔值`);
}

/**
 * 写入路径：把 style 补丁校验成合法字段（未出现的字段不返回）。
 * 未知键直接拒绝，避免拼错字段被静默丢弃。
 */
function readStylePatch(value, keys) {
  if (!isPlainObject(value)) throw new StoreError('BAD_STYLE', 'style 必须是对象');
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new StoreError('UNKNOWN_FIELD', `style 不支持字段：${key}`);
  }
  const out = {};
  if ('tone' in value) out.tone = readTone(value.tone);
  if ('accent' in value) out.accent = readHex(value.accent);
  if ('font_family' in value) out.font_family = readStyleText(value.font_family, 'font_family', 40);
  if ('font_scale' in value) out.font_scale = readScale(value.font_scale);
  if ('icon' in value) out.icon = readStyleText(value.icon, 'icon', 16);
  if ('collapsed' in value) out.collapsed = readFlag(value.collapsed, 'collapsed');
  if ('pin' in value) out.pin = readFlag(value.pin, 'pin');
  return out;
}

/**
 * 读取修复路径：逐字段试写，坏字段回退默认值并记 warning，好字段保留。
 * 复用 readStylePatch 的值域，读写只有一套规则。
 */
function salvageStyle(value, keys, defaults, note, label, ref) {
  const style = defaults();
  if (value === undefined || value === null) return style;
  if (!isPlainObject(value)) {
    note('warn', 'BAD_STYLE', `${label} 的 style 不是对象，已重置为默认值`, ref);
    return style;
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      note('warn', 'BAD_STYLE_FIELD', `${label} 的 style 含未知字段 ${key}，已忽略`, ref);
      continue;
    }
    try {
      Object.assign(style, readStylePatch({ [key]: value[key] }, keys));
    } catch (error) {
      note('warn', 'BAD_STYLE', `${label} 的 style.${key} 非法（${error.message}），已用默认值`, ref);
    }
  }
  return style;
}

/** due_at：null / YYYY-MM-DD / YYYY-MM-DDTHH:mm，其余一律拒绝 */
export function normalizeDueAt(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new StoreError('BAD_DATE', 'due_at 必须是 ISO 字符串或 null');
  const trimmed = value.trim();
  if (trimmed === '') throw new StoreError('BAD_DATE', 'due_at 不接受空字符串，无截止时间请用 null');

  if (DUE_DATE.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    const probe = new Date(year, month - 1, day);
    if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) {
      throw new StoreError('BAD_DATE', `due_at 不是有效日期：${trimmed}`);
    }
    return trimmed;
  }

  if (DUE_DATETIME.test(trimmed)) {
    const [datePart, timePart] = trimmed.split('T');
    normalizeDueAt(datePart);
    const [hour, minute] = timePart.split(':').map(Number);
    if (hour > 23 || minute > 59) throw new StoreError('BAD_DATE', `due_at 时间越界：${trimmed}`);
    return trimmed;
  }

  throw new StoreError('BAD_DATE', `due_at 只接受 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm，收到：${trimmed}`);
}

function requireReason(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new StoreError('MISSING_REASON', 'status=suspended 必须提供非空的 suspend_reason');
  }
  return value.trim();
}

function inboxGroup(sortIndex) {
  return { group_id: INBOX_ID, name: '收集箱', sort_index: sortIndex, note: null, style: defaultGroupStyle() };
}

/**
 * 创建数据层实例。构造时同步加载数据文件（不存在则初始化空库并落盘）。
 */
export function createStore(options = {}) {
  if (!options || typeof options.file !== 'string' || options.file.trim() === '') {
    throw new StoreError('NO_FILE', 'createStore 必须提供 file 路径', 500);
  }

  const filePath = path.resolve(options.file);
  const autosaveMs = Number.isInteger(options.autosaveMs) && options.autosaveMs >= 0
    ? options.autosaveMs
    : 200;
  const clock = typeof options.clock === 'function' ? options.clock : () => new Date();
  const log = options.log ?? NULL_LOGGER;
  // 归档是可选依赖：不传就是“只保留 30 条，多余的丢弃”——测试与纯内存场景够用
  const archive = options.archive ?? null;

  const data = { schema_version: SCHEMA_VERSION, groups: [], tasks: [] };
  const listeners = new Set();
  const runtime = { loaded: false, dirty: false, timer: null, warnings: [], lastSaveAt: null };

  // ---------------------------------------------------------------- 加载与修复

  function load() {
    runtime.warnings = [];
    const existed = fs.existsSync(filePath);
    let raw = null;

    if (existed) {
      const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      if (text.trim() !== '') {
        try {
          raw = JSON.parse(text);
        } catch {
          const backup = `${filePath}.corrupt-${Date.now()}`;
          try { fs.copyFileSync(filePath, backup); } catch { /* 备份失败不阻断启动 */ }
          runtime.warnings.push({
            level: 'error',
            code: 'CORRUPT_FILE',
            message: `数据文件无法解析，已备份为 ${path.basename(backup)}，本次按空库启动`,
            ref: null,
          });
          raw = null;
        }
      }
    }

    const normalized = normalizeLoaded(raw, runtime.warnings);
    data.schema_version = normalized.schema_version;
    data.groups = normalized.groups;
    data.tasks = normalized.tasks;
    runtime.loaded = true;

    // 启动时先把两条不变式立起来：
    //  1) 每组里“已完成”永远排在活任务尾部（前端按这个位置算拖拽落点）
    //  2) 回收站 / 已完成超过 30 条的部分移进归档，主文件保持小而快
    const beforeSig = data.tasks.map((task) => `${task.task_id}:${task.sort_index}`).join('|');
    for (const group of data.groups) if (needsDoneLast(group.group_id)) renumberLiveLast(group.group_id);
    const rotated = rotateArchives();
    const afterSig = data.tasks.map((task) => `${task.task_id}:${task.sort_index}`).join('|');

    // 首次运行 / 文件损坏后重建 / 启动时修过结构，都要立刻落盘
    if (!existed || raw === null || rotated.moved > 0 || beforeSig !== afterSig) flush();

    if (log.isEnabled('debug')) {
      log.debug('数据已加载', {
        file: path.basename(filePath),
        existed,
        groups: data.groups.length,
        tasks: data.tasks.length,
      });
    }
    for (const warning of runtime.warnings) {
      if (warning.level === 'error') log.error(`加载修复 ${warning.code}`, { message: warning.message, ref: warning.ref });
      else log.warn(`加载修复 ${warning.code}`, { message: warning.message, ref: warning.ref });
    }

    return { warnings: runtime.warnings.map((w) => ({ ...w })) };
  }

  /**
   * 把磁盘上的任意形状数据整理成合法结构。
   * 原则：结构性问题（缺字段、空串、序号重复）自动修复并记 warning；
   *       语义性问题（标题空、状态非法）尽量降级到安全值并记 warning；
   *       绝不静默丢弃任务（分组不存在就归入收集箱）。
   */
  function normalizeLoaded(raw, warnings) {
    const note = (level, code, message, ref = null) => warnings.push({ level, code, message, ref });

    if (raw === null || raw === undefined) {
      return { schema_version: SCHEMA_VERSION, groups: [inboxGroup(1)], tasks: [] };
    }
    if (!isPlainObject(raw)) {
      note('error', 'INVALID_ROOT', '数据根节点必须是对象，已按空库启动');
      return { schema_version: SCHEMA_VERSION, groups: [inboxGroup(1)], tasks: [] };
    }

    const version = Number.isInteger(raw.schema_version) ? raw.schema_version : SCHEMA_VERSION;
    if (version > SCHEMA_VERSION) {
      throw new StoreError(
        'SCHEMA_TOO_NEW',
        `数据文件 schema_version=${version} 高于程序支持的 ${SCHEMA_VERSION}，拒绝读取以免损坏数据`,
        500,
      );
    }
    if (version < SCHEMA_VERSION) {
      note('warn', 'SCHEMA_OLD', `数据文件为 v${version}，已按 v${SCHEMA_VERSION} 结构读取（缺失字段自动补默认值）`);
    }

    // ---- 分组 ----
    if (!Array.isArray(raw.groups)) note('warn', 'GROUPS_NOT_ARRAY', 'groups 不是数组，已按空分组处理');
    const groups = [];
    const groupIds = new Set();
    for (const [index, item] of (Array.isArray(raw.groups) ? raw.groups : []).entries()) {
      if (!isPlainObject(item)) {
        note('warn', 'BAD_GROUP', `第 ${index + 1} 个分组不是对象，已跳过`, { index });
        continue;
      }
      const id = typeof item.group_id === 'string' ? item.group_id.trim() : '';
      if (!id) {
        note('warn', 'BAD_GROUP_ID', `第 ${index + 1} 个分组缺少 group_id，已跳过`, { index });
        continue;
      }
      if (groupIds.has(id)) {
        note('warn', 'DUPLICATE_GROUP_ID', `分组 ID 重复：${id}，已跳过后者`, { group_id: id });
        continue;
      }
      groupIds.add(id);

      let name = typeof item.name === 'string' ? item.name.trim() : '';
      if (!name) {
        name = id === INBOX_ID ? '收集箱' : `未命名分组（${id}）`;
        note('warn', 'EMPTY_GROUP_NAME', `分组 ${id} 名称为空，已使用占位名`, { group_id: id });
      }
      if (id === INBOX_ID && name !== '收集箱') {
        note('warn', 'INBOX_RENAMED', '收集箱被改名，已恢复为「收集箱」', { group_id: id });
        name = '收集箱';
      }

      groups.push({
        group_id: id,
        name,
        sort_index: Number.isInteger(item.sort_index) ? item.sort_index : 0,
        note: salvageText(item.note),
        style: salvageStyle(item.style, GROUP_STYLE_KEYS, defaultGroupStyle, note, `分组 ${id}`, { group_id: id }),
      });
    }

    if (!groupIds.has(INBOX_ID)) {
      groups.unshift(inboxGroup(0));
      note('warn', 'INBOX_MISSING', '缺少收集箱分组，已自动补建');
    }
    groups.sort((a, b) => a.sort_index - b.sort_index || a.group_id.localeCompare(b.group_id));
    groups.forEach((group, index) => { group.sort_index = index + 1; });

    // ---- 任务 ----
    if (!Array.isArray(raw.tasks)) note('warn', 'TASKS_NOT_ARRAY', 'tasks 不是数组，已按空任务处理');
    const validGroups = new Set(groups.map((g) => g.group_id));
    const tasks = [];
    const taskIds = new Set();

    for (const [index, item] of (Array.isArray(raw.tasks) ? raw.tasks : []).entries()) {
      if (!isPlainObject(item)) {
        note('warn', 'BAD_TASK', `第 ${index + 1} 个任务不是对象，已跳过`, { index });
        continue;
      }
      const id = typeof item.task_id === 'string' ? item.task_id.trim() : '';
      if (!id) {
        note('warn', 'BAD_TASK_ID', `第 ${index + 1} 个任务缺少 task_id，已跳过`, { index });
        continue;
      }
      if (taskIds.has(id)) {
        note('warn', 'DUPLICATE_TASK_ID', `任务 ID 重复：${id}，已跳过后者`, { task_id: id });
        continue;
      }
      taskIds.add(id);

      let title = typeof item.title === 'string' ? item.title.trim() : '';
      if (!title) {
        title = '未命名任务';
        note('warn', 'EMPTY_TITLE', `任务 ${id} 标题为空，已使用占位标题`, { task_id: id });
      }

      let groupId = typeof item.group_id === 'string' ? item.group_id.trim() : '';
      if (!validGroups.has(groupId)) {
        note('warn', 'ORPHAN_TASK', `任务 ${id} 的分组「${groupId || '(空)'}」不存在，已归入收集箱`, { task_id: id });
        groupId = INBOX_ID;
      }

      let status = STATUSES.includes(item.status) ? item.status : 'normal';
      if (status !== item.status) {
        note('warn', 'BAD_STATUS', `任务 ${id} 状态 ${JSON.stringify(item.status)} 非法，已归为 normal`, { task_id: id });
      }

      let completedAt = isStamp(item.completed_at) ? item.completed_at : null;
      let suspendReason = salvageText(item.suspend_reason);
      let deletedAt = isStamp(item.deleted_at) ? item.deleted_at : null;
      if (item.deleted_at !== null && item.deleted_at !== undefined && deletedAt === null) {
        note('warn', 'BAD_STAMP', `任务 ${id} 的 deleted_at 非法，已置为 null`, { task_id: id });
      }

      let dueAt = null;
      if (item.due_at !== null && item.due_at !== undefined) {
        try {
          dueAt = normalizeDueAt(item.due_at);
        } catch {
          note('warn', 'BAD_DATE', `任务 ${id} 的 due_at 非法（${String(item.due_at)}），已置为 null`, { task_id: id });
        }
      }

      let createdAt = isStamp(item.created_at) ? item.created_at : localISO(clock());
      if (!isStamp(item.created_at)) {
        note('warn', 'BAD_STAMP', `任务 ${id} 的 created_at 缺失或非法，已用当前时间补齐`, { task_id: id });
      }

      // 铁律 3：状态与附属字段同步
      if (status === 'done') {
        if (!completedAt) {
          completedAt = createdAt;
          note('warn', 'STATUS_MISMATCH', `任务 ${id} 已完成但缺少 completed_at，已补齐`, { task_id: id });
        }
        suspendReason = null;
      } else {
        if (completedAt) note('warn', 'STATUS_MISMATCH', `任务 ${id} 非完成态却带 completed_at，已清空`, { task_id: id });
        completedAt = null;
        if (status === 'suspended') {
          if (!suspendReason) {
            status = 'normal';
            note('warn', 'MISSING_REASON', `任务 ${id} 挂起但无原因，已恢复为 normal`, { task_id: id });
          }
        } else {
          suspendReason = null;
        }
      }

      tasks.push({
        task_id: id,
        title,
        group_id: groupId,
        sort_index: Number.isInteger(item.sort_index) ? item.sort_index : 0,
        status,
        suspend_reason: suspendReason,
        due_at: dueAt,
        note: salvageText(item.note),
        created_at: createdAt,
        completed_at: completedAt,
        deleted_at: deletedAt,
        style: salvageStyle(item.style, TASK_STYLE_KEYS, defaultTaskStyle, note, `任务 ${id}`, { task_id: id }),
      });
    }

    // 组内序号：全部合法且唯一则原样保留（保证软删占位不动、撤销回原位）；
    // 否则按当前顺序重排（活任务 1..k，已软删顺延 k+1..）。
    const buckets = new Map(groups.map((g) => [g.group_id, []]));
    for (const task of tasks) buckets.get(task.group_id).push(task);
    for (const bucket of buckets.values()) {
      const seen = new Set();
      let clean = true;
      for (const task of bucket) {
        if (!Number.isInteger(task.sort_index) || task.sort_index <= 0 || seen.has(task.sort_index)) {
          clean = false;
          break;
        }
        seen.add(task.sort_index);
      }
      if (clean) {
        bucket.sort((a, b) => a.sort_index - b.sort_index);
        continue;
      }
      bucket.sort((a, b) => (a.sort_index || 0) - (b.sort_index || 0) || a.task_id.localeCompare(b.task_id));
      const live = bucket.filter((t) => !t.deleted_at);
      const dead = bucket.filter((t) => t.deleted_at);
      let cursor = 1;
      for (const task of live) task.sort_index = cursor++;
      for (const task of dead) task.sort_index = cursor++;
      note('warn', 'SORT_REPAIRED', '检测到任务序号重复或非法，已按当前顺序重新编号');
    }

    return { schema_version: version > SCHEMA_VERSION ? SCHEMA_VERSION : SCHEMA_VERSION, groups, tasks };
  }

  // ---------------------------------------------------------------- 持久化

  function flush() {
    if (runtime.timer) {
      clearTimeout(runtime.timer);
      runtime.timer = null;
    }
    const payload = `${JSON.stringify({
      schema_version: data.schema_version,
      groups: data.groups,
      tasks: data.tasks,
    }, null, 2)}\n`;

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, payload, 'utf8');
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      // Windows 偶发 EPERM / 文件被占用：退化为直接覆盖
      fs.writeFileSync(filePath, payload, 'utf8');
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
    runtime.dirty = false;
    runtime.lastSaveAt = new Date().toISOString();
    if (log.isEnabled('debug')) {
      log.debug('数据落盘', { file: path.basename(filePath), bytes: Buffer.byteLength(payload, 'utf8') });
    }
  }

  function touch(kind) {
    runtime.dirty = true;
    if (log.isEnabled('debug')) {
      log.debug('数据变更', { kind: kind ?? 'unknown', groups: data.groups.length, tasks: data.tasks.length });
    }
    if (autosaveMs === 0) {
      flush();
    } else {
      if (runtime.timer) clearTimeout(runtime.timer);
      runtime.timer = setTimeout(() => {
        runtime.timer = null;
        flush();
      }, autosaveMs);
    }
    const snap = snapshot();
    for (const listener of listeners) {
      try { listener(snap, { kind }); } catch { /* 订阅方异常不污染数据 */ }
    }
  }

  // ---------------------------------------------------------------- 内部工具

  function ensureLoaded() {
    if (!runtime.loaded) throw new StoreError('NOT_LOADED', '数据层尚未加载', 500);
  }

  function requireGroup(id) {
    const group = data.groups.find((g) => g.group_id === id);
    if (!group) throw new StoreError('GROUP_NOT_FOUND', `分组不存在：${String(id)}`, 404);
    return group;
  }

  function requireTask(id) {
    const task = data.tasks.find((t) => t.task_id === id);
    if (!task) throw new StoreError('TASK_NOT_FOUND', `任务不存在：${String(id)}`, 404);
    return task;
  }

  function nextId(millisecond) {
    const taken = new Set([...data.groups.map((g) => g.group_id), ...data.tasks.map((t) => t.task_id)]);
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const candidate = `${millisecond}-${randomSuffix(4)}`;
      if (!taken.has(candidate)) return candidate;
    }
    throw new StoreError('ID_COLLISION', '同一毫秒内连续生成 ID 碰撞，请重试', 500);
  }

  function normalizeGroupSort() {
    data.groups.sort((a, b) => a.sort_index - b.sort_index || a.group_id.localeCompare(b.group_id));
    data.groups.forEach((group, index) => { group.sort_index = index + 1; });
  }

  /**
   * 重写某个组的 sort_index：活任务 1..k（按给定顺序），已软删顺延 k+1..
   * orderedLiveIds 为 null 时按现有 sort_index 保序。
   */
  function resequenceGroup(groupId, orderedLiveIds = null) {
    const bucket = data.tasks.filter((t) => t.group_id === groupId);
    const live = bucket.filter((t) => !t.deleted_at);
    const dead = bucket.filter((t) => t.deleted_at).sort((a, b) => a.sort_index - b.sort_index);

    let ordered;
    if (orderedLiveIds) {
      if (!Array.isArray(orderedLiveIds)) throw new StoreError('BAD_ORDER', '顺序列表必须是数组');
      if (orderedLiveIds.length !== live.length) {
        throw new StoreError('BAD_ORDER', `顺序列表必须覆盖该组全部 ${live.length} 个未删除任务`);
      }
      const byId = new Map(live.map((t) => [t.task_id, t]));
      ordered = orderedLiveIds.map((id) => {
        const task = byId.get(id);
        if (!task) throw new StoreError('BAD_ORDER', `顺序列表包含不属于该组的任务：${String(id)}`);
        byId.delete(id);
        return task;
      });
    } else {
      ordered = live.slice().sort((a, b) => a.sort_index - b.sort_index);
    }

    let cursor = 1;
    for (const task of ordered) task.sort_index = cursor++;
    for (const task of dead) task.sort_index = cursor++;
  }

  /**
   * 活任务的“标准顺序”：未完成的在前（按现有 sort_index），已完成的排在最后。
   *
   * 这条不变式是给前端算落点用的：已完成任务被折叠在卡片底部、不参与拖拽，
   * 前端算出的 index 只数“未完成的行”。只要后端保证已完成永远排在活任务尾部，
   * 这个 index 直接对得上后端的位置，不需要两边各算一套。
   */
  function liveOrderIds(groupId) {
    const live = data.tasks.filter((t) => t.group_id === groupId && !t.deleted_at);
    const active = live.filter((t) => t.status !== 'done').sort((a, b) => a.sort_index - b.sort_index);
    const done = live.filter((t) => t.status === 'done').sort((a, b) => a.sort_index - b.sort_index);
    return [...active, ...done].map((t) => t.task_id);
  }

  /** 按标准顺序重新编号（不改内容、不改顺序，只把序号压实） */
  function renumberLiveLast(groupId) {
    const ids = liveOrderIds(groupId);
    const live = data.tasks.filter((t) => t.group_id === groupId && !t.deleted_at);
    if (ids.length !== live.length) return;
    resequenceGroup(groupId, ids);
  }

  /** 组里是否有“已完成排在未完成前面”的乱序（有才需要重排，避免每次启动都改数据） */
  function needsDoneLast(groupId) {
    const live = data.tasks
      .filter((t) => t.group_id === groupId && !t.deleted_at)
      .sort((a, b) => a.sort_index - b.sort_index);
    let sawDone = false;
    for (const task of live) {
      if (task.status === 'done') sawDone = true;
      else if (sawDone) return true;
    }
    return false;
  }

  /**
   * 长尾归档：把超出保留额度的已删除 / 已完成任务移出主数据，追加进 archive.json。
   *
   * 顺序是“先归档、再删除内存”：宁可归档里多一条，也不允许主数据里少一条却没人记得。
   * 已删除的按 deleted_at 由新到旧保留最近 30 条；已完成的按 completed_at 同样保留 30 条。
   */
  function rotateArchives() {
    const byNewest = (field) => (a, b) => {
      const left = a[field] ?? '';
      const right = b[field] ?? '';
      if (left === right) return a.task_id.localeCompare(b.task_id);
      return left < right ? 1 : -1;
    };

    const dead = data.tasks.filter((t) => t.deleted_at).sort(byNewest('deleted_at'));
    const done = data.tasks.filter((t) => !t.deleted_at && t.status === 'done').sort(byNewest('completed_at'));

    const evicted = [];
    const groupName = (groupId) => data.groups.find((g) => g.group_id === groupId)?.name ?? null;
    const queue = (rows, keep, reason, field) => {
      for (const task of rows.slice(keep)) {
        evicted.push({
          reason,
          source_at: task[field] ?? null,
          group_name: groupName(task.group_id),
          task: cloneTask(task),
        });
      }
    };
    queue(dead, KEEP_DELETED, 'deleted', 'deleted_at');
    queue(done, KEEP_COMPLETED, 'completed', 'completed_at');

    if (evicted.length === 0) return { moved: 0 };

    if (archive) {
      try {
        archive.append(evicted);
      } catch (error) {
        // 归档写不进去就整轮放弃：主数据保持原样，等下次再试。绝不为了“瘦身”而丢数据。
        log.error('归档写入失败，本次不移出任何条目', { message: error.message, count: evicted.length });
        return { moved: 0, error: error.message };
      }
    }

    const ids = new Set(evicted.map((item) => item.task.task_id));
    data.tasks = data.tasks.filter((t) => !ids.has(t.task_id));
    for (const groupId of new Set(evicted.map((item) => item.task.group_id))) renumberLiveLast(groupId);

    log.info('长尾归档', {
      moved: evicted.length,
      keptDeleted: Math.min(dead.length, KEEP_DELETED),
      keptCompleted: Math.min(done.length, KEEP_COMPLETED),
      archive: archive ? archive.file && path.basename(archive.file) : null,
    });
    return { moved: evicted.length };
  }

  /** 返回状态是否真的发生了变化（供调用方决定要不要重排、要不要做归档） */
  function applyStatus(task, status, reason) {
    if (!STATUSES.includes(status)) {
      throw new StoreError('BAD_STATUS', `status 只允许 ${STATUSES.join(' / ')}，收到：${String(status)}`);
    }
    if (status === task.status) {
      if (status === 'suspended' && reason !== undefined) {
        task.suspend_reason = requireReason(reason);
      }
      return false;
    }
    if (status === 'done') {
      task.status = 'done';
      task.completed_at = localISO(clock());
      task.suspend_reason = null;
      return true;
    }
    if (status === 'suspended') {
      task.suspend_reason = requireReason(reason ?? task.suspend_reason);
      task.status = 'suspended';
      task.completed_at = null;
      return true;
    }
    task.status = 'normal';
    task.suspend_reason = null;
    task.completed_at = null;
    return true;
  }

  /**
   * 落点 index 一律按“未完成任务的位置”来数（前端只看得到这些行），
   * 已完成任务固定排在尾部，所以两侧算出来的位置天然一致。
   */
  function relocateTask(task, toGroupId, index) {
    if (task.deleted_at) {
      throw new StoreError('TASK_DELETED', '已软删除的任务不可移动，请先撤销删除', 409);
    }
    requireGroup(toGroupId);
    const fromId = task.group_id;
    if (fromId !== toGroupId) task.group_id = toGroupId;

    const bucket = data.tasks.filter((t) => t.group_id === toGroupId && t.task_id !== task.task_id && !t.deleted_at);
    const active = bucket.filter((t) => t.status !== 'done').sort((a, b) => a.sort_index - b.sort_index).map((t) => t.task_id);
    const done = bucket.filter((t) => t.status === 'done').sort((a, b) => a.sort_index - b.sort_index).map((t) => t.task_id);

    if (index !== undefined && index !== null) {
      if (!Number.isInteger(index) || index < 0 || index > active.length) {
        throw new StoreError('BAD_INDEX', `index 必须是 0..${active.length} 的整数`);
      }
    }

    const at = index === undefined || index === null ? active.length : index;
    if (task.status !== 'done') active.splice(at, 0, task.task_id);
    else done.push(task.task_id);   // 完成态落到折叠区，位置由 completed_at 决定

    resequenceGroup(toGroupId, [...active, ...done]);
    if (fromId !== toGroupId) renumberLiveLast(fromId);
  }

  // ---------------------------------------------------------------- 对外 API

  function snapshot() {
    return {
      schema_version: data.schema_version,
      groups: data.groups.map(cloneGroup),
      tasks: data.tasks.map(cloneTask),
    };
  }

  function listGroups() {
    ensureLoaded();
    return data.groups.slice()
      .sort((a, b) => a.sort_index - b.sort_index)
      .map(cloneGroup);
  }

  function getGroup(id) {
    ensureLoaded();
    const group = data.groups.find((g) => g.group_id === id);
    return group ? cloneGroup(group) : null;
  }

  function createGroup(input = {}) {
    ensureLoaded();
    if (!isPlainObject(input)) throw new StoreError('BAD_INPUT', '新建分组的参数必须是对象');
    for (const key of Object.keys(input)) {
      if (!['name', 'note', 'style'].includes(key)) throw new StoreError('UNKNOWN_FIELD', `分组不支持字段：${key}`);
    }
    const name = requiredText(input.name, 'name', 'BAD_NAME');
    const note = optionalText(input.note, 'note');
    const style = { ...defaultGroupStyle(), ...readStylePatch(input.style ?? {}, GROUP_STYLE_KEYS) };
    const now = clock();
    const maxSort = data.groups.reduce((max, g) => Math.max(max, g.sort_index), 0);
    const group = { group_id: nextId(now.getTime()), name, sort_index: maxSort + 1, note, style };
    data.groups.push(group);
    normalizeGroupSort();
    touch('group:create');
    return cloneGroup(group);
  }

  function updateGroup(id, patch = {}) {
    ensureLoaded();
    const group = requireGroup(id);
    if (!isPlainObject(patch)) throw new StoreError('BAD_INPUT', 'patch 必须是对象');
    for (const key of Object.keys(patch)) {
      if (!['name', 'note', 'style'].includes(key)) throw new StoreError('UNKNOWN_FIELD', `分组不支持字段：${key}`);
    }
    if ('name' in patch) {
      if (group.group_id === INBOX_ID) throw new StoreError('INBOX_PROTECTED', '收集箱不可改名', 409);
      group.name = requiredText(patch.name, 'name', 'BAD_NAME');
    }
    if ('note' in patch) group.note = optionalText(patch.note, 'note');
    // style 做部分合并：前端只传改动的键，没传的保持原值
    if ('style' in patch) group.style = { ...defaultGroupStyle(), ...group.style, ...readStylePatch(patch.style, GROUP_STYLE_KEYS) };
    touch('group:update');
    return cloneGroup(group);
  }

  /**
   * 删除分组：组内条目一律“软删除 + 搬到收集箱”，分组本身移出。
   *
   * 为什么不再拒绝非空分组（v0.9）：拒绝只会逼用户先逐条删、再删空组，中间状态更乱。
   * 现在的语义是：分组没了，但它装过的东西一件都不能凭空消失——
   * 未删除的标 `deleted_at`，已删除的保持原样，全部把 `group_id` 改成收集箱，
   * 于是它们立刻出现在回收站里，逐条撤销（或整组撤销）都能回到收集箱。
   * 不做归档、不做物理删除：这里只搬位置和打标记，数据行数一条不少。
   */
  function deleteGroup(id) {
    ensureLoaded();
    if (id === INBOX_ID) throw new StoreError('INBOX_PROTECTED', '收集箱不可删除', 409);
    const group = requireGroup(id);
    const members = data.tasks.filter((t) => t.group_id === id);
    const now = localISO(clock());

    const moved = members.map((task) => ({
      task_id: task.task_id,
      status: task.status,
      was_deleted: Boolean(task.deleted_at),
    }));

    if (members.length > 0) {
      let maxSort = data.tasks
        .filter((t) => t.group_id === INBOX_ID)
        .reduce((max, t) => Math.max(max, t.sort_index), 0);
      for (const task of members) {
        if (!task.deleted_at) task.deleted_at = now;
        task.group_id = INBOX_ID;
        task.sort_index = maxSort += 1;   // 先接在收集箱末尾，随后统一压实
      }
      // 收集箱的不变式仍然成立：未完成在前、已完成在后、回收站条目再往后
      renumberLiveLast(INBOX_ID);
      rotateArchives();                   // 回收站超过 30 条时，最旧的照旧进归档
    }

    data.groups = data.groups.filter((g) => g.group_id !== id);
    normalizeGroupSort();
    touch('group:delete');
    return { removed: id, group_name: group.name, moved: moved.length, tasks: moved };
  }

  function reorderGroups(ids) {
    ensureLoaded();
    if (!Array.isArray(ids)) throw new StoreError('BAD_ORDER', 'ids 必须是数组');
    const current = data.groups.map((g) => g.group_id);
    if (ids.length !== current.length) {
      throw new StoreError('BAD_ORDER', `分组顺序必须包含全部 ${current.length} 个分组`);
    }
    const valid = new Set(current);
    const seen = new Set();
    for (const id of ids) {
      if (!valid.has(id)) throw new StoreError('BAD_ORDER', `未知分组 ID：${String(id)}`);
      if (seen.has(id)) throw new StoreError('BAD_ORDER', `分组 ID 重复：${String(id)}`);
      seen.add(id);
    }
    const rank = new Map(ids.map((id, index) => [id, index]));
    for (const group of data.groups) group.sort_index = rank.get(group.group_id) + 1;
    data.groups.sort((a, b) => a.sort_index - b.sort_index);
    touch('group:reorder');
    return listGroups();
  }

  function listTasks(options = {}) {
    ensureLoaded();
    const groupId = options.group_id ?? options.groupId ?? null;
    const includeDeleted = options.include_deleted ?? options.includeDeleted ?? false;
    let rows = data.tasks;
    if (groupId !== null && groupId !== undefined) rows = rows.filter((t) => t.group_id === groupId);
    if (!includeDeleted) rows = rows.filter((t) => t.deleted_at === null);
    return rows.slice()
      .sort((a, b) => a.sort_index - b.sort_index)
      .map(cloneTask);
  }

  function getTask(id) {
    ensureLoaded();
    const task = data.tasks.find((t) => t.task_id === id);
    return task ? cloneTask(task) : null;
  }

  function createTask(input = {}) {
    ensureLoaded();
    if (!isPlainObject(input)) throw new StoreError('BAD_INPUT', '新建任务的参数必须是对象');
    for (const key of Object.keys(input)) {
      if (!['title', 'group_id', 'due_at', 'note', 'style'].includes(key)) {
        throw new StoreError('UNKNOWN_FIELD', `任务不支持字段：${key}`);
      }
    }
    const groupId = input.group_id ?? INBOX_ID;
    requireGroup(groupId);
    const title = requiredText(input.title, 'title', 'BAD_TITLE');
    const dueAt = normalizeDueAt(input.due_at ?? null);
    const note = optionalText(input.note, 'note');
    const style = { ...defaultTaskStyle(), ...readStylePatch(input.style ?? {}, TASK_STYLE_KEYS) };
    const now = clock();
    const maxSort = data.tasks
      .filter((t) => t.group_id === groupId)
      .reduce((max, t) => Math.max(max, t.sort_index), 0);

    const task = {
      task_id: nextId(now.getTime()),
      title,
      group_id: groupId,
      sort_index: maxSort + 1,
      status: 'normal',
      suspend_reason: null,
      due_at: dueAt,
      note,
      created_at: localISO(now),
      completed_at: null,
      deleted_at: null,
      style,
    };
    data.tasks.push(task);
    touch('task:create');
    return cloneTask(task);
  }

  function updateTask(id, patch = {}) {
    ensureLoaded();
    const task = requireTask(id);
    if (!isPlainObject(patch)) throw new StoreError('BAD_INPUT', 'patch 必须是对象');
    for (const key of Object.keys(patch)) {
      if (!['title', 'group_id', 'index', 'due_at', 'note', 'status', 'suspend_reason', 'style'].includes(key)) {
        throw new StoreError('UNKNOWN_FIELD', `任务不支持字段：${key}`);
      }
    }

    if ('title' in patch) task.title = requiredText(patch.title, 'title', 'BAD_TITLE');
    if ('due_at' in patch) task.due_at = normalizeDueAt(patch.due_at);
    if ('note' in patch) task.note = optionalText(patch.note, 'note');
    if ('style' in patch) task.style = { ...defaultTaskStyle(), ...task.style, ...readStylePatch(patch.style, TASK_STYLE_KEYS) };
    let statusChanged = false;
    if ('status' in patch || 'suspend_reason' in patch) {
      const status = 'status' in patch ? patch.status : task.status;
      statusChanged = applyStatus(task, status, 'suspend_reason' in patch ? patch.suspend_reason : undefined);
    }
    if ('group_id' in patch || 'index' in patch) {
      const targetId = 'group_id' in patch ? patch.group_id : task.group_id;
      relocateTask(task, targetId, patch.index);
    }
    // 变成完成 / 取消完成都要重排：未完成的在前、已完成的在尾部
    if (statusChanged) {
      renumberLiveLast(task.group_id);
      rotateArchives();          // 先归档（可能移出若干条），再广播快照
    }

    touch('task:update');
    return cloneTask(task);
  }

  function setStatus(id, status, reason) {
    ensureLoaded();
    const task = requireTask(id);
    const changed = applyStatus(task, status, reason);
    // 完成态变化要重排（见 liveOrderIds 的注释），还要检查是否该做长尾归档
    if (changed) {
      renumberLiveLast(task.group_id);
      rotateArchives();
    }
    touch('task:status');
    return cloneTask(task);
  }

  function suspendTask(id, reason) {
    return setStatus(id, 'suspended', reason);
  }

  function resumeTask(id) {
    return setStatus(id, 'normal');
  }

  function deleteTask(id) {
    ensureLoaded();
    const task = requireTask(id);
    if (!task.deleted_at) {
      task.deleted_at = localISO(clock());
      // 注意：这里故意不重排。软删除要保留它原来的序号当“占位”，
      // 撤销删除时才能回到原位（见测试「软删除不删除对象，撤销后位置不变」）。
      rotateArchives();                  // 回收站超过 30 条时，最旧的移进归档
      touch('task:delete');
    }
    return cloneTask(task);
  }

  function restoreTask(id) {
    ensureLoaded();
    const task = requireTask(id);
    if (task.deleted_at) {
      task.deleted_at = null;
      // 同样不重排：序号还留在原地，撤销就直接回到原位置
      touch('task:restore');
    }
    return cloneTask(task);
  }

  function moveTask(id, toGroupId, index) {
    ensureLoaded();
    const task = requireTask(id);
    relocateTask(task, toGroupId, index);
    touch('task:move');
    return cloneTask(task);
  }

  function reorderTasks(groupId, ids) {
    ensureLoaded();
    requireGroup(groupId);
    if (!Array.isArray(ids)) throw new StoreError('BAD_ORDER', '顺序列表必须是数组');
    const live = new Map(data.tasks.filter((t) => t.group_id === groupId && !t.deleted_at).map((t) => [t.task_id, t]));
    // 前端只排序“未完成的行”，完成态自己排在折叠区；这里兜底再分一次组，
    // 保证即使调用方把完成态混进来，落盘顺序仍然是 未完成 → 已完成。
    const activeIds = ids.filter((id) => live.get(id)?.status !== 'done');
    const doneIds = ids.filter((id) => live.get(id)?.status === 'done');
    resequenceGroup(groupId, [...activeIds, ...doneIds]);
    touch('task:reorder');
    return listTasks({ group_id: groupId });
  }

  /** 全量体检：返回问题列表（空数组 = 干净）。只读，不改数据。 */
  function validate() {
    ensureLoaded();
    const issues = [];
    const push = (level, code, message, ref = null) => issues.push({ level, code, message, ref });

    const groupIds = new Set();
    data.groups.forEach((group, index) => {
      if (!ID_FORMAT.test(group.group_id)) push('warn', 'BAD_ID', `分组 ID 格式可疑：${group.group_id}`, { group_id: group.group_id });
      if (groupIds.has(group.group_id)) push('error', 'DUPLICATE_GROUP_ID', `分组 ID 重复：${group.group_id}`, { group_id: group.group_id });
      groupIds.add(group.group_id);
      if (group.sort_index !== index + 1) push('error', 'GROUP_SORT', `分组 ${group.group_id} 的 sort_index=${group.sort_index}，应为 ${index + 1}`, { group_id: group.group_id });
      if (!group.name) push('error', 'EMPTY_GROUP_NAME', `分组 ${group.group_id} 名称为空`, { group_id: group.group_id });
      const gs = group.style;
      if (!isPlainObject(gs)) push('error', 'BAD_STYLE', `分组 ${group.group_id} 缺少 style 对象`, { group_id: group.group_id });
      else {
        if (gs.tone !== null && !(Number.isInteger(gs.tone) && gs.tone >= 1 && gs.tone <= TONE_COUNT)) {
          push('error', 'BAD_STYLE', `分组 ${group.group_id} 的 style.tone 非法：${String(gs.tone)}`, { group_id: group.group_id });
        }
        if (gs.accent !== null && !(typeof gs.accent === 'string' && HEX_COLOR.test(gs.accent))) {
          push('error', 'BAD_STYLE', `分组 ${group.group_id} 的 style.accent 非法：${String(gs.accent)}`, { group_id: group.group_id });
        }
        if (!(typeof gs.font_scale === 'number' && gs.font_scale >= FONT_SCALE_MIN && gs.font_scale <= FONT_SCALE_MAX)) {
          push('error', 'BAD_STYLE', `分组 ${group.group_id} 的 style.font_scale 非法：${String(gs.font_scale)}`, { group_id: group.group_id });
        }
        if (typeof gs.collapsed !== 'boolean') {
          push('error', 'BAD_STYLE', `分组 ${group.group_id} 的 style.collapsed 非布尔值`, { group_id: group.group_id });
        }
      }
    });
    if (!groupIds.has(INBOX_ID)) push('error', 'INBOX_MISSING', '缺少收集箱分组');
    const inbox = data.groups.find((g) => g.group_id === INBOX_ID);
    if (inbox && inbox.name !== '收集箱') push('error', 'INBOX_RENAMED', '收集箱名称被修改', { group_id: INBOX_ID });

    const taskIds = new Set();
    const sortSeen = new Map();
    for (const task of data.tasks) {
      if (taskIds.has(task.task_id)) push('error', 'DUPLICATE_TASK_ID', `任务 ID 重复：${task.task_id}`, { task_id: task.task_id });
      taskIds.add(task.task_id);
      if (!ID_FORMAT.test(task.task_id)) push('warn', 'BAD_ID', `任务 ID 格式可疑：${task.task_id}`, { task_id: task.task_id });
      if (!groupIds.has(task.group_id)) push('error', 'ORPHAN_TASK', `任务 ${task.task_id} 指向不存在的分组 ${task.group_id}`, { task_id: task.task_id });
      if (!task.title) push('error', 'EMPTY_TITLE', `任务 ${task.task_id} 标题为空`, { task_id: task.task_id });
      if (!STATUSES.includes(task.status)) push('error', 'BAD_STATUS', `任务 ${task.task_id} 状态非法：${String(task.status)}`, { task_id: task.task_id });

      const key = `${task.group_id}#${task.sort_index}`;
      if (sortSeen.has(key)) push('error', 'TASK_SORT', `同一组内序号重复：${key}`, { task_id: task.task_id });
      sortSeen.set(key, task.task_id);

      if (task.status === 'done' && !task.completed_at) push('error', 'STATUS_MISMATCH', `任务 ${task.task_id} 已完成但无 completed_at`, { task_id: task.task_id });
      if (task.status !== 'done' && task.completed_at) push('error', 'STATUS_MISMATCH', `任务 ${task.task_id} 非完成态却带 completed_at`, { task_id: task.task_id });
      if (task.status === 'suspended' && !task.suspend_reason) push('error', 'MISSING_REASON', `任务 ${task.task_id} 挂起但无原因`, { task_id: task.task_id });
      if (task.status !== 'suspended' && task.suspend_reason) push('error', 'MISSING_REASON', `任务 ${task.task_id} 非挂起态却带 suspend_reason`, { task_id: task.task_id });

      if (task.due_at !== null) {
        try { normalizeDueAt(task.due_at); } catch { push('error', 'BAD_DATE', `任务 ${task.task_id} 的 due_at 非法：${task.due_at}`, { task_id: task.task_id }); }
      }
      for (const field of ['note', 'suspend_reason']) {
        if (task[field] !== null && typeof task[field] !== 'string') push('error', 'BAD_INPUT', `任务 ${task.task_id} 的 ${field} 不是字符串或 null`, { task_id: task.task_id });
      }
      const ts = task.style;
      if (!isPlainObject(ts)) push('error', 'BAD_STYLE', `任务 ${task.task_id} 缺少 style 对象`, { task_id: task.task_id });
      else {
        if (ts.tone !== null && !(Number.isInteger(ts.tone) && ts.tone >= 1 && ts.tone <= TONE_COUNT)) {
          push('error', 'BAD_STYLE', `任务 ${task.task_id} 的 style.tone 非法：${String(ts.tone)}`, { task_id: task.task_id });
        }
        if (!(typeof ts.font_scale === 'number' && ts.font_scale >= FONT_SCALE_MIN && ts.font_scale <= FONT_SCALE_MAX)) {
          push('error', 'BAD_STYLE', `任务 ${task.task_id} 的 style.font_scale 非法：${String(ts.font_scale)}`, { task_id: task.task_id });
        }
        if (typeof ts.pin !== 'boolean') {
          push('error', 'BAD_STYLE', `任务 ${task.task_id} 的 style.pin 非布尔值`, { task_id: task.task_id });
        }
      }
    }

    return issues;
  }

  /**
   * 灾难恢复：用外部快照整体替换内存数据。
   * 顺序很重要：先 normalize（可能因 schema 过新而抛错，此时不动任何数据），
   * 再备份当前文件，最后替换 + 落盘。
   * 返回 { backup, warnings, stats }，backup 是恢复前本地数据的文件名。
   */
  function replaceAll(raw) {
    ensureLoaded();
    const warnings = [];
    const normalized = normalizeLoaded(raw, warnings);

    const backup = `${filePath}.before-restore-${Date.now()}.json`;
    try {
      if (fs.existsSync(filePath)) fs.copyFileSync(filePath, backup);
    } catch { /* 备份失败不应阻断恢复，但要能继续 */ }

    data.schema_version = normalized.schema_version;
    data.groups = normalized.groups;
    data.tasks = normalized.tasks;
    runtime.warnings = warnings;
    // 恢复进来的数据也要满足“完成态在尾部”，但不再做长尾归档——
    // 灾难恢复时不该顺手把刚恢复的东西又移出去。
    for (const group of data.groups) if (needsDoneLast(group.group_id)) renumberLiveLast(group.group_id);

    touch('restore');
    flush();

    log.warn('整体替换本地数据（灾难恢复）', {
      backup: path.basename(backup),
      tasks: data.tasks.length,
      alive: data.tasks.filter((t) => !t.deleted_at).length,
    });

    return {
      backup: path.basename(backup),
      warnings: warnings.map((w) => ({ ...w })),
      stats: {
        groups: data.groups.length,
        tasks: data.tasks.length,
        alive: data.tasks.filter((t) => !t.deleted_at).length,
      },
    };
  }

  function close() {
    if (runtime.timer) { clearTimeout(runtime.timer); runtime.timer = null; }
    flush();
    listeners.clear();
  }

  const store = {
    file: filePath,
    load: () => load(),
    snapshot,
    flush,
    close,
    warnings: () => runtime.warnings.map((w) => ({ ...w })),
    stats: () => ({
      groups: data.groups.length,
      tasks: data.tasks.length,
      alive: data.tasks.filter((t) => !t.deleted_at).length,
      dirty: runtime.dirty,
      lastSaveAt: runtime.lastSaveAt,
    }),
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },

    listGroups,
    getGroup,
    createGroup,
    updateGroup,
    deleteGroup,
    reorderGroups,

    listTasks,
    getTask,
    createTask,
    updateTask,
    setStatus,
    suspendTask,
    resumeTask,
    deleteTask,
    restoreTask,
    moveTask,
    reorderTasks,

    validate,
    replaceAll,

    // 归档（只读视图）：主文件只留最近各 30 条，其余在这里
    archiveStats: () => (archive ? archive.stats() : null),
    archiveRecords: (limit, reason) => (archive ? archive.records(limit, reason) : []),
    archiveFile: archive ? archive.file : null,
  };

  load();
  return store;
}
