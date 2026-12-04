/**
 * 静态文件：给前端的 index.html / css / js 一个落脚点。
 *
 * 只做三件事：把 URL 映射到磁盘文件、按扩展名给 content-type、拒绝读目录外的文件。
 * 它不参与任何业务，被 api.mjs 当作「非 /api 请求」的兜底处理器。
 */

import fs from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/**
 * @param {string} rootDir 静态根目录（web/）
 * @returns {(req:import('node:http').IncomingMessage, res:import('node:http').ServerResponse)=>boolean}
 *          返回 true 表示已处理，false 表示交给下一层
 */
export function serveStatic(rootDir) {
  const root = path.resolve(rootDir);

  return function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;

    const url = new URL(req.url ?? '/', 'http://localhost');
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return false;
    }

    if (pathname === '/' || pathname === '') pathname = '/index.html';

    const target = path.resolve(root, `.${pathname}`);

    // 防目录穿越：解析后的路径必须仍在 root 之内
    if (target !== root && !target.startsWith(root + path.sep)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('403 Forbidden');
      return true;
    }

    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      return false;
    }
    if (!stat.isFile()) return false;

    const body = fs.readFileSync(target);

    res.writeHead(200, {
      'content-type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
      'content-length': body.length,
      // 开发期禁用缓存：改完前端刷新就生效
      'cache-control': 'no-store',
    });

    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(body);
    }
    return true;
  };
}
