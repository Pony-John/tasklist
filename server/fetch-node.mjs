/**
 * 极简 fetch 垫片（只给 Node 16 用）
 *
 * 发行包内置的运行时是 Node 16（因为目标机器 glibc 只有 2.23 左右，
 * Node 18+ 的官方二进制要 2.28）。Node 16 没有全局 fetch，
 * 而 server/webdav.mjs 只需要「发请求 + 拿 status/headers/text」这一小块能力，
 * 所以这里用 node:http / node:https 实现一个同形状的最小版本，零依赖。
 *
 * 只覆盖本项目用到的语义：
 *   - method / headers / body(string)
 *   - status、ok、headers.get(name)、text()、json()
 *   - 超时（默认 20s）与 AbortSignal
 * 不做重定向、streaming、form-data —— 用不到。
 */

import http from 'node:http';
import https from 'node:https';

function headerBag(raw = {}) {
  const map = Object.create(null);
  for (const [key, value] of Object.entries(raw)) map[String(key).toLowerCase()] = value;
  return {
    get(name) {
      const value = map[String(name).toLowerCase()];
      return value === undefined ? null : (Array.isArray(value) ? value.join(', ') : String(value));
    },
    has(name) {
      return String(name).toLowerCase() in map;
    },
    raw: map,
  };
}

class NodeResponse {
  constructor(status, headers, body) {
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.statusText = http.STATUS_CODES[status] ?? '';
    this.headers = headerBag(headers);
    this._body = body;
  }

  text() {
    return this._body;
  }

  json() {
    return JSON.parse(this._body);
  }
}

function normalizeHeaders(headers = {}) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || value === null) continue;
    out[key] = String(value);
  }
  return out;
}

/**
 * @param {string|URL} input
 * @param {{method?:string, headers?:object, body?:string|Buffer, signal?:AbortSignal}} init
 * @param {{timeoutMs?:number}} [options]
 * @returns {Promise<NodeResponse>}
 */
export function nodeFetch(input, init = {}, options = {}) {
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 20000;
  const url = new URL(String(input));
  const transport = url.protocol === 'https:' ? https : (url.protocol === 'http:' ? http : null);
  if (!transport) return Promise.reject(Object.assign(new Error(`不支持的协议：${url.protocol}`), { name: 'TypeError' }));

  const method = String(init.method ?? 'GET').toUpperCase();
  const headers = normalizeHeaders(init.headers);
  const body = init.body;

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const done = (response) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(response);
    };

    const req = transport.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', fail);
      res.on('end', () => {
        const text = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
        done(new NodeResponse(res.statusCode ?? 0, res.headers, text));
      });
    });

    const onAbort = () => {
      const error = Object.assign(new Error('请求已取消'), { name: 'AbortError' });
      req.destroy(error);
      fail(error);
    };

    function cleanup() {
      if (init.signal) init.signal.removeEventListener?.('abort', onAbort);
    }

    if (init.signal) {
      if (init.signal.aborted) {
        onAbort();
        return;
      }
      init.signal.addEventListener('abort', onAbort, { once: true });
    }

    req.setTimeout(timeoutMs, () => {
      const error = Object.assign(new Error(`请求超时（${timeoutMs}ms）`), { name: 'TimeoutError' });
      req.destroy(error);
      fail(error);
    });

    req.on('error', (error) => {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return fail(error);
      fail(Object.assign(new Error(error?.message ?? '网络错误'), { name: error?.name ?? 'Error', code: error?.code }));
    });

    if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
      req.write(body);
    }
    req.end();
  });
}
