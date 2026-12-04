/**
 * 极简任务清单 · 后端入口
 *
 *   node server/index.mjs                      # 默认 127.0.0.1:8787，数据存 data/tasks.json
 *   node server/index.mjs --port 9000          # 换端口
 *   node server/index.mjs --data D:\foo.json   # 换数据文件
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';
import { createServer } from './api.mjs';
import { serveStatic } from './static.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function readFlag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
}

const port = Number(readFlag('port', 8787));
const host = readFlag('host', '127.0.0.1');
const dataFile = path.resolve(readFlag('data', path.join(here, '..', 'data', 'tasks.json')));

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`端口不合法：${readFlag('port', '')}（--port 需为 1-65535 的整数）`);
  process.exit(1);
}

const store = createStore({ file: dataFile });

for (const warning of store.warnings()) {
  const tag = warning.level === 'error' ? 'ERROR' : 'WARN ';
  console.log(`[${tag}] ${warning.code}: ${warning.message}`);
}

const webDir = path.resolve(here, '..', 'web');
const hasWeb = fs.existsSync(path.join(webDir, 'index.html'));

const server = createServer(store, {
  // /api 之外的请求交给静态文件；没有前端目录就保持纯 API
  fallback: hasWeb ? serveStatic(webDir) : null,
});

server.listen(port, host, () => {
  const stats = store.stats();
  console.log('');
  console.log('极简任务清单 · 服务已启动');
  console.log(`  数据文件  ${store.file}`);
  console.log(`  接口地址  http://${host}:${port}/api/health`);
  if (hasWeb) console.log(`  页面地址  http://${host}:${port}/`);
  console.log(`  当前数据  ${stats.groups} 个分组 / ${stats.tasks} 个任务（未删除 ${stats.alive}）`);
  console.log('');
});

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n收到 ${signal}，正在落盘并退出…`);
  server.close();
  store.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('beforeExit', () => { if (!closing) store.flush(); });
