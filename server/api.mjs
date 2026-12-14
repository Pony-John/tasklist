/**
 * 极简任务清单 · HTTP 壳（可选层）
 *
 * 只做三件事：解析请求、调用 store、序列化响应。所有业务规则都在 store.mjs。
 * 端口默认 8787，数据文件由 index.mjs 传入。
 *
 * 统一响应：{ ok: true, data } / { ok: false, error: { code, message } }
 */

import http from 'node:http';
import { StoreError } from './store.mjs';
import { NULL_LOGGER } from './log.mjs';

const MAX_BODY = 1_000_000;

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
  };
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...corsHeaders(),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new StoreError('PAYLOAD_TOO_LARGE', '请求体超过 1MB', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text === '') return resolve({});
      try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new StoreError('BAD_JSON', '请求体必须是 JSON 对象'));
        }
        resolve(parsed);
      } catch {
        reject(new StoreError('BAD_JSON', '请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function createServer(store, options = {}) {
  const prefix = (options.prefix ?? '/api').replace(/\/+$/, '');
  const fallback = typeof options.fallback === 'function' ? options.fallback : null;
  const sync = options.sync ?? null;
  const log = (options.log ?? NULL_LOGGER).child('api');

  const server = http.createServer((req, res) => {
    const startedAt = Date.now();
    const method = req.method ?? 'GET';
    const pathname = (req.url ?? '/').split('?')[0];

    // 只在 debug 级才组装这条记录，info 及以上不产生任何额外开销
    res.on('finish', () => {
      if (!log.isEnabled('debug')) return;
      log.debug('请求完成', { method, path: pathname, status: res.statusCode, ms: Date.now() - startedAt });
    });

    route(req, res).catch((error) => {
      const status = error instanceof StoreError ? error.status : 500;
      const code = error instanceof StoreError ? error.code : 'INTERNAL';
      log.error('接口出错', { method, path: pathname, code, message: error?.message ?? '服务器内部错误' });
      send(res, status, {
        ok: false,
        error: { code, message: error?.message ?? '服务器内部错误' },
      });
    });
  });

  async function route(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders());
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method ?? 'GET';

    if (!pathname.startsWith(prefix)) {
      // 非 /api 请求先交给静态处理器（如果有），它说没处理才认 404
      if (fallback && fallback(req, res)) return;
      send(res, 404, { ok: false, error: { code: 'NO_ROUTE', message: `未知路径：${pathname}` } });
      return;
    }
    const routePath = pathname.slice(prefix.length) || '/';

    const ok = (data) => send(res, 200, { ok: true, data });

    // ---- 只读
    if (method === 'GET' && routePath === '/health') {
      // web=false 表示界面文件缺失（/ 打不开），但接口本身是好的：
      // 启动脚本据此判断"活着但没法用"，别让它当成正常。
      return ok({
        status: 'ok',
        ...store.stats(),
        schema_version: store.snapshot().schema_version,
        web: options.web !== false,
      });
    }
    if (method === 'GET' && routePath === '/state') return ok(store.snapshot());
    if (method === 'GET' && routePath === '/validate') return ok({ issues: store.validate() });

    // ---- 归档（主文件之外的长尾，只读）
    if (method === 'GET' && routePath === '/archive') {
      const stats = store.archiveStats();
      if (!stats) {
        return send(res, 503, { ok: false, error: { code: 'ARCHIVE_DISABLED', message: '归档未启用' } });
      }
      return ok(stats);
    }
    if (method === 'GET' && routePath === '/archive/records') {
      const limit = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
      return ok({ records: store.archiveRecords(Number.isNaN(limit) ? 50 : limit, url.searchParams.get('reason')) });
    }

    // ---- 云端同步（只读状态）
    if (method === 'GET' && routePath === '/sync') {
      if (!sync) {
        return send(res, 503, { ok: false, error: { code: 'SYNC_DISABLED', message: '云端同步未启用（缺少配置或凭据）' } });
      }
      return ok(sync.status());
    }
    if (method === 'GET' && routePath === '/sync/verify') {
      if (!sync) {
        return send(res, 503, { ok: false, error: { code: 'SYNC_DISABLED', message: '云端同步未启用（缺少配置或凭据）' } });
      }
      const key = url.searchParams.get('key') || 'latest.json';
      try {
        return ok(await sync.verify(key));
      } catch (error) {
        throw new StoreError(error.code ?? 'SYNC_VERIFY_FAILED', error.message ?? '云端备份校验失败', error.status ?? 502);
      }
    }
    if (method === 'GET' && routePath === '/groups') return ok(store.listGroups());
    if (method === 'GET' && routePath === '/tasks') {
      return ok(store.listTasks({
        group_id: url.searchParams.get('group_id'),
        include_deleted: url.searchParams.get('include_deleted') === '1'
          || url.searchParams.get('include_deleted') === 'true',
      }));
    }

    // ---- 分组写操作
    if (method === 'POST' && routePath === '/groups') return ok(store.createGroup(await readBody(req)));
    if (method === 'PUT' && routePath === '/groups/order') {
      const body = await readBody(req);
      return ok(store.reorderGroups(body.ids ?? body.order));
    }

    // ---- 云端同步（写操作）
    if (method === 'POST' && routePath === '/sync/push') {
      if (!sync) {
        return send(res, 503, { ok: false, error: { code: 'SYNC_DISABLED', message: '云端同步未启用（缺少配置或凭据）' } });
      }
      const body = await readBody(req);
      const reason = body.reason === 'hour' ? 'hour' : 'modify';
      return ok(await sync.pushNow(reason));
    }
    if (method === 'POST' && routePath === '/sync/archive') {
      if (!sync) {
        return send(res, 503, { ok: false, error: { code: 'SYNC_DISABLED', message: '云端同步未启用（缺少配置或凭据）' } });
      }
      // 手动催一次归档上传（正常流程是“每天第一次启动”自动检查并上传）
      return ok(await sync.pushArchive({ force: true }));
    }
    if (method === 'POST' && routePath === '/sync/pull') {
      if (!sync) {
        return send(res, 503, { ok: false, error: { code: 'SYNC_DISABLED', message: '云端同步未启用（缺少配置或凭据）' } });
      }
      const body = await readBody(req);
      if (body.confirm !== 'REPLACE_LOCAL') {
        throw new StoreError('CONFIRM_REQUIRED', '灾难恢复会用云端备份覆盖本地数据，必须传 {"confirm":"REPLACE_LOCAL"}', 400);
      }
      const key = typeof body.key === 'string' && body.key.trim() !== '' ? body.key.trim() : 'latest.json';
      try {
        return ok(await sync.pull(key));
      } catch (error) {
        throw new StoreError(error.code ?? 'SYNC_PULL_FAILED', error.message ?? '从云端恢复失败', error.status ?? 502);
      }
    }

    // ---- 任务写操作（注意 /tasks/order 必须先于 /tasks/:id）
    if (method === 'POST' && routePath === '/tasks') return ok(store.createTask(await readBody(req)));
    if (method === 'PUT' && routePath === '/tasks/order') {
      const body = await readBody(req);
      return ok(store.reorderTasks(body.group_id, body.ids));
    }

    let match = routePath.match(/^\/groups\/([^/]+)$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (method === 'GET') return ok(store.getGroup(id));
      if (method === 'PATCH') return ok(store.updateGroup(id, await readBody(req)));
      if (method === 'DELETE') return ok(store.deleteGroup(id));
      return send(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: `${method} 不支持` } });
    }

    match = routePath.match(/^\/tasks\/([^/]+)$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (method === 'GET') return ok(store.getTask(id));
      if (method === 'PATCH') return ok(store.updateTask(id, await readBody(req)));
      if (method === 'DELETE') return ok(store.deleteTask(id));
      return send(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: `${method} 不支持` } });
    }

    match = routePath.match(/^\/tasks\/([^/]+)\/restore$/);
    if (match && method === 'POST') return ok(store.restoreTask(decodeURIComponent(match[1])));

    match = routePath.match(/^\/tasks\/([^/]+)\/status$/);
    if (match && method === 'PUT') {
      const body = await readBody(req);
      return ok(store.setStatus(decodeURIComponent(match[1]), body.status, body.suspend_reason));
    }

    match = routePath.match(/^\/tasks\/([^/]+)\/move$/);
    if (match && method === 'POST') {
      const body = await readBody(req);
      return ok(store.moveTask(decodeURIComponent(match[1]), body.group_id, body.index));
    }

    send(res, 404, { ok: false, error: { code: 'NO_ROUTE', message: `未知接口：${method} ${pathname}` } });
  }

  return server;
}
