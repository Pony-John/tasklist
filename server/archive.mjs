/**
 * 归档文件（data/archive.json）：主数据之外的“长尾”
 *
 * 为什么单独一个文件：
 *   tasks.json 是“正在用的东西”，必须小而快，每次落盘都是整份重写。
 *   被删掉的、很久以前完成的条目，留着只会让主文件越来越大、每次写盘越来越慢，
 *   而且它们再也不参与拖拽、排序、计数。所以主文件只保留最近各 30 条，
 *   溢出的部分挪到这里，一次写、几乎不再改，可以无限累积。
 *
 * 结构（append-only，永远不会改动已写入的记录）：
 *   {
 *     "schema_version": 1,
 *     "created_at": "2026-12-10T16:20:00",
 *     "updated_at": "2026-12-10T16:20:00",
 *     "records": [
 *       {
 *         "reason": "deleted" | "completed",
 *         "archived_at": "2026-12-10T16:20:00",   // 被移出的时刻
 *         "source_at": "2026-11-20T09:00:00",     // 删除时刻 / 完成时刻
 *         "group_name": "工作 · 文件流转",          // 快照，分组以后被删也能读懂
 *         "task": { ...原样保留的 task 对象... }
 *       }
 *     ]
 *   }
 *
 * 可靠性：写入用“临时文件 + rename”，与主数据同一套做法；
 * 文件坏了不静默丢弃，改名成 .corrupt-<时间> 留档，然后从空归档继续。
 */

import fs from 'node:fs';
import path from 'node:path';
import { NULL_LOGGER } from './log.mjs';

export const ARCHIVE_SCHEMA_VERSION = 1;

const pad2 = (n) => String(n).padStart(2, '0');

export function localISO(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
    + `T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function emptyArchive(now) {
  const stamp = localISO(now);
  return { schema_version: ARCHIVE_SCHEMA_VERSION, created_at: stamp, updated_at: stamp, records: [] };
}

/**
 * @param {object} options
 * @param {string} options.file   归档文件路径
 * @param {()=>Date} [options.clock]
 * @param {object} [options.log]
 */
export function createArchive(options = {}) {
  if (!options || typeof options.file !== 'string' || options.file.trim() === '') {
    throw new Error('createArchive 必须提供 file 路径');
  }
  const filePath = path.resolve(options.file);
  const clock = typeof options.clock === 'function' ? options.clock : () => new Date();
  const log = options.log ?? NULL_LOGGER;

  let state = null;

  function load() {
    if (state) return state;
    if (!fs.existsSync(filePath)) {
      state = emptyArchive(clock());
      return state;
    }

    let text = '';
    try {
      text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    } catch (error) {
      log.error('归档文件读取失败，本次按空归档继续', { message: error.message, file: path.basename(filePath) });
      state = emptyArchive(clock());
      return state;
    }

    if (text.trim() === '') {
      state = emptyArchive(clock());
      return state;
    }

    try {
      const raw = JSON.parse(text);
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.records)) throw new Error('结构不对');
      state = {
        schema_version: ARCHIVE_SCHEMA_VERSION,
        created_at: typeof raw.created_at === 'string' ? raw.created_at : localISO(clock()),
        updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : localISO(clock()),
        records: raw.records.filter((item) => item && typeof item === 'object'),
      };
      return state;
    } catch {
      const backup = `${filePath}.corrupt-${Date.now()}`;
      try { fs.copyFileSync(filePath, backup); } catch { /* 留档失败也不阻断 */ }
      log.error('归档文件无法解析，已改名留档，本次按空归档继续', { backup: path.basename(backup) });
      state = emptyArchive(clock());
      return state;
    }
  }

  function serialize() {
    return `${JSON.stringify(state, null, 2)}\n`;
  }

  function write() {
    const payload = serialize();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, payload, 'utf8');
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      // Windows 偶发占用：退化为直接覆盖
      fs.writeFileSync(filePath, payload, 'utf8');
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
    if (log.isEnabled('debug')) {
      log.debug('归档落盘', { file: path.basename(filePath), records: state.records.length, bytes: Buffer.byteLength(payload, 'utf8') });
    }
  }

  /** 追加一批被移出主数据的任务。先落盘，调用方再删内存，顺序不能反。 */
  function append(items) {
    if (!Array.isArray(items) || items.length === 0) return { appended: 0 };
    const doc = load();
    const stamp = localISO(clock());
    for (const item of items) {
      doc.records.push({
        reason: item.reason === 'completed' ? 'completed' : 'deleted',
        archived_at: stamp,
        source_at: typeof item.source_at === 'string' ? item.source_at : null,
        group_name: typeof item.group_name === 'string' ? item.group_name : null,
        task: item.task ?? null,
      });
    }
    doc.updated_at = stamp;
    write();
    log.info('归档追加', { appended: items.length, total: doc.records.length, file: path.basename(filePath) });
    return { appended: items.length, total: doc.records.length };
  }

  /** 上传用的完整文本（与磁盘内容一致） */
  function text() {
    load();
    return serialize();
  }

  function stats() {
    const doc = load();
    return {
      file: path.basename(filePath),
      records: doc.records.length,
      updated_at: doc.updated_at,
      bytes: fs.existsSync(filePath) ? fs.statSync(filePath).size : 0,
    };
  }

  /** 最近的 N 条（新的在前），只读，给接口自检用 */
  function records(limit = 50, reason = null) {
    const doc = load();
    let rows = doc.records.slice().reverse();
    if (reason === 'deleted' || reason === 'completed') rows = rows.filter((item) => item.reason === reason);
    const n = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 2000) : 50;
    return rows.slice(0, n).map((item) => ({ ...item }));
  }

  function exists() {
    return fs.existsSync(filePath);
  }

  return { file: filePath, load, append, text, stats, records, exists };
}
