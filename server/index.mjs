/**
 * 极简任务清单 · 后端入口
 *
 *   node server/index.mjs                              # 默认 127.0.0.1:8787，数据 data/tasks.json
 *   node server/index.mjs --port 9000                  # 换端口
 *   node server/index.mjs --data D:\foo.json           # 换数据文件
 *   node server/index.mjs --sync 1                     # 强制开启云端备份（凭据从 config.local.json 读）
 *   node server/index.mjs --config D:\my-config.json   # 换配置文件
 *
 * 启动顺序（不要调换）：
 *   读配置 → 取得实例锁 → 打开数据文件 → 启动同步 → 监听端口
 * 锁必须在打开数据文件之前，否则两个进程已经同时改了内存才发现，就晚了。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';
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

for (const warning of config.warnings) {
  console.log(`[WARN ] 配置：${warning}`);
}

// ---------------------------------------------------------------- 1. 实例锁

let lock = null;
if (serverCfg.singleInstance) {
  try {
    lock = acquireLock({
      lockPath: serverCfg.lockFile,
      staleMs: serverCfg.lockStaleMs,
      onWarn: (message) => console.log(`[WARN ] ${message}`),
    });
  } catch (error) {
    if (error instanceof LockError) {
      console.error('');
      console.error(`启动被拒绝：${error.message}`);
      if (error.info) {
        console.error(`  占用者 pid=${error.info.pid}，启动于 ${error.info.started_at ?? '?'}，心跳 ${error.info.heartbeat_at ?? '?'}`);
      }
      console.error('如果确认没有其他实例在运行，删除下面这个文件后重试：');
      console.error(`  ${serverCfg.lockFile}`);
      console.error('');
      process.exit(1);
    }
    throw error;
  }
}

// ---------------------------------------------------------------- 2. 数据层

let store;
try {
  store = createStore({ file: serverCfg.dataFile });
} catch (error) {
  if (lock) lock.release();
  console.error(`数据文件无法读取：${error.code ?? ''} ${error.message}`);
  process.exit(1);
}

for (const warning of store.warnings()) {
  const tag = warning.level === 'error' ? 'ERROR' : 'WARN ';
  console.log(`[${tag}] ${warning.code}: ${warning.message}`);
}

// ---------------------------------------------------------------- 3. 云端同步

let sync = null;
if (syncCfg.enabled) {
  const client = createWebDAVClient({
    url: syncCfg.url,
    username: syncCfg.username,
    password: syncCfg.password,
    timeoutMs: syncCfg.timeoutMs,
  });
  sync = createSync({
    store,
    config: syncCfg,
    client,
    stateFile: syncCfg.stateFile,
    log: (message) => console.log(`[SYNC ] ${message}`),
  });
  sync.start();
}

// ---------------------------------------------------------------- 4. HTTP

const webDir = path.resolve(root, 'web');
const hasWeb = fs.existsSync(path.join(webDir, 'index.html'));

const server = createServer(store, {
  fallback: hasWeb ? serveStatic(webDir) : null,
  sync,
});

server.listen(serverCfg.port, serverCfg.host, () => {
  const stats = store.stats();
  const brief = describeConfig(config);
  console.log('');
  console.log('极简任务清单 · 服务已启动');
  console.log(`  数据文件  ${store.file}`);
  console.log(`  接口地址  http://${serverCfg.host}:${serverCfg.port}/api/health`);
  if (hasWeb) console.log(`  页面地址  http://${serverCfg.host}:${serverCfg.port}/`);
  console.log(`  当前数据  ${stats.groups} 个分组 / ${stats.tasks} 个任务（未删除 ${stats.alive}）`);
  console.log(`  实例锁    ${serverCfg.singleInstance ? serverCfg.lockFile : '已关闭'}`);
  if (syncCfg.enabled) {
    console.log(`  云端备份  ${brief.sync.url} · ${brief.sync.remoteRoot} · ${brief.sync.window} · 保留 ${brief.sync.keepDays} 天 / ${brief.sync.modKeep} 份`);
  } else {
    console.log('  云端备份  已关闭（仅本地运行）');
  }
  console.log('');
});

// ---------------------------------------------------------------- 5. 收尾

let closing = false;

async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n收到 ${signal}，正在收尾…`);

  try {
    if (sync) await sync.stop({ finalPush: syncCfg.pushOnExit });
  } catch (error) {
    console.error(`停止同步时出错（忽略）：${error.message}`);
  }
  try { server.close(); } catch { /* 已关闭 */ }
  try { store.close(); } catch { /* 已关闭 */ }
  if (lock) lock.release();
  process.exit(0);
}

process.on('SIGINT', () => { void shutdown('SIGINT'); });
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('beforeExit', () => {
  if (closing) return;
  try { store.flush(); } catch { /* ignore */ }
  if (lock) lock.release();
});

// 一次推送失败/一个坏 Promise 不应该把整个服务带走
process.on('unhandledRejection', (reason) => {
  console.error(`[ERROR] 未处理的 Promise 拒绝：${reason?.stack ?? reason}`);
});
