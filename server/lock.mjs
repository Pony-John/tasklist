/**
 * 单实例锁（防止两个后端进程同时写同一个数据文件）
 *
 * 设计取舍：
 * - 用 O_EXCL（wx）原子创建，避免"检查-创建"之间的竞态。
 * - 锁内容带 pid + 启动时间 + 心跳时间。
 * - 进程活着但心跳过期（> staleMs）→ 视为卡死，允许接管并告警。
 * - 进程已不存在（ESRCH）→ 视为陈旧锁，直接回收。
 * - 拿不到锁就拒绝启动，不做"仅警告"降级 —— 两个进程同时写盘必坏文件。
 *
 * 注意：锁不是"防多开"的装饰，它保护的是数据文件本身。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export class LockError extends Error {
  constructor(code, message, info = null) {
    super(message);
    this.name = 'LockError';
    this.code = code;
    this.info = info;
  }
}

function defaultIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    // EPERM：进程存在但当前用户无权发信号 → 仍然视为活着
    return true;
  }
}

function readLockFile(lockPath) {
  try {
    const text = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 取得实例锁。
 *
 * @param {object} options
 * @param {string} options.lockPath 绝对路径
 * @param {number} [options.pid] 当前进程号（测试可注入）
 * @param {number} [options.staleMs] 心跳过期阈值
 * @param {number} [options.heartbeatMs] 心跳间隔
 * @param {(pid:number)=>boolean} [options.isAlive] 存活探测（测试可注入）
 * @param {()=>number} [options.now] 时钟（测试可注入）
 * @param {(message:string)=>void} [options.onWarn] 回收陈旧锁时告警
 * @returns {{release:()=>void, info:()=>object|null, lockPath:string}}
 */
export function acquireLock(options = {}) {
  const lockPath = path.resolve(options.lockPath);
  const pid = Number.isInteger(options.pid) ? options.pid : process.pid;
  const staleMs = Number.isInteger(options.staleMs) ? options.staleMs : 30000;
  const heartbeatMs = Number.isInteger(options.heartbeatMs) ? options.heartbeatMs : 10000;
  const isAlive = typeof options.isAlive === 'function' ? options.isAlive : defaultIsAlive;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const onWarn = typeof options.onWarn === 'function' ? options.onWarn : () => {};
  const log = options.log ?? { debug() {}, info() {}, warn() {}, error() {}, isEnabled: () => false };
  const warn = (message, data) => {
    onWarn(message);
    log.warn(message, data);
  };

  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const payload = () => `${JSON.stringify({
    pid,
    host: os.hostname(),
    started_at: new Date(now()).toISOString(),
    heartbeat_at: new Date(now()).toISOString(),
  }, null, 2)}\n`;

  let created = false;
  let lastHeld = null;

  for (let attempt = 0; attempt < 5 && !created; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, payload(), 'utf8');
      fs.closeSync(fd);
      created = true;
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;

      const held = readLockFile(lockPath);
      lastHeld = held;

      // 1) 文件存在但内容不可读（半截写）：当作陈旧锁回收
      if (!held) {
        warn(`锁文件无法解析（pid 未知），按陈旧锁回收：${lockPath}`, { lockPath });
        try { fs.unlinkSync(lockPath); } catch { /* 可能已被别的进程删掉 */ }
        continue;
      }

      // 2) 自己留下的旧锁（例如同一 pid 重入）：覆盖
      if (held.pid === pid) {
        try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
        continue;
      }

      const heartbeatAt = Date.parse(held.heartbeat_at ?? '');
      const heartbeatFresh = Number.isFinite(heartbeatAt) && (now() - heartbeatAt) < staleMs;

      // 3) 进程还活着且心跳新鲜 → 真的被占用
      if (isAlive(held.pid) && heartbeatFresh) {
        throw new LockError(
          'LOCK_HELD',
          `已有后端实例正在运行（pid ${held.pid}，心跳 ${held.heartbeat_at}），本进程拒绝启动`,
          held,
        );
      }

      // 4) 进程已死，或活着但心跳过期 → 回收
      const reason = isAlive(held.pid) ? '心跳超时' : '进程已不存在';
      warn(`回收陈旧锁：pid=${held.pid ?? '?'}（${reason}），锁文件：${lockPath}`, {
        pid: held.pid ?? null,
        reason,
        lockPath,
      });
      try { fs.unlinkSync(lockPath); } catch { /* 竞争失败则下一轮重试 */ }
    }
  }

  if (!created) {
    throw new LockError('LOCK_CONFLICT', '无法取得实例锁（多进程争抢中），请稍后重试', lastHeld);
  }

  log.debug('已取得实例锁', { pid, lockPath });

  // 心跳：先写临时文件再 rename，避免读到半截 JSON
  const heartbeat = setInterval(() => {
    try {
      const tmp = `${lockPath}.${pid}.tmp`;
      fs.writeFileSync(tmp, payload(), 'utf8');
      fs.renameSync(tmp, lockPath);
    } catch {
      // 心跳失败不致命：下次启动会因心跳过期回收
    }
  }, heartbeatMs);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearInterval(heartbeat);
    try {
      const held = readLockFile(lockPath);
      if (held && held.pid === pid) fs.unlinkSync(lockPath);
    } catch { /* 退出阶段，尽力而为 */ }
    log.debug('已释放实例锁', { pid, lockPath });
  };

  return { release, info: () => readLockFile(lockPath), lockPath };
}
