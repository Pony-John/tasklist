/**
 * 极简任务清单 · 后端入口
 *
 *   node server/index.mjs                              # 默认 127.0.0.1:8787，数据 data/tasks.json
 *   node server/index.mjs --port 9000                  # 换端口
 *   node server/index.mjs --data D:\foo.json           # 换数据文件
 *   node server/index.mjs --sync 0                     # 临时关闭云端备份
 *   node server/index.mjs --sync 1                     # 强制开启云端备份
 *   node server/index.mjs --log debug                  # 临时把日志开到最详细
 *   node server/index.mjs --config D:\my-config.json   # 换配置文件
 *
 * 启动顺序（不要调换）：
 *   建日志 → 读配置 → 取得实例锁 → 打开数据文件 → 启动同步 → 监听端口
 * 锁必须在打开数据文件之前，否则两个进程已经同时改了内存才发现，就晚了。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from './log.mjs';
import { createStore } from './store.mjs';
import { createArchive } from './archive.mjs';
import { createServer } from './api.mjs';
import { serveStatic } from './static.mjs';
import { loadConfig, describeConfig } from './config.mjs';
import { acquireLock, LockError } from './lock.mjs';
import { createWebDAVClient } from './webdav.mjs';
import { createSync } from './sync.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const config = loadConfig({ root, argv: process.argv.slice(2) });
const { server: serverCfg, sync: syncCfg } = config;

// ---------------------------------------------------------------- 0. 日志

const log = createLogger({
  level: config.log.level,
  dir: config.log.dir,
  file: config.log.file,
  keepDays: config.log.keepDays,
  console: config.log.console,
});
const boot = log.child('boot');

boot.info('启动', { pid: process.pid, node: process.version, root, level: config.log.level, file: log.file() });

for (const warning of config.warnings) {
  boot.warn('配置提示', { message: warning });
}

// ---------------------------------------------------------------- 1. 实例锁

let lock = null;
if (serverCfg.singleInstance) {
  try {
    lock = acquireLock({
      lockPath: serverCfg.lockFile,
      staleMs: serverCfg.lockStaleMs,
      log: log.child('lock'),
    });
  } catch (error) {
    if (error instanceof LockError) {
      boot.error('启动被拒绝：实例锁被占用', {
        pid: error.info?.pid ?? null,
        startedAt: error.info?.started_at ?? null,
        heartbeat: error.info?.heartbeat_at ?? null,
        code: error.code,
      });
      console.error('');
      console.error(`启动被拒绝：${error.message}`);
      if (error.info) {
        console.error(`  占用者 pid=${error.info.pid}，启动于 ${error.info.started_at ?? '?'}，心跳 ${error.info.heartbeat_at ?? '?'}`);
      }
      console.error('如果确认没有其他实例在运行，删除下面这个文件后重试：');
      console.error(`  ${serverCfg.lockFile}`);
      console.error('');
      await log.flush();
      process.exit(1);
    }
    throw error;
  }
}

// ---------------------------------------------------------------- 2. 数据层

let store;
let archive = null;
try {
  archive = createArchive({ file: serverCfg.archiveFile, log: log.child('archive') });
  store = createStore({ file: serverCfg.dataFile, log: log.child('store'), archive });
} catch (error) {
  boot.error('数据文件无法读取', { code: error.code ?? null, message: error.message });
  if (lock) lock.release();
  console.error(`数据文件无法读取：${error.code ?? ''} ${error.message}`);
  await log.flush();
  process.exit(1);
}

for (const warning of store.warnings()) {
  const tag = warning.level === 'error' ? 'error' : 'warn';
  boot[tag](`数据修复 ${warning.code}`, { message: warning.message, ref: warning.ref });
}

// ---------------------------------------------------------------- 3. 云端同步

let sync = null;
if (syncCfg.enabled) {
  const client = createWebDAVClient({
    url: syncCfg.url,
    username: syncCfg.username,
    password: syncCfg.password,
    timeoutMs: syncCfg.timeoutMs,
    log: log.child('webdav'),
  });
  sync = createSync({
    store,
    config: syncCfg,
    client,
    stateFile: syncCfg.stateFile,
    log: log.child('sync'),
    archive,
  });
  sync.start();
}

// ---------------------------------------------------------------- 4. HTTP

const webDir = path.resolve(root, 'web');
const hasWeb = fs.existsSync(path.join(webDir, 'index.html'));

if (!hasWeb) {
  // 界面文件不在：/ 会 404，但 /api 一切正常，这种"半边活"的故障最难猜。
  // 直接在启动时就喊出来，并让静态兜底返回一句人话，而不是裸的 NO_ROUTE。
  boot.error('界面文件缺失', { web: webDir });
  console.error(`界面文件缺失：${path.join(webDir, 'index.html')}`);
  console.error('多半是安装包没解全，或程序目录被移动/删掉了一部分。重新解压安装包即可，数据不受影响。');
}

function serveMissingWeb(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname.startsWith('/api')) return false;
  const body = Buffer.from(`界面文件缺失\n\n应是：${path.join(webDir, 'index.html')}\n程序目录：${root}\n\n重新解压安装包后执行：tasklist stop && tasklist open\n数据仍在 ~/.tasklist，不受影响。\n`, 'utf8');
  res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  if (req.method === 'HEAD') res.end(); else res.end(body);
  return true;
}

const server = createServer(store, {
  fallback: hasWeb ? serveStatic(webDir) : serveMissingWeb,
  web: hasWeb,
  sync,
  log,
});

server.listen(serverCfg.port, serverCfg.host, () => {
  const stats = store.stats();
  const brief = describeConfig(config);

  boot.info('服务已就绪', {
    url: `http://${serverCfg.host}:${serverCfg.port}/`,
    api: `http://${serverCfg.host}:${serverCfg.port}/api/health`,
    data: store.file,
    groups: stats.groups,
    tasks: stats.tasks,
    alive: stats.alive,
    lock: serverCfg.singleInstance ? serverCfg.lockFile : null,
    web: hasWeb ? webDir : 'MISSING',
    app: root,
    sync: syncCfg.enabled ? `${brief.sync.url} ${brief.sync.remoteRoot}` : 'off',
  });

  console.log('');
  console.log('极简任务清单 · 服务已启动');
  console.log(`  数据文件  ${store.file}`);
  const arch = store.archiveStats();
  if (arch) console.log(`  归档文件  ${store.archiveFile}（${arch.records} 条历史，主文件只留最近各 30 条）`);
  console.log(`  接口地址  http://${serverCfg.host}:${serverCfg.port}/api/health`);
  if (hasWeb) console.log(`  页面地址  http://${serverCfg.host}:${serverCfg.port}/`);
  console.log(`  当前数据  ${stats.groups} 个分组 / ${stats.tasks} 个任务（未删除 ${stats.alive}）`);
  console.log(`  实例锁    ${serverCfg.singleInstance ? serverCfg.lockFile : '已关闭'}`);
  if (syncCfg.enabled) {
    console.log(`  云端备份  ${brief.sync.url} · ${brief.sync.remoteRoot} · ${brief.sync.window} · 保留 ${brief.sync.keepDays} 天 / ${brief.sync.modKeep} 份 + 归档每天 1 份`);
  } else {
    console.log('  云端备份  已关闭（仅本地运行）');
  }
  console.log(`  日志      ${brief.log.level} → ${log.file() ?? '（仅控制台）'}`);
  console.log('');
});

// ---------------------------------------------------------------- 5. 收尾

let closing = false;

async function shutdown(signal) {
  if (closing) return;
  closing = true;
  boot.info('开始收尾', { signal });

  try {
    if (sync) await sync.stop({ finalPush: syncCfg.pushOnExit });
  } catch (error) {
    boot.error('停止同步时出错（忽略）', { message: error.message });
  }
  try { server.close(); } catch { /* 已关闭 */ }
  try { store.close(); } catch { /* 已关闭 */ }
  if (lock) lock.release();

  boot.info('已退出', { signal });
  await log.flush();
  log.close();
  process.exit(0);
}

process.on('SIGINT', () => { void shutdown('SIGINT'); });
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('beforeExit', () => {
  if (closing) return;
  try { store.flush(); } catch { /* ignore */ }
  if (lock) lock.release();
  void log.flush();
});

// 一次推送失败/一个坏 Promise 不应该把整个服务带走
process.on('unhandledRejection', (reason) => {
  log.error('未处理的 Promise 拒绝', { reason, stack: reason?.stack });
});
