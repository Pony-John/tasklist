/**
 * 分级日志（与业务解耦，可替换）
 *
 * 设计目标：
 * 1) 模块只依赖一个 logger 对象（debug/info/warn/error/child），不关心落地方式；
 * 2) 落地方式可叠加（console + 文件），将来加远端/HTTP 只需要 addSink 注册一个函数；
 * 3) 默认 info 级，debug 关闭 —— 热路径先做一次数字比较就返回，不产生 IO；
 * 4) 文件写走 createWriteStream 追加，不阻塞事件循环；流写失败自动降级为只 console；
 * 5) 密码/token 一类字段自动打码，日志里永不出现凭据原文。
 *
 * 用法：
 *   import { createLogger, NULL_LOGGER } from './log.mjs';
 *   const log = createLogger({ level: 'info', dir: 'data/logs' });
 *   const db = log.child('store');
 *   db.debug('落盘完成', { bytes: 9724, ms: 3 });
 *   db.error('写入失败', { error });
 *
 * 输出示例：
 *   2026-12-09 15:30:12.345 INFO  [sync] 推送成功 reason=hour ms=1997 sha=6b51fafa
 */

import fs from 'node:fs';
import path from 'node:path';

export const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 99 });
const LABELS = { 10: 'DEBUG', 20: 'INFO ', 30: 'WARN ', 40: 'ERROR' };

/** 这些键的值一律打码，避免凭据随日志落盘 */
const SENSITIVE_KEY = /^(password|passwd|pwd|token|secret|authorization|cookie|apppassword|credential)$/i;

const MAX_VALUE_LEN = 200;

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

/** 本地时间戳：2026-12-09 15:30:12.345 */
export function stampOf(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** 文件名用的日期：20261209 */
export function dayOf(date) {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

function formatValue(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (value instanceof Error) {
    return `${value.name ?? 'Error'}:${value.message ?? ''}${value.code ? `(${value.code})` : ''}`;
  }
  if (typeof value === 'string') {
    if (value === '') return '""';
    return /[\s"'=]/.test(value) ? JSON.stringify(value) : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (value instanceof Date) return value.toISOString();
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > MAX_VALUE_LEN ? `${text.slice(0, MAX_VALUE_LEN)}…` : text;
  } catch {
    return '[unserializable]';
  }
}

function formatData(data) {
  if (data === null || data === undefined) return '';
  if (typeof data !== 'object' || data instanceof Error || data instanceof Date) {
    return ` ${formatValue(data)}`;
  }
  const parts = [];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (SENSITIVE_KEY.test(key)) {
      parts.push(`${key}=***`);
      continue;
    }
    parts.push(`${key}=${formatValue(value)}`);
  }
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

/** 空实现：调用方不传 log 时用它兜底，省掉所有 if */
export const NULL_LOGGER = Object.freeze({
  level: 'silent',
  isEnabled: () => false,
  debug() {}, info() {}, warn() {}, error() {},
  child() { return NULL_LOGGER; },
  addSink() { return () => {}; },
  flush: async () => {},
  close() {},
  file: () => null,
});

/**
 * @param {object} [options]
 * @param {'debug'|'info'|'warn'|'error'|'silent'} [options.level] 阈值
 * @param {string} [options.dir] 日志目录；不传则只打 console
 * @param {string} [options.file] 文件前缀，默认 server
 * @param {number} [options.keepDays] 保留天数，默认 14；0 表示不清理
 * @param {boolean} [options.console] 是否也打 console，默认 true
 * @param {()=>Date} [options.now] 时钟，测试可注入
 */
export function createLogger(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const levelName = String(options.level ?? 'info').toLowerCase();
  const threshold = { level: LEVELS[levelName] ?? LEVELS.info };
  const keepDays = Number.isInteger(options.keepDays) ? options.keepDays : 14;
  const dir = options.dir ? path.resolve(options.dir) : null;
  const baseName = options.file ?? 'server';

  let stream = null;
  let streamDay = null;
  let closed = false;

  // ---------------------------------------------------------------- 文件落地

  function openStream(day) {
    if (!dir) return null;
    if (stream && streamDay === day) return stream;
    if (stream) {
      try { stream.end(); } catch { /* 旧的写失败不影响新的 */ }
      stream = null;
      streamDay = null;
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `${baseName}-${day}.log`);
      const next = fs.createWriteStream(target, { flags: 'a' });
      next.on('error', () => {
        // 磁盘满 / 文件被占用：降级为只 console，业务不受影响
        if (stream === next) { stream = null; streamDay = null; }
      });
      stream = next;
      streamDay = day;
      return next;
    } catch {
      return null;
    }
  }

  function cleanupOldFiles() {
    if (!dir || keepDays <= 0) return;
    try {
      const cutoff = dayOf(new Date(now().getTime() - keepDays * 24 * 60 * 60 * 1000));
      for (const name of fs.readdirSync(dir)) {
        const match = /-(\d{8})\.log$/.exec(name);
        if (!match) continue;
        if (match[1] < cutoff) {
          try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* 删不掉就留着 */ }
        }
      }
    } catch { /* 目录不可读就跳过 */ }
  }

  cleanupOldFiles();

  const fileSink = (line) => {
    if (closed || !dir) return;
    const target = openStream(dayOf(now()));
    if (!target) return;
    try { target.write(line); } catch { /* 写失败不抛出 */ }
  };

  const consoleSink = (line) => {
    if (closed) return;
    process.stdout.write(line);
  };

  const sinks = [];
  if (options.console !== false) sinks.push(consoleSink);
  if (dir) sinks.push(fileSink);

  // ---------------------------------------------------------------- 核心

  function emit(levelNum, scope, message, data) {
    if (closed || levelNum < threshold.level) return;
    const date = now();
    const head = `${stampOf(date)} ${LABELS[levelNum]} ${scope ? `[${scope}] ` : ''}`;
    const line = `${head}${message}${formatData(data)}\n`;
    for (const sink of sinks) {
      try { sink(line); } catch { /* 单个 sink 出错不影响其他 */ }
    }
  }

  function makeFacade(scope) {
    function child(sub) {
      return makeFacade(scope ? `${scope}/${sub}` : sub);
    }

    return {
      get level() { return Object.keys(LEVELS).find((key) => LEVELS[key] === threshold.level) ?? 'custom'; },
      isEnabled: (name) => (LEVELS[name] ?? LEVELS.silent) >= threshold.level,
      debug: (message, data) => emit(LEVELS.debug, scope, message, data),
      info: (message, data) => emit(LEVELS.info, scope, message, data),
      warn: (message, data) => emit(LEVELS.warn, scope, message, data),
      error: (message, data) => emit(LEVELS.error, scope, message, data),
      child,
      setLevel(name) {
        const next = LEVELS[String(name).toLowerCase()];
        if (next !== undefined) threshold.level = next;
        return threshold.level;
      },
      addSink(sink) {
        if (typeof sink !== 'function') return () => {};
        sinks.push(sink);
        return () => {
          const index = sinks.indexOf(sink);
          if (index >= 0) sinks.splice(index, 1);
        };
      },
      // 按"今天该写哪个文件"算，而不是"流有没有真的打开"：
      // 调用方常在第一条日志写好之前就查这个路径（启动横幅），那时流可能还没建。
      file: () => (dir ? path.join(dir, `${baseName}-${dayOf(now())}.log`) : null),
      async flush() {
        if (!stream) return;
        const current = stream;
        await new Promise((resolve) => {
          try { current.end(() => resolve()); } catch { resolve(); }
        });
        if (stream === current) { stream = null; streamDay = null; }
      },
      close() {
        closed = true;
        if (stream) { try { stream.end(); } catch { /* ignore */ } stream = null; }
      },
    };
  }

  return makeFacade('');
}
