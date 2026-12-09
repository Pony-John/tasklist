/**
 * 云端快照调度（只推不拉，除显式灾难恢复）
 *
 * 云端目录布局（remoteRoot 默认 task-backup），两层目录都是扁平的：
 *   latest.json                       每次推送都覆盖：手机端只读这一个
 *   latest.meta.json                  同一时刻的元信息：exported_at / sha256 / 设备 / 计数
 *   hourly/2026_12_09____15.json      6:00-23:00 每小时一份，保留最近 keepDays 天
 *   mod/2026_12_09____15_28_37.json   每次本地修改一份，保留最新 modKeep 份
 *
 * 命名用固定宽度的本地时间（年_月_日____时[_分_秒]），好处是字典序 == 时间序，
 * 清理时不用解析 JSON，直接按文件名排即可。日期与小时之间用 4 个下划线，是为了让
 * "日"和"时"在视觉上分开，一眼能扫到小时。
 *
 * 两个关键取舍：
 * 1) 用"小时槽位"而不是"整点瞬间"触发。电脑睡眠、定时器漂移都会错过整点，
 *    槽位模式下只要这一小时内跑过一次 tick 就会补上，最多晚 30 秒，永不漏。
 * 2) 滚动靠"清理过期文件"，不靠"同名覆盖"：小时快照按文件名前缀的日期判断是否过期；
 *    修改快照按文件名排序删最旧的。这样目录扁平，也不需要在文件名里塞序号。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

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

/**
 * @param {object} options
 * @param {object} options.store        createStore 的实例
 * @param {object} options.config       config.sync（含 remoteRoot / 窗口 / 保留数）
 * @param {object} options.client       createWebDAVClient 的实例（测试可注入内存假客户端）
 * @param {string} options.stateFile    游标持久化路径
 * @param {()=>Date} [options.now]
 * @param {(msg:string)=>void} [options.log]
 * @param {string} [options.device]
 */
export function createSync(options = {}) {
  const { store, config, client } = options;
  if (!store || !config || !client) throw new Error('createSync 需要 store / config / client');
  const stateFile = path.resolve(options.stateFile ?? config.stateFile ?? 'data/sync-state.json');
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const log = typeof options.log === 'function' ? options.log : () => {};
  const device = options.device ?? randomDevice();
  const root = config.remoteRoot;
  const keepDays = config.keepDays;
  const modKeep = config.modKeep;
  const from = config.hourlyFrom;
  const to = config.hourlyTo;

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
    lastError: null,
    hourRetryAt: 0,
    pushing: false,
    queued: null,
    timer: null,
    ticker: null,
    stopped: true,
    suppress: false,
    rootReady: false,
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
    }, null, 2)}\n`;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch (error) {
      log(`游标写入失败（不影响数据）：${error.message}`);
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
      return { ok: false, skipped: 'busy' };
    }
    state.pushing = true;
    const startedAt = Date.now();
    try {
      await ensureRoot();

      const text = `${JSON.stringify(store.snapshot(), null, 2)}\n`;
      const digest = sha256(text);
      const meta = { ...buildMeta(reason), sha256: digest };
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
      state.lastError = null;
      state.counters.pushOk += 1;
      if (reason === 'hour') state.lastHourSlot = `${dayKey(now())}/${hourOfDay(now())}`;
      saveState();

      log(`推送成功（${reason}，${meta.counts.groups} 组 / ${meta.counts.tasks} 任务，${Date.now() - startedAt}ms，sha ${digest.slice(0, 8)}）`);
      return { ok: true, reason, at: state.lastPushAt, sha256: digest, durationMs: Date.now() - startedAt };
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
      log(`推送失败（${reason}）：${state.lastError.code} ${state.lastError.message}`);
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
   * 固定宽度 ⇒ 字典序 == 时间序，直接比字符串就能判断新旧，不必解析文件名以外的任何东西。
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
            log(`清理 ${name} 失败（保留待下次）：${error.message}`);
          }
        }
      }
      if (removed > 0) log(`清理过期小时快照 ${removed} 份（保留 ${keepDays} 天）`);
      state.lastPruneDay = today;
      saveState();
    } catch (error) {
      log(`扫描小时快照目录失败（不影响推送）：${error.message}`);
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
          log(`清理 ${name} 失败（保留待下次）：${error.message}`);
        }
      }
      state.modCount = files.length - removed;
      state.modPruneAt = state.modCount + 20;
      saveState();
      if (removed > 0) log(`清理旧修改快照 ${removed} 份（保留 ${modKeep} 份）`);
      return { removed, kept: state.modCount };
    } catch (error) {
      log(`扫描修改快照目录失败（不影响推送）：${error.message}`);
      // 失败了也要往后推阈值，否则每次推送都会重试一次 PROPFIND
      state.modPruneAt = state.modCount + 20;
      return { removed: 0, error: error.message };
    }
  }

  // ---------------------------------------------------------------- 拉取（灾难恢复）

  /**
   * 从云端取一份快照并替换本地数据。
   * 默认取 latest.json；也允许指定 hourly/... 或 mod/....json。
   * 替换前会把当前本地数据备份成 tasks.before-restore-<时间>.json。
   */
  async function pull(key = 'latest.json') {
    const remoteKey = String(key ?? 'latest.json').trim() || 'latest.json';
    if (remoteKey.includes('..') || remoteKey.startsWith('/')) {
      throw Object.assign(new Error('备份键不合法：不允许绝对路径或 ..'), { code: 'BAD_KEY', status: 400 });
    }
    if (!remoteKey.endsWith('.json')) {
      throw Object.assign(new Error('备份键必须指向 .json 文件'), { code: 'BAD_KEY', status: 400 });
    }

    state.suppress = true;
    try {
      const text = await client.get(`${root}/${remoteKey}`);
      if (text === null) {
        throw Object.assign(new Error(`云端不存在这份备份：${remoteKey}`), { code: 'REMOTE_NOT_FOUND', status: 404 });
      }

      let raw;
      try {
        raw = JSON.parse(text);
      } catch {
        throw Object.assign(new Error(`云端备份不是合法 JSON：${remoteKey}`), { code: 'REMOTE_BAD_JSON', status: 502 });
      }

      const result = store.replaceAll(raw);
      saveState();
      log(`已从云端恢复（${remoteKey}）：${result.stats.groups} 组 / ${result.stats.tasks} 任务，旧数据备份为 ${result.backup}`);
      return {
        key: remoteKey,
        bytes: Buffer.byteLength(text, 'utf8'),
        sha256: sha256(text),
        backup: result.backup,
        warnings: result.warnings,
        stats: result.stats,
      };
    } finally {
      // 让 replaceAll 触发的 onChange 被 suppress 吞掉，再解除
      if (state.timer) { clearTimeout(state.timer); state.timer = null; }
      setTimeout(() => { state.suppress = false; }, 100);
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
    state.ticker = setInterval(tick, 30_000);
    if (typeof state.ticker.unref === 'function') state.ticker.unref();
    log(`已启动：窗口 ${from}:00-${to}:00，保留 ${keepDays} 天 / ${modKeep} 份，远程目录 ${root}`);
  }

  async function stop(options = {}) {
    if (state.stopped) return;
    state.stopped = true;
    if (state.ticker) { clearInterval(state.ticker); state.ticker = null; }
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    if (typeof unsubscribe === 'function') { unsubscribe(); unsubscribe = null; }

    if (options.finalPush && !state.pushing && !state.suppress) {
      try {
        await Promise.race([
          push('modify'),
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ]);
      } catch { /* 退出阶段尽力而为 */ }
    }
    log('已停止');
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
        error: state.lastError,
      },
      runtime: { pushing: state.pushing, queued: state.queued, suppressed: state.suppress },
      counters: { ...state.counters },
    };
  }

  return {
    start,
    stop,
    push,
    pushNow: (reason) => push(reason),
    schedulePush,
    tick,
    pull,
    pruneHourly,
    pruneMod,
    status,
    stateFile,
  };
}
