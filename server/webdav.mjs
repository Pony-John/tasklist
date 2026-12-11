/**
 * 零依赖 WebDAV 客户端（坚果云 / 任意标准 WebDAV 服务）
 *
 * 只实现本项目需要的 6 个动作：
 *   ensureDir  逐级建目录（MKCOL）
 *   put        上传（PUT，覆盖同名）
 *   putAtomic  先写 .tmp 再 MOVE 覆盖 —— 云端版的"临时文件 + rename"
 *   get        读取（404 返回 null）
 *   head       取响应头（不存在返回 null）
 *   propfind   列目录（解析 XML 里的 href）
 *   del        删除（404 视为已删）
 *
 * 认证：HTTP Basic（用户名 = 坚果云注册邮箱，密码 = 应用密码）。
 */

import { nodeFetch } from './fetch-node.mjs';

export class WebDAVError extends Error {
  constructor(code, message, status = 0, remotePath = '') {
    super(message);
    this.name = 'WebDAVError';
    this.code = code;
    this.status = status;
    this.remotePath = remotePath;
  }
}

function trimSlashes(text) {
  return String(text ?? '').replace(/^\/+|\/+$/g, '');
}

/** 把相对路径按段编码，避免中文/空格把 URL 弄坏 */
function encodePath(remotePath) {
  return trimSlashes(remotePath)
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** 从 PROPFIND 的 XML 里提取 href 对应的相对路径 */
function parseHrefs(xml, baseUrl) {
  const decodedBase = decodeURIComponent(baseUrl).replace(/\/+$/, '');
  const result = [];
  const re = /<(?:[A-Za-z0-9_.-]+:)?href[^>]*>([^<]*)<\//gi;
  let match;
  while ((match = re.exec(xml)) !== null) {
    let href = match[1].trim();
    if (!href) continue;
    try { href = decodeURIComponent(href); } catch { /* 保留原样 */ }
    if (href.startsWith(decodedBase)) href = href.slice(decodedBase.length);
    href = trimSlashes(href);
    if (href) result.push(href);
  }
  return result;
}

/**
 * @param {object} options
 * @param {string} options.url 例如 https://dav.jianguoyun.com/dav
 * @param {string} options.username
 * @param {string} options.password
 * @param {number} [options.timeoutMs]
 * @param {typeof fetch} [options.fetchImpl] 测试可注入
 */
export function createWebDAVClient(options = {}) {
  const base = String(options.url ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new WebDAVError('BAD_URL', `WebDAV 地址不合法：${base}`);
  const log = options.log ?? { debug() {}, info() {}, warn() {}, error() {}, isEnabled: () => false };
  const username = String(options.username ?? '');
  const password = String(options.password ?? '');
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 20000;
  // Node 18+ 用原生 fetch；Node 16（发行包运行时）自动退到 http/https 垫片
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
    ?? ((url, init) => nodeFetch(url, init, { timeoutMs }));

  const authorization = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;

  function toUrl(remotePath) {
    const encoded = encodePath(remotePath);
    return encoded ? `${base}/${encoded}` : `${base}/`;
  }

  async function request(method, remotePath, extra = {}) {
    const headers = { authorization, ...(extra.headers ?? {}) };
    let signal;
    try {
      signal = AbortSignal.timeout(timeoutMs);
    } catch {
      signal = undefined;
    }
    const startedAt = Date.now();
    try {
      const response = await fetchImpl(toUrl(remotePath), {
        method,
        headers,
        body: extra.body,
        signal,
      });
      if (log.isEnabled('debug')) {
        log.debug('WebDAV 请求', { method, path: remotePath, status: response.status, ms: Date.now() - startedAt });
      }
      return response;
    } catch (error) {
      // 超时 / DNS / TLS 失败统一成可读错误
      const reason = error?.name === 'TimeoutError' ? `请求超时（${timeoutMs}ms）` : (error?.message ?? '网络错误');
      log.error('WebDAV 请求失败', { method, path: remotePath, cause: error?.name ?? 'Error', message: reason, ms: Date.now() - startedAt });
      throw new WebDAVError('NETWORK', `${method} ${remotePath} 失败：${reason}`, 0, remotePath);
    }
  }

  async function mkcol(remotePath) {
    const res = await request('MKCOL', remotePath);
    // 201 创建成功；405 已存在 —— 两者都算成功
    if (res.status === 201 || res.status === 405) return true;
    if (res.status === 409) throw new WebDAVError('MISSING_PARENT', `父目录不存在：${remotePath}`, 409, remotePath);
    if (res.status === 401) throw new WebDAVError('UNAUTHORIZED', '认证失败：检查用户名（注册邮箱）与应用密码', 401, remotePath);
    if (res.status === 403) throw new WebDAVError('FORBIDDEN', `无权创建目录：${remotePath}`, 403, remotePath);
    throw new WebDAVError('MKCOL_FAILED', `MKCOL ${remotePath} 返回 ${res.status}`, res.status, remotePath);
  }

  /** 逐级创建目录；已存在不算错 */
  async function ensureDir(remotePath) {
    const segments = trimSlashes(remotePath).split('/').filter(Boolean);
    let current = '';
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      await mkcol(current);
    }
    return true;
  }

  async function put(remotePath, text) {
    const res = await request('PUT', remotePath, {
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: text,
    });
    if (res.status === 200 || res.status === 201 || res.status === 204) return res.status;
    if (res.status === 401) throw new WebDAVError('UNAUTHORIZED', '认证失败：检查用户名与应用密码', 401, remotePath);
    if (res.status === 403) throw new WebDAVError('FORBIDDEN', `无权写入：${remotePath}（可能是流量超限或目录权限）`, 403, remotePath);
    if (res.status === 507) throw new WebDAVError('NO_SPACE', '云端空间或流量不足', 507, remotePath);
    throw new WebDAVError('PUT_FAILED', `PUT ${remotePath} 返回 ${res.status}`, res.status, remotePath);
  }

  async function move(fromPath, toPath) {
    const res = await request('MOVE', fromPath, {
      headers: {
        destination: toUrl(toPath),
        overwrite: 'T',
      },
    });
    if (res.status === 201 || res.status === 204 || res.status === 200) return res.status;
    throw new WebDAVError('MOVE_FAILED', `MOVE ${fromPath} → ${toPath} 返回 ${res.status}`, res.status, fromPath);
  }

  /** 原子覆盖：先写 .tmp，再 MOVE。MOVE 失败则退化为直接 PUT（至少保证数据写进去） */
  async function putAtomic(remotePath, text) {
    const tmpPath = `${remotePath}.tmp`;
    await put(tmpPath, text);
    try {
      await move(tmpPath, remotePath);
      return 'move';
    } catch (error) {
      await put(remotePath, text);
      try { await del(tmpPath); } catch { /* ignore */ }
      return `fallback:${error.code ?? 'UNKNOWN'}`;
    }
  }

  async function get(remotePath) {
    const res = await request('GET', remotePath);
    if (res.status === 404) return null;
    if (res.status === 200) return await res.text();
    if (res.status === 401) throw new WebDAVError('UNAUTHORIZED', '认证失败：检查用户名与应用密码', 401, remotePath);
    throw new WebDAVError('GET_FAILED', `GET ${remotePath} 返回 ${res.status}`, res.status, remotePath);
  }

  async function head(remotePath) {
    const res = await request('HEAD', remotePath);
    if (res.status === 404) return null;
    if (res.status >= 400) throw new WebDAVError('HEAD_FAILED', `HEAD ${remotePath} 返回 ${res.status}`, res.status, remotePath);
    return {
      status: res.status,
      contentLength: res.headers.get('content-length'),
      lastModified: res.headers.get('last-modified'),
      etag: res.headers.get('etag'),
    };
  }

  async function propfind(remotePath, depth = 1) {
    const res = await request('PROPFIND', remotePath, { headers: { depth: String(depth) } });
    if (res.status !== 207 && res.status !== 200) {
      if (res.status === 404) return [];
      throw new WebDAVError('PROPFIND_FAILED', `PROPFIND ${remotePath} 返回 ${res.status}`, res.status, remotePath);
    }
    const xml = await res.text();
    return parseHrefs(xml, base);
  }

  async function del(remotePath) {
    const res = await request('DELETE', remotePath);
    if (res.status === 204 || res.status === 200 || res.status === 404) return true;
    throw new WebDAVError('DELETE_FAILED', `DELETE ${remotePath} 返回 ${res.status}`, res.status, remotePath);
  }

  return {
    base,
    ensureDir,
    mkcol,
    put,
    putAtomic,
    move,
    get,
    head,
    propfind,
    del,
  };
}
