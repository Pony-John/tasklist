/**
 * 配置加载（唯一入口）
 *
 * 优先级：命令行 > 环境变量 > config.local.json > 内置默认值
 *
 * config.local.json 含坚果云凭据，已写进 .gitignore，绝不进版本库。
 * 仓库里只保留 config.example.json 模板。
 *
 * 用法：
 *   const config = loadConfig({ root: 'D:/proj' });
 *   config.server / config.sync / config.warnings
 */

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_SYNC = Object.freeze({
  enabled: false,
  url: 'https://dav.jianguoyun.com/dav',
  username: '',
  password: '',
  remoteRoot: 'task-backup',
  hourlyFrom: 6,
  hourlyTo: 23,
  keepDays: 7,
  modKeep: 100,
  debounceMs: 2000,
  timeoutMs: 20000,
  pushOnExit: true,
});

export const DEFAULT_LOG = Object.freeze({
  level: 'info',
  dir: 'data/logs',
  file: 'server',
  keepDays: 14,
  console: true,
});

export const DEFAULT_SERVER = Object.freeze({
  host: '127.0.0.1',
  port: 8787,
  dataFile: 'data/tasks.json',
  archiveFile: 'data/archive.json',
  syncStateFile: 'data/sync-state.json',
  lockFile: 'data/server.lock',
  singleInstance: true,
  lockStaleMs: 30000,
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 读取 --name value 或 --name=value */
function readFlag(argv, name) {
  const withEq = argv.find((item) => item.startsWith(`--${name}=`));
  if (withEq) return withEq.slice(name.length + 3);
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

function readBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  return fallback;
}

function readInt(value, min, max, fallback, field, warnings) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    warnings.push(`${field}=${String(value)} 不合法（应为 ${min}..${max} 的整数），已使用默认 ${fallback}`);
    return fallback;
  }
  return num;
}

function readText(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed === '' ? fallback : trimmed;
}

/** 只读地尝试读取一个 JSON 配置文件；损坏时给出警告但不阻断启动 */
function readConfigFile(file, warnings) {
  if (!fs.existsSync(file)) return null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    warnings.push(`无法读取 ${path.basename(file)}：${error.message}`);
    return null;
  }
  if (text.trim() === '') return null;
  try {
    const parsed = JSON.parse(text);
    if (!isPlainObject(parsed)) {
      warnings.push(`${path.basename(file)} 根节点不是对象，已忽略`);
      return null;
    }
    return parsed;
  } catch (error) {
    warnings.push(`${path.basename(file)} 不是合法 JSON（${error.message}），已忽略并继续使用默认配置`);
    return null;
  }
}

/** 用户名脱敏：保留前 2 位与 @ 后缀 */
export function maskUsername(username) {
  if (!username) return '';
  const at = username.indexOf('@');
  if (at > 0) {
    const local = username.slice(0, at);
    const head = local.slice(0, Math.min(2, local.length));
    return `${head}***${username.slice(at)}`;
  }
  if (username.length <= 3) return '***';
  return `${username.slice(0, 2)}***${username.slice(-1)}`;
}

/**
 * 加载配置。
 * @param {object} options
 * @param {string} options.root 项目根目录（用于解析相对路径）
 * @param {string[]} [options.argv]
 * @param {Record<string, string|undefined>} [options.env]
 */
export function loadConfig(options = {}) {
  const root = path.resolve(options.root ?? process.cwd());
  const argv = Array.isArray(options.argv) ? options.argv : process.argv.slice(2);
  const env = options.env ?? process.env;
  const warnings = [];

  const configFile = path.resolve(root, readFlag(argv, 'config') ?? 'config.local.json');
  const fileConfig = readConfigFile(configFile, warnings) ?? {};

  // ---- server ----
  const fileServer = isPlainObject(fileConfig.server) ? fileConfig.server : {};
  const server = {
    host: readFlag(argv, 'host')
      ?? readText(env.TASK_HOST, undefined)
      ?? readText(fileServer.host, DEFAULT_SERVER.host),
    port: readInt(
      readFlag(argv, 'port') ?? env.TASK_PORT ?? fileServer.port,
      1, 65535, DEFAULT_SERVER.port, 'server.port', warnings,
    ),
    dataFile: readFlag(argv, 'data')
      ?? readText(env.TASK_DATA, undefined)
      ?? readText(fileServer.dataFile, DEFAULT_SERVER.dataFile),
    archiveFile: readText(fileServer.archiveFile, DEFAULT_SERVER.archiveFile),
    syncStateFile: readText(fileServer.syncStateFile, DEFAULT_SERVER.syncStateFile),
    lockFile: readText(fileServer.lockFile, DEFAULT_SERVER.lockFile),
    singleInstance: readBool(fileServer.singleInstance, DEFAULT_SERVER.singleInstance),
    lockStaleMs: readInt(fileServer.lockStaleMs, 5000, 600000, DEFAULT_SERVER.lockStaleMs, 'server.lockStaleMs', warnings),
  };

  // ---- sync ----
  const fileSync = isPlainObject(fileConfig.sync) ? fileConfig.sync : {};
  const sync = {
    enabled: readBool(
      readFlag(argv, 'sync') ?? env.TASK_SYNC ?? fileSync.enabled,
      DEFAULT_SYNC.enabled,
    ),
    url: readText(env.WEBDAV_URL, undefined) ?? readText(fileSync.url, DEFAULT_SYNC.url),
    username: readText(env.WEBDAV_USER, undefined) ?? readText(fileSync.username, DEFAULT_SYNC.username),
    password: readText(env.WEBDAV_PASS, undefined) ?? readText(fileSync.password, DEFAULT_SYNC.password),
    remoteRoot: readText(
      readFlag(argv, 'remote-root') ?? env.WEBDAV_ROOT ?? fileSync.remoteRoot,
      DEFAULT_SYNC.remoteRoot,
    ),
    hourlyFrom: readInt(fileSync.hourlyFrom, 0, 23, DEFAULT_SYNC.hourlyFrom, 'sync.hourlyFrom', warnings),
    hourlyTo: readInt(fileSync.hourlyTo, 0, 23, DEFAULT_SYNC.hourlyTo, 'sync.hourlyTo', warnings),
    keepDays: readInt(fileSync.keepDays, 1, 60, DEFAULT_SYNC.keepDays, 'sync.keepDays', warnings),
    modKeep: readInt(fileSync.modKeep, 10, 1000, DEFAULT_SYNC.modKeep, 'sync.modKeep', warnings),
    debounceMs: readInt(fileSync.debounceMs, 200, 60000, DEFAULT_SYNC.debounceMs, 'sync.debounceMs', warnings),
    timeoutMs: readInt(fileSync.timeoutMs, 2000, 120000, DEFAULT_SYNC.timeoutMs, 'sync.timeoutMs', warnings),
    pushOnExit: readBool(fileSync.pushOnExit, DEFAULT_SYNC.pushOnExit),
  };

  // 远程目录不能带 .. 或绝对路径
  if (sync.remoteRoot.includes('..') || sync.remoteRoot.startsWith('/')) {
    warnings.push(`sync.remoteRoot=${sync.remoteRoot} 必须是相对目录名（不允许 / 开头或包含 ..），已重置为 ${DEFAULT_SYNC.remoteRoot}`);
    sync.remoteRoot = DEFAULT_SYNC.remoteRoot;
  }

  // 窗口与凭据校验：缺凭据则自动降级为"只本地运行"，不让服务启动失败
  if (sync.hourlyFrom > sync.hourlyTo) {
    warnings.push(`sync.hourlyFrom(${sync.hourlyFrom}) 大于 hourlyTo(${sync.hourlyTo})，已交换`);
    [sync.hourlyFrom, sync.hourlyTo] = [sync.hourlyTo, sync.hourlyFrom];
  }
  if (sync.enabled) {
    if (!/^https?:\/\//i.test(sync.url)) {
      warnings.push(`sync.url=${sync.url} 不是合法地址，已关闭云端同步`);
      sync.enabled = false;
    } else if (!sync.username || !sync.password) {
      warnings.push('缺少坚果云用户名或应用密码，已关闭云端同步（仅本地运行）。请检查 config.local.json 或环境变量');
      sync.enabled = false;
    }
  }

  // ---- log ----
  const fileLog = isPlainObject(fileConfig.log) ? fileConfig.log : {};
  const rawLevel = readText(
    readFlag(argv, 'log') ?? env.TASK_LOG_LEVEL ?? fileLog.level,
    DEFAULT_LOG.level,
  ).toLowerCase();
  const level = Object.keys({ debug: 1, info: 1, warn: 1, error: 1, silent: 1 }).includes(rawLevel)
    ? rawLevel
    : DEFAULT_LOG.level;
  if (rawLevel !== level) {
    warnings.push(`log.level=${rawLevel} 不在 debug/info/warn/error/silent 之内，已使用默认 ${DEFAULT_LOG.level}`);
  }
  const log = {
    level,
    dir: readText(fileLog.dir, DEFAULT_LOG.dir),
    file: readText(fileLog.file, DEFAULT_LOG.file),
    keepDays: readInt(fileLog.keepDays, 0, 365, DEFAULT_LOG.keepDays, 'log.keepDays', warnings),
    console: readBool(fileLog.console, DEFAULT_LOG.console),
  };

  const resolved = {
    root,
    configFile,
    server: {
      ...server,
      dataFile: path.resolve(root, server.dataFile),
      archiveFile: path.resolve(root, server.archiveFile),
      syncStateFile: path.resolve(root, server.syncStateFile),
      lockFile: path.resolve(root, server.lockFile),
    },
    sync: { ...sync, stateFile: path.resolve(root, server.syncStateFile) },
    log: { ...log, dir: path.resolve(root, log.dir) },
    warnings,
  };

  return resolved;
}

/** 可安全写进日志/接口的配置摘要（不含密码） */
export function describeConfig(config) {
  const { sync, server, log } = config;
  return {
    server: { host: server.host, port: server.port, dataFile: server.dataFile, archiveFile: server.archiveFile, lockFile: server.lockFile },
    log: { level: log.level, dir: log.dir, keepDays: log.keepDays, console: log.console },
    sync: {
      enabled: sync.enabled,
      url: sync.url,
      username: maskUsername(sync.username),
      hasPassword: Boolean(sync.password),
      remoteRoot: sync.remoteRoot,
      window: `${sync.hourlyFrom}:00-${sync.hourlyTo}:00`,
      keepDays: sync.keepDays,
      modKeep: sync.modKeep,
      debounceMs: sync.debounceMs,
      timeoutMs: sync.timeoutMs,
      pushOnExit: sync.pushOnExit,
    },
  };
}
