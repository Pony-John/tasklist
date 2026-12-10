/**
 * 云端快照调度（只推不拉，除显式灾难恢复）
 *
 * 云端目录布局（remoteRoot 默认 task-backup），两层目录都是扁平的：
 *   latest.json                       每次推送都覆盖：手机端只读这一个
 *   latest.meta.json                  同一时刻的元信息：sha256 / prev_sha256 / bytes / 设备 / 计数
 *   hourly/2026_12_09____15.json      6:00-23:00 每小时一份，保留最近 keepDays 天
 *   mod/2026_12_09____15_28_37.json   每次本地修改一份，保留最新 modKeep 份
 *   archive/2026_12_10.json           归档文件（历史长尾），每天最多传一次，云端只留一份
 *
 * 命名用固定宽度的本地时间（年_月_日____时[_分_秒]），好处是字典序 == 时间序，
 * 清理时不用解析 JSON，直接按文件名排即可。日期与小时之间用 4 个下划线，是为了让
 * "日"和"时"在视觉上分开，一眼能扫到小时。
 *
 * 三个关键取舍：
 * 1) 用"小时槽位"而不是"整点瞬间"触发。电脑睡眠、定时器漂移都会错过整点，
 *    槽位模式下只要这一小时内跑过一次 tick 就会补上，最多晚 30 秒，永不漏。
 * 2) 滚动靠"清理过期文件"，不靠"同名覆盖"：小时快照按文件名前缀的日期判断是否过期；
 *    修改快照按文件名排序删最旧的。
 * 3) 一致性靠"读时校验"，不靠"写时加锁"：WebDAV 没有事务，latest.json 与
 *    latest.meta.json 是两次独立 PUT。所以 meta 里带 sha256 + prev_sha256 + bytes，
 *    pull / verify 时用 sha256 自校验，不一致就重读一次（写入窗口只有几十毫秒）。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { NULL_LOGGER } from './log.mjs';

const pad2 = (n) => String(n).padStart(2, '0');

function dayKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function hourOfDay(date) {
  return pad2(date.getHours());
}

/** 文件名里的日期段：2026_12_09（下划线分隔，不是 ISO 的短横线） */
function fileStamp(date) {
  return `${date.getFullYear()}_${pad2(date.getMonth() + 1)}_${pad2(date.getDate())}`;
}

/** 小时快照：2026_12_09____15（日期与小时之间留 4 个下划线） */
function hourFileName(date) {
  return `${fileStamp(date)}____${hourOfDay(date)}`;
}

/** 修改快照：2026_12_09____15_28_37 */
function modFileName(date) {
  return `${fileStamp(date)}____${hourOfDay(date)}_${pad2(date.getMinutes())}_${pad2(date.getSeconds())}`;
}

/** 带时区偏移的本地时间，例如 2026-12-09T11:30:00+08:00 */
function localISOWithOffset(date) {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
    + `T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
    + `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function randomDevice() {
  try { return os.hostname(); } catch { return 'unknown-device'; }
}

/** 兼容旧的"传一个函数当日志"的调用方式 */
function toLogger(input) {
  if (typeof input !== 'function') return input ?? NULL_LOGGER;
  return {
    debug() {},
    info: (message, data) => input(data ? `${message} ${JSON.stringify(data)}` : message),
    warn: (message, data) => input(`[WARN] ${message}${data ? ` ${JSON.stringify(data)}` : ''}`),
    error: (message, data) => input(`[ERROR] ${message}${data ? ` ${JSON.stringify(data)}` : ''}`),
    isEnabled: (name) => name !== 'debug',
  };
}

/**
 * @param {object} options
 * @param {object} options.store        createStore 的实例
 * @param {object} options.config       config.sync（含 remoteRoot / 窗口 / 保留数）
 * @param {object} options.client       createWebDAVClient 的实例（测试可注入内存假客户端）
 * @param {string} options.stateFile    游标持久化路径
 * @param {()=>Date} [options.now]
 * @param {object|((msg:string)=>void)} [options.log] logger 或旧的函数式日志
 * @param {string} [options.device]
 */
export function createSync(options = {}) {
  const { store, config, client } = options;
  if (!store || !config || !client) throw new Error('createSync 需要 store / config / client');
  const stateFile = path.resolve(options.stateFile ?? config.stateFile ?? 'data/sync-state.json');
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const log = toLogger(options.log);
  const device = options.device ?? randomDevice();
  const root = config.remoteRoot;
  const keepDays = config.keepDays;
  const modKeep = config.modKeep;
  const from = config.hourlyFrom;
  const to = config.hourlyTo;
  // 归档是可选依赖：有它才有“归档上传”，没有就纯备份任务数据
  const archive = options.archive ?? null;
  const ARCHIVE_DIR = 'archive';

  const state = {
    modCount: 0,
    // 不每推一份就 PROPFIND 一次（那是 30 分钟 600 次限额的杀手），
    // 攒够 20 份再扫一遍目录，所以实际最多会存在 modKeep+20 份，随后一次性删回 modKeep
    modPruneAt: modKeep + 20,
    lastHourSlot: null,
    lastPruneDay: null,
    lastPushAt: null,
    lastReason: null,
    lastSha256: null,
    lastBytes: null,
    lastError: null,
    hourRetryAt: 0,
    pushing: false,
    queued: null,
    timer: null,
    ticker: null,
    stopped: true,
    suppress: false,
    rootReady: false,
    archivePushing: false,
    lastArchive: null,
    counters: { pushOk: 0, pushFail: 0 },
  };

  // ---------------------------------------------------------------- 游标持久化

  function loadState() {
    try {
      const text = fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, '');
      const raw = JSON.parse(text);
      if (raw && typeof raw === 'object') {
        state.modCount = Number.isInteger(raw.modCount) ? raw.modCount : 0;
        state.modPruneAt = state.modCount + 20;
        state.lastHourSlot = typeof raw.lastHourSlot === 'string' ? raw.lastHourSlot : null;
        state.lastPruneDay = typeof raw.lastPruneDay === 'string' ? raw.lastPruneDay : null;
        state.lastPushAt = typeof raw.lastPushAt === 'string' ? raw.lastPushAt : null;
        state.lastReason = typeof raw.lastReason === 'string' ? raw.lastReason : null;
        state.lastSha256 = typeof raw.lastSha256 === 'string' ? raw.lastSha256 : null;
        state.lastBytes = Number.isInteger(raw.lastBytes) ? raw.lastBytes : null;
        state.lastArchive = raw.lastArchive && typeof raw.lastArchive === 'object' ? raw.lastArchive : null;
      }
    } catch {
      // 计数丢失只影响"什么时候开始清理"，不影响数据安全，重置即可
      state.modCount = 0;
      state.modPruneAt = 20;
    }
  }

  function saveState() {
    const payload = `${JSON.stringify({
      modCount: state.modCount,
      lastHourSlot: state.lastHourSlot,
      lastPruneDay: state.lastPruneDay,
      lastPushAt: state.lastPushAt,
      lastReason: state.lastReason,
      lastSha256: state.lastSha256,
      lastBytes: state.lastBytes,
      lastArchive: state.lastArchive,
    }, null, 2)}\n`;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch (error) {
      log.warn('状态文件写入失败（不影响数据）', { message: error.message, stateFile });
    }
  }

  // ---------------------------------------------------------------- 推送

  function buildMeta(reason) {
    const snap = store.snapshot();
    const d = now();
    return {
      exported_at: localISOWithOffset(d),
      exported_at_utc: d.toISOString(),
      device,
      reason,
      schema_version: snap.schema_version,
      counts: {
        groups: snap.groups.length,
        tasks: snap.tasks.length,
        alive: snap.tasks.filter((task) => !task.deleted_at).length,
      },
    };
  }

  async function ensureRoot() {
    if (state.rootReady) return;
    await client.ensureDir(root);
    state.rootReady = true;
  }

  async function push(reason = 'modify') {
    if (state.pushing) {
      // 已经在推：把这次请求合并进去，避免两次整份覆盖交错
      state.queued = state.queued === 'hour' || reason === 'hour' ? 'hour' : 'modify';
      log.debug('推送进行中，本次合并', { reason, queued: state.queued });
      return { ok: false, skipped: 'busy' };
    }
    state.pushing = true;
    const startedAt = Date.now();
    try {
      await ensureRoot();

      const text = `${JSON.stringify(store.snapshot(), null, 2)}\n`;
      const bytes = Buffer.byteLength(text, 'utf8');
      const digest = sha256(text);

      // meta 带三样东西：本份 sha256、上一份 sha256、字节数。
      // 读者据此能判断"这份数据是不是 meta 说的那份"，也能追溯上一版。
      const meta = {
        ...buildMeta(reason),
        sha256: digest,
        prev_sha256: state.lastSha256,
        bytes,
      };
      const metaText = `${JSON.stringify(meta, null, 2)}\n`;

      // 1) 最新快照 + 元信息（手机端只读这两个）
      await client.putAtomic(`${root}/latest.json`, text);
      await client.putAtomic(`${root}/latest.meta.json`, metaText);

      // 2) 按原因额外落一份定点快照（两层目录都扁平，文件名本身就是时间）
      if (reason === 'hour') {
        await client.putAtomic(`${root}/hourly/${hourFileName(now())}.json`, text);
      } else {
        await client.putAtomic(`${root}/mod/${modFileName(now())}.json`, text);
        state.modCount += 1;
        // 攒够一批再扫目录，避免每次改动都多一次 PROPFIND
        if (state.modCount >= state.modPruneAt) await pruneMod();
      }

      state.lastPushAt = now().toISOString();
      state.lastReason = reason;
      state.lastSha256 = digest;
      state.lastBytes = bytes;
      state.lastError = null;
      state.counters.pushOk += 1;
      if (reason === 'hour') state.lastHourSlot = `${dayKey(now())}/${hourOfDay(now())}`;
      saveState();

      log.info('推送成功', {
        reason,
        groups: meta.counts.groups,
        tasks: meta.counts.tasks,
        bytes,
        ms: Date.now() - startedAt,
        sha: digest.slice(0, 8),
      });
      return {
        ok: true,
        reason,
        at: state.lastPushAt,
        sha256: digest,
        bytes,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      state.lastError = {
        at: now().toISOString(),
        code: error?.code ?? 'PUSH_FAILED',
        message: error?.message ?? String(error),
      };
      state.counters.pushFail += 1;
      if (reason === 'hour') {
        // 失败后 5 分钟内不反复重试，避免把限流打满
        state.hourRetryAt = Date.now() + 5 * 60 * 1000;
      }
      log.error('推送失败', {
        reason,
        code: state.lastError.code,
        message: state.lastError.message,
        ms: Date.now() - startedAt,
      });
      return { ok: false, reason, error: state.lastError };
    } finally {
      state.pushing = false;
      if (state.queued) {
        const next = state.queued;
        state.queued = null;
        setTimeout(() => { void push(next); }, 0);
      }
    }
  }

  /** 变更触发的防抖推送：拖动排序会连续产生十几次 touch，这里合并成一次 */
  function schedulePush(reason = 'modify') {
    if (state.stopped || state.suppress) return;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      void push(reason);
    }, Math.max(200, config.debounceMs));
    if (typeof state.timer.unref === 'function') state.timer.unref();
  }

  // ---------------------------------------------------------------- 小时槽位

  function tick() {
    if (state.stopped || state.suppress) return;
    const d = now();
    const hour = d.getHours();
    if (hour < from || hour > to) return;
    const slot = `${dayKey(d)}/${hourOfDay(d)}`;
    if (state.lastHourSlot === slot) return;
    if (Date.now() < state.hourRetryAt) return;
    void push('hour');
  }

  // ---------------------------------------------------------------- 清理

  /**
   * 小时快照清理（每天一次）：文件名前缀就是日期（2026_12_09____15.json），
   * 固定宽度 ⇒ 字典序 == 时间序，直接比字符串就能判断新旧。
   */
  async function pruneHourly() {
    const today = dayKey(now());
    if (state.lastPruneDay === today) return;
    try {
      const entries = await client.propfind(`${root}/hourly`, 1);
      const files = entries
        .map((item) => item.split('/').pop())
        .filter((name) => /^\d{4}_\d{2}_\d{2}____\d{2}\.json$/.test(name));

      const cutoffDate = now();
      cutoffDate.setHours(0, 0, 0, 0);
      cutoffDate.setDate(cutoffDate.getDate() - (keepDays - 1));
      const cutoff = fileStamp(cutoffDate); // 2026_12_03

      let removed = 0;
      for (const name of files) {
        const day = name.slice(0, 10); // 2026_12_09
        if (day < cutoff) {
          try {
            await client.del(`${root}/hourly/${name}`);
            removed += 1;
          } catch (error) {
            log.warn('清理过期小时快照失败（保留待下次）', { name, message: error.message });
          }
        }
      }
      if (removed > 0) log.info('清理过期小时快照', { removed, keepDays, cutoff });
      state.lastPruneDay = today;
      saveState();
    } catch (error) {
      log.warn('扫描小时快照目录失败（不影响推送）', { message: error.message });
    }
  }

  /**
   * 修改快照清理：按文件名排序，删最旧的，直到只剩 modKeep 份。
   * 不每次推送都扫（见 state.modPruneAt），否则 30 分钟 600 次的限额会被 PROPFIND 吃掉。
   */
  async function pruneMod() {
    try {
      const entries = await client.propfind(`${root}/mod`, 1);
      const files = entries
        .map((item) => item.split('/').pop())
        .filter((name) => /^\d{4}_\d{2}_\d{2}____\d{2}_\d{2}_\d{2}\.json$/.test(name));

      if (files.length <= modKeep) {
        state.modCount = files.length;
        state.modPruneAt = files.length + 20;
        saveState();
        log.debug('修改快照未超限，无需清理', { files: files.length, modKeep });
        return { removed: 0, kept: files.length };
      }

      files.sort(); // 固定宽度 ⇒ 字典序就是时间序
      const extra = files.slice(0, files.length - modKeep);
      let removed = 0;
      for (const name of extra) {
        try {
          await client.del(`${root}/mod/${name}`);
          removed += 1;
        } catch (error) {
          log.warn('清理旧修改快照失败（保留待下次）', { name, message: error.message });
        }
      }
      state.modCount = files.length - removed;
      state.modPruneAt = state.modCount + 20;
      saveState();
      if (removed > 0) log.info('清理旧修改快照', { removed, kept: state.modCount, modKeep });
      return { removed, kept: state.modCount };
    } catch (error) {
      log.warn('扫描修改快照目录失败（不影响推送）', { message: error.message });
      // 失败了也要往后推阈值，否则每次推送都会重试一次 PROPFIND
      state.modPruneAt = state.modCount + 20;
      return { removed: 0, error: error.message };
    }
  }

  // ---------------------------------------------------------------- 归档上传（每天最多一次）

  /**
   * 归档文件（本地 data/archive.json）每天最多上传一次。
   *
   * 流程（“检查在前、上传在后”，所以重复启动不会重复上传）：
   *   1. 列一遍云端 archive/ 目录，如果已经有今天的 2026_12_10.json，直接跳过；
   *   2. 没有就上传，然后立刻读回来比对 sha256（云端校验）；
   *   3. 只保留一个版本：把其它日期的归档删掉。
   *
   * 失败不重试轰炸：只记一笔状态，下次启动（或手动 POST /api/sync/archive）再试。
   */
  async function pushArchive({ force = false } = {}) {
    if (!archive) return { ok: false, skipped: 'no-archive' };
    if (state.archivePushing) return { ok: false, skipped: 'busy' };

    const day = fileStamp(now());
    const name = `${day}.json`;
    const dir = `${root}/${ARCHIVE_DIR}`;

    let records = 0;
    try { records = archive.stats().records; } catch { records = 0; }
    if (records === 0) {
      log.debug('归档还是空的，今天不必上传');
      return { ok: true, skipped: 'empty' };
    }

    state.archivePushing = true;
    const startedAt = Date.now();
    try {
      await ensureRoot();
      await client.ensureDir(dir);

      const entries = await client.propfind(dir, 1).catch(() => []);
      const names = entries.map((item) => item.split('/').pop()).filter(Boolean);

      if (!force && names.includes(name)) {
        state.lastArchive = {
          ...(state.lastArchive ?? {}),
          day,
          name,
          skipped: 'already-today',
          checkedAt: now().toISOString(),
        };
        saveState();
        log.debug('今日归档已在云端，跳过上传', { name, records });
        return { ok: true, skipped: 'already-today', name, records };
      }

      const text = archive.text();
      const digest = sha256(text);
      const bytes = Buffer.byteLength(text, 'utf8');

      await client.putAtomic(`${dir}/${name}`, text);

      // 云端校验：读回来必须一字不差
      const back = await client.get(`${dir}/${name}`);
      if (typeof back !== 'string' || sha256(back) !== digest) {
        throw Object.assign(new Error('归档上传后校验不一致（读回的 sha256 与上传的不符）'), {
          code: 'ARCHIVE_VERIFY_FAILED',
          status: 502,
        });
      }

      // 云端只留一个版本
      let pruned = 0;
      for (const other of names) {
        if (other === name || !/^\d{4}_\d{2}_\d{2}\.json$/.test(other)) continue;
        try {
          await client.del(`${dir}/${other}`);
          pruned += 1;
        } catch (error) {
          log.warn('清理旧归档失败（保留待下次）', { name: other, message: error.message });
        }
      }

      state.lastArchive = {
        day,
        name,
        at: now().toISOString(),
        sha256: digest,
        bytes,
        records,
        verified: true,
        pruned,
        error: null,
      };
      saveState();

      log.info('归档上传成功', { name, records, bytes, pruned, ms: Date.now() - startedAt, sha: digest.slice(0, 8) });
      return { ok: true, name, records, bytes, sha256: digest, verified: true, pruned };
    } catch (error) {
      state.lastArchive = {
        ...(state.lastArchive ?? {}),
        day,
        name,
        at: now().toISOString(),
        verified: false,
        error: { code: error?.code ?? 'ARCHIVE_PUSH_FAILED', message: error?.message ?? String(error) },
      };
      saveState();
      log.error('归档上传失败（下次启动再试）', { name, code: error?.code ?? null, message: error?.message ?? String(error) });
      return { ok: false, name, error: state.lastArchive.error };
    } finally {
      state.archivePushing = false;
    }
  }

  // ---------------------------------------------------------------- 云端读取（含校验）

  function normalizeKey(key) {
    const remoteKey = String(key ?? 'latest.json').trim() || 'latest.json';
    if (remoteKey.includes('..') || remoteKey.startsWith('/')) {
      throw Object.assign(new Error('备份键不合法：不允许绝对路径或 ..'), { code: 'BAD_KEY', status: 400 });
    }
    if (!remoteKey.endsWith('.json')) {
      throw Object.assign(new Error('备份键必须指向 .json 文件'), { code: 'BAD_KEY', status: 400 });
    }
    return remoteKey;
  }

  async function readRemoteText(remoteKey) {
    const text = await client.get(`${root}/${remoteKey}`);
    if (text === null) {
      throw Object.assign(new Error(`云端不存在这份备份：${remoteKey}`), { code: 'REMOTE_NOT_FOUND', status: 404 });
    }
    return text;
  }

  /** meta 只描述 latest.json；读不到或坏掉都返回 null（校验降级为"跳过"） */
  async function readMeta() {
    try {
      const text = await client.get(`${root}/latest.meta.json`);
      if (!text) return null;
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * 校验一份云端备份：能解析、字节数与 sha256 和 meta 对得上。
   * 不推送、不改本地，纯读。给手机端和"灾难恢复前的自检"用。
   */
  async function verify(key = 'latest.json') {
    const remoteKey = normalizeKey(key);
    const text = await readRemoteText(remoteKey);
    const bytes = Buffer.byteLength(text, 'utf8');
    const digest = sha256(text);

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw Object.assign(new Error(`云端备份不是合法 JSON：${remoteKey}`), { code: 'REMOTE_BAD_JSON', status: 502 });
    }

    const meta = remoteKey === 'latest.json' ? await readMeta() : null;
    const result = {
      key: remoteKey,
      bytes,
      sha256: digest,
      metaSha256: meta?.sha256 ?? null,
      metaBytes: meta?.bytes ?? null,
      prevSha256: meta?.prev_sha256 ?? null,
      exportedAt: meta?.exported_at ?? null,
      match: meta?.sha256 ? meta.sha256 === digest : null,
      bytesMatch: Number.isInteger(meta?.bytes) ? meta.bytes === bytes : null,
      schemaVersion: parsed?.schema_version ?? null,
      counts: {
        groups: Array.isArray(parsed?.groups) ? parsed.groups.length : 0,
        tasks: Array.isArray(parsed?.tasks) ? parsed.tasks.length : 0,
        alive: Array.isArray(parsed?.tasks) ? parsed.tasks.filter((task) => !task.deleted_at).length : 0,
      },
    };
    log.info('云端备份校验', { key: remoteKey, bytes, match: result.match, tasks: result.counts.tasks });
    return result;
  }

  // ---------------------------------------------------------------- 拉取（灾难恢复）

  /**
   * 从云端取一份快照并替换本地数据。
   * 默认取 latest.json；也允许指定 hourly/... 或 mod/....json。
   * 替换前会把当前本地数据备份成 tasks.before-restore-<时间>.json。
   *
   * 一致性：拉 latest 时会比对 meta 里的 sha256；对不上说明正好撞上写入窗口，
   * 重读一次（几十毫秒），仍对不上就拒绝覆盖本地，交给人来判断。
   */
  async function pull(key = 'latest.json') {
    const remoteKey = normalizeKey(key);

    state.suppress = true;
    try {
      let text = await readRemoteText(remoteKey);
      let digest = sha256(text);

      if (remoteKey === 'latest.json') {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const meta = await readMeta();
          if (!meta || typeof meta.sha256 !== 'string') break; // 没有 meta：跳过校验
          if (meta.sha256 === digest) break;
          if (attempt === 1) {
            throw Object.assign(new Error('云端 latest 与 meta 的 sha256 始终不一致，已放弃覆盖本地'), {
              code: 'INTEGRITY_MISMATCH',
              status: 502,
            });
          }
          log.warn('latest 与 meta 不一致，重读一次', { expected: meta.sha256.slice(0, 8), actual: digest.slice(0, 8) });
          text = await readRemoteText(remoteKey);
          digest = sha256(text);
        }
      }

      let raw;
      try {
        raw = JSON.parse(text);
      } catch {
        throw Object.assign(new Error(`云端备份不是合法 JSON：${remoteKey}`), { code: 'REMOTE_BAD_JSON', status: 502 });
      }

      const result = store.replaceAll(raw);
      // replaceAll 是同步的（touch + flush 都在同一个调用栈里完成），
      // 所以这里可以确定性地收尾，不需要"等 100ms 再解除 suppress"。
      try { store.flush?.(); } catch { /* 已落盘过，重复调用无害 */ }
      saveState();

      log.warn('已从云端恢复', {
        key: remoteKey,
        groups: result.stats.groups,
        tasks: result.stats.tasks,
        backup: result.backup,
        sha: digest.slice(0, 8),
      });

      return {
        key: remoteKey,
        bytes: Buffer.byteLength(text, 'utf8'),
        sha256: digest,
        backup: result.backup,
        warnings: result.warnings,
        stats: result.stats,
      };
    } finally {
      // 丢弃恢复期间攒下的待推送，然后立刻恢复订阅——时序确定，不依赖定时器
      if (state.timer) { clearTimeout(state.timer); state.timer = null; }
      state.suppress = false;
    }
  }

  // ---------------------------------------------------------------- 生命周期

  let unsubscribe = null;

  function start() {
    if (!state.stopped) return;
    loadState();
    state.stopped = false;
    unsubscribe = store.onChange(() => schedulePush('modify'));
    tick(); // 启动即补当前小时槽位（如果窗口内且没推过）
    // 每次启动都检查一次“今天的归档传过没有”：传过就跳过，没传过就传。
    void pushArchive();
    state.ticker = setInterval(tick, 30_000);
    if (typeof state.ticker.unref === 'function') state.ticker.unref();
    log.info('同步已启动', {
      window: `${from}:00-${to}:00`,
      keepDays,
      modKeep,
      remoteRoot: root,
      lastSha: state.lastSha256 ? state.lastSha256.slice(0, 8) : null,
    });
  }

  async function stop(options = {}) {
    if (state.stopped) return;
    state.stopped = true;
    if (state.ticker) { clearInterval(state.ticker); state.ticker = null; }
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    if (typeof unsubscribe === 'function') { unsubscribe(); unsubscribe = null; }

    if (options.finalPush && !state.pushing && !state.suppress) {
      let timer = null;
      try {
        await Promise.race([
          push('modify'),
          new Promise((resolve) => {
            timer = setTimeout(resolve, 5000);
            if (typeof timer.unref === 'function') timer.unref();
          }),
        ]);
      } catch { /* 退出阶段尽力而为 */ } finally {
        if (timer) clearTimeout(timer);
      }
    }
    log.info('同步已停止', { finalPush: Boolean(options.finalPush) });
  }

  function status() {
    return {
      enabled: !state.stopped,
      remoteRoot: root,
      window: `${from}:00-${to}:00`,
      keepDays,
      modKeep,
      device,
      cursor: {
        modCount: state.modCount,
        modPruneAt: state.modPruneAt,
        lastHourSlot: state.lastHourSlot,
        lastPruneDay: state.lastPruneDay,
      },
      last: {
        pushAt: state.lastPushAt,
        reason: state.lastReason,
        sha256: state.lastSha256,
        bytes: state.lastBytes,
        error: state.lastError,
      },
      runtime: { pushing: state.pushing, queued: state.queued, suppressed: state.suppress },
      archive: {
        dir: `${root}/${ARCHIVE_DIR}`,
        pushing: state.archivePushing,
        last: state.lastArchive,
      },
      counters: { ...state.counters },
    };
  }

  return {
    start,
    stop,
    push,
    pushNow: (reason) => push(reason),
    pushArchive,
    schedulePush,
    tick,
    pull,
    verify,
    pruneHourly,
    pruneMod,
    status,
    stateFile,
  };
}
