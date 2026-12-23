# 极简任务清单 · 后端实现说明

对照 data-layer README v1。数据只存事实，前端随便怎么画；这一层只负责内存状态、铁律校验、原子落盘。

## 跑起来

```powershell
cd tasklist                 # 仓库根
node server/index.mjs                 # http://127.0.0.1:8787，数据写 data/tasks.json
node server/index.mjs --port 9000     # 换端口
node server/index.mjs --data D:\x.json # 换数据文件
node server/index.mjs --sync 0        # 临时关闭云端备份，只本地跑
node server/index.mjs --sync 1        # 强制开启云端备份（覆盖配置里的 enabled）
node server/index.mjs --config D:\c.json # 换配置文件
node server/index.mjs --log debug     # 临时把日志开到最详细
node server/test.mjs                   # 42 条断言（别用 node --test，它只报 1 个）
```

同一个地址就是前端页面：浏览器打开 `http://127.0.0.1:8787/`。接口在 `/api/*`，其余路径由 `static.mjs` 托管 `web/` 目录。

零依赖，不需要 `npm install`。Node ≥ 16（发版运行时 16.20.2，兼容 glibc 2.17+；本机 22 也能跑）。

## 两条接入路线，按需选

1. **同进程 import（推荐给本地单页应用）**

```js
import { createStore } from './server/store.mjs';
const store = createStore({ file: './data/tasks.json' });

store.createTask({ title: '催办物业', due_at: '2026-12-07T18:00' });
store.suspendTask(id, '等待盖章流程');
store.reorderTasks('0', [idC, idA, idB]);
store.flush();
```

2. **HTTP（前端跑在浏览器 / 另一个进程）**

```js
const res = await fetch('http://127.0.0.1:8787/api/tasks', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ title: '写日记' }),
});
const { ok, data, error } = await res.json();
```

统一响应：`{ ok: true, data }` / `{ ok: false, error: { code, message } }`。已开 CORS，`file://` 打开的前端也能调。

## REST 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 存活 + 计数 |
| GET | `/api/state` | 全量快照（启动时读一次） |
| GET | `/api/validate` | 全量体检，返回问题列表 |
| GET | `/api/groups` | 分组列表（按 sort_index） |
| POST | `/api/groups` | `{name, note?, style?}` |
| PATCH | `/api/groups/:id` | `{name?, note?, style?}`（style 部分合并） |
| DELETE | `/api/groups/:id` | 组内条目全部软删除并搬进收集箱（返回 `moved`/`tasks`）；收集箱 409 |
| PUT | `/api/groups/order` | `{ids: [...]}` 必须含全部分组 |
| GET | `/api/tasks?group_id=&include_deleted=1` | 任务列表 |
| POST | `/api/tasks` | `{title, group_id?, due_at?, note?, style?}` |
| PATCH | `/api/tasks/:id` | `{title?, group_id?, index?, due_at?, note?, status?, suspend_reason?, style?}` |
| DELETE | `/api/tasks/:id` | 软删除 |
| POST | `/api/tasks/:id/restore` | 撤销软删除 |
| PUT | `/api/tasks/:id/status` | `{status, suspend_reason?}` |
| POST | `/api/tasks/:id/move` | `{group_id, index?}` 跨组移动 |
| PUT | `/api/tasks/order` | `{group_id, ids}` 覆盖该组全部活任务 |
| GET | `/api/sync` | 云端备份状态（不含密码） |
| GET | `/api/sync/verify?key=` | 只读校验一份云端备份（sha256/字节数/计数），不推不拉 |
| POST | `/api/sync/push` | 立即推一份，`{reason: "hour"\|"modify"}` |
| POST | `/api/sync/pull` | **灾难恢复**：拉云端覆盖本地，必须 `{confirm:"REPLACE_LOCAL"}` |
| GET | `/api/archive` | 归档文件的统计（条数、按 `deleted`/`completed` 分类、文件大小） |
| GET | `/api/archive/records?limit=&reason=` | 读归档明细（默认最近 20 条，可按原因过滤） |
| POST | `/api/sync/archive` | 立即把归档文件催传一份到云端（不用等启动时的日检查） |

错误码：`BAD_TITLE` `BAD_NAME` `BAD_STATUS` `MISSING_REASON` `BAD_DATE` `BAD_ORDER` `BAD_INDEX` `UNKNOWN_FIELD` `GROUP_NOT_FOUND` `TASK_NOT_FOUND` `BAD_STYLE` `INBOX_PROTECTED`(409) `TASK_DELETED`(409) `BAD_JSON` `SCHEMA_TOO_NEW` `SYNC_DISABLED`(503) `CONFIRM_REQUIRED`(400) `BAD_KEY`(400) `REMOTE_NOT_FOUND`(404) `REMOTE_BAD_JSON`(502) `ARCHIVE_FAILED`(503)

## 数据层方法（store.mjs）

分组：`listGroups` `getGroup` `createGroup({name,note,style?})` `updateGroup(id,{name,note,style?})` `deleteGroup(id)` `reorderGroups(ids)`

任务：`listTasks({group_id,include_deleted})` `getTask` `createTask` `updateTask` `setStatus(id,status,reason?)` `suspendTask(id,reason)` `resumeTask(id)` `deleteTask` `restoreTask` `moveTask(id,toGroupId,index?)` `reorderTasks(groupId,ids)`

其他：`snapshot()` `validate()` `flush()` `close()` `stats()` `warnings()` `onChange(fn)` `file`

## 数据结构（`data/tasks.json`，`schema_version = 2`）

整个库只有一个根对象，两组数组：

```json
{
  "schema_version": 2,
  "groups": [
    {
      "group_id": "0",
      "name": "收集箱",
      "sort_index": 1,
      "note": null,
      "style": { "tone": null, "accent": null, "font_family": null,
                 "font_scale": 1, "icon": null, "collapsed": false }
    }
  ],
  "tasks": [
    {
      "task_id": "1764813000000-ab3f",
      "title": "催办物业",
      "group_id": "0",
      "sort_index": 1,
      "status": "normal",
      "suspend_reason": null,
      "due_at": "2026-12-07T18:00",
      "note": null,
      "created_at": "2026-12-04T09:00:00",
      "completed_at": null,
      "deleted_at": null,
      "style": { "tone": null, "font_scale": 1, "pin": false }
    }
  ]
}
```

### `style`：个性化展示存在哪里

每个分组、每条任务都挂一个 `style` 对象，**跟着数据一起存在同一个 JSON 里**——不另建文件、不放 localStorage。这样换浏览器、换设备、以后手机端只读，看到的样式完全一致；备份一份 JSON 就等于备份了全部外观设置。

| 对象 | 字段 | 类型 / 值域 | 现状 |
|---|---|---|---|
| group | `tone` | `null`（自动）/ `1..8` 预设色号 | **已生效**：决定帽子底色、字色、描边 |
| group | `accent` | `null` / `#RRGGBB` | **已生效**：自定义主色，存在时优先于 `tone`，帽子三色由前端 `color-mix` 兑出 |
| group | `font_family` | `null` / ≤ 40 字符 | 预留：分组标题字体 |
| group | `font_scale` | `0.8..1.5`，默认 `1` | 预留：整组字号倍率 |
| group | `icon` | `null` / ≤ 16 字符 | 预留：标题前的小图标或短标记 |
| group | `collapsed` | 布尔，默认 `false` | 预留：默认折叠成只留帽子 |
| task | `tone` | `null` / `1..8` | 预留：单条任务的标记色 |
| task | `font_scale` | `0.8..1.5`，默认 `1` | 预留：单条任务字号 |
| task | `pin` | 布尔，默认 `false` | 预留：置顶显示 |

几条约定，前端照此预期即可：

1. **写严格**。`PATCH` 的 `style` 只认上表字段：未知键报 `UNKNOWN_FIELD`，值越界报 `BAD_STYLE`，拒绝时不改任何数据。
2. **写是部分合并**。只传 `{tone: 3}` 不会把 `accent`、`icon` 清空，前端不用回传全部字段。
3. **读宽容**。手工改坏（`tone: 99`、`accent: "blue"`、塞了不认识的键）不会挡住启动：坏字段退回默认值、好字段保留，问题写进 `warnings()`（`BAD_STYLE` / `BAD_STYLE_FIELD`）。
4. **`tone = null` 不是「没颜色」**，而是「交给前端按 `group_id` 稳定取色」：同一个分组永远同一个颜色，拖动、重排都不会变色。规则在 `web/js/ui/view.js` 的 `toneOf()`；若 `accent` 有值则以 `accent` 为准（`accentOf()`）。
5. **为什么现在就预留**。这些字段大多还没参与渲染，但结构先落下来，将来加字体、图标、折叠只改前端读法，不用再迁移数据文件，也不会出现「前端想要的字段后端不认」。
6. **schema v1 → v2 只多了 `style`**：老文件加载时自动补默认值，不需要手工迁移。

## 归档（`data/archive.json`）：主文件只留最近各 30 条

「已完成」「已删除」都是软状态，点错了能撤回来，但会一直攒着。不加控制的话，几年后主文件会变成几千条已完成记录——启动要读、每次保存要写、每次备份要传，全是无用负担。

所以设了上限，写死在 `store.mjs` 顶部：

| 常量 | 值 | 含义 |
|---|---|---|
| `KEEP_DELETED` | 30 | 主文件里最多留 30 条已删除（按 `deleted_at` 新→旧） |
| `KEEP_COMPLETED` | 30 | 主文件里最多留 30 条已完成（按 `completed_at` 新→旧） |

超出的条目**不会丢**，它们被追加进 `data/archive.json`（append-only，只增不改），主文件里随即移除。这样：

- 主文件永远小：最近的东西都在，历史长尾在归档里；
- 回收站永远是"最近 30 条"，不会变成一个翻不完的列表；
- 备份更省：每小时/每次修改传的都是那份小文件。

归档文件结构：

```json
{
  "schema_version": 1,
  "created_at": "2026-12-10T08:00:00.000Z",
  "updated_at": "2026-12-10T09:12:31.000Z",
  "records": [
    {
      "reason": "deleted",
      "archived_at": "2026-12-10T09:12:31.000Z",
      "source_at": "2026-12-03T18:20:00",
      "group_name": "收集箱",
      "task": { "...原样一条 task..." }
    }
  ]
}
```

`reason` 只有 `deleted` / `completed` 两种；`source_at` 是它当初被删除/完成的时刻（在 `task.deleted_at` / `task.completed_at` 里）；`group_name` 是当时的组名快照，组后来被删了也还能看懂这条属于哪儿。

几条硬规矩：

1. **先写归档，再删内存**。归档写失败就整轮放弃裁剪（宁可主文件大一点，也不让数据凭空消失）。删组不走归档也不动档案：组内条目一律打上软删除标记、`group_id` 改到收集箱，行数一条不少（详见下面「已知取舍」里的「删组不连坐、只搬家」）。
2. **原子写**。临时文件 + `rename`，中途断电不会留下半个 JSON。
3. **坏文件不静默丢**。加载时若 JSON 损坏，把它改名成 `archive.corrupt-<时间戳>.json` 留档，然后从空归档重新开始，并打一条 WARN。
4. **不参与启动校验**。归档是冷数据，读它不阻塞启动；`GET /api/archive` 只看统计。

云端对应一份 `archive/YYYY_MM_DD.json`（**每天最多一份**）：

- 每次启动检查一次云端有没有"今天"的那份：有就跳过（`skipped: "already-today"`），没有才上传；
- 上传后立刻 GET 读回、比对 sha256（云端校验），再删掉其它日期的归档文件——远端只留一份，不滚版本；
- 归档为空（`records === 0`）时连请求都不发；`POST /api/sync/archive` 可以手动催一次（`{force:true}` 覆盖当天那份）。

## 文档里几处没写死，我这样定了

写代码总会撞上文档的缝隙，这几条是明确取舍，前端照此预期即可：

1. **软删除与序号**。删除、撤销都不动 `sort_index`，所以撤销能回原位，期间序号会出现被占用的“空号”。一旦发生拖拽/跨组移动，整组重排：活任务 `1..k`，已软删的顺延 `k+1..`。因此校验只保证「组内唯一」，重排后才保证「严格连续」。
2. **删组不连坐、只搬家**。任何分组都能删：组内未删除的条目先打 `deleted_at`（不改 `status`，完成仍是完成），已删除的保持原样，全部把 `group_id` 改成 `0`（收集箱）后接进收集箱末尾并重排。于是删组等价于「把整组倒进回收站」，逐条撤销或整组撤销都能回来，`group_id` 也不会悬空。分组对象本身仍是硬删（软删只作用于任务）。
3. **ID 不复用**。生成时做同毫秒碰撞检测；跨重启理论上需「同一毫秒 + 同一 4 位后缀」才可能撞（约 1/167 万），未额外记录已作废 ID 表，以保持文件结构不变。
4. **加载即修复**。手工改坏 JSON 不会让程序崩：结构问题自动修（缺字段、空串、序号重复、缺收集箱），语义问题降级到安全值（状态非法→normal、挂起无因→normal、悬浮任务→收集箱），全部写进 `warnings()`。任务不会静默丢失；唯一例外是缺 `task_id` 的条目（无法引用，只能跳过并警告）。
5. **时间只认本地 ISO**。`due_at` 仅接受 `YYYY-MM-DD` 与 `YYYY-MM-DDTHH:mm`，日期会做真实性校验（2 月 30 日直接拒）。其余时间字段由程序生成到秒。
6. **收集箱**。加载时若被改名会强制恢复为「收集箱」。允许在分组顺序里拖动，但不允许改名、删除。

## 云端备份（坚果云 WebDAV）

本地永远是唯一权威数据源，云端只当"只发不读"的异地副本。当前只在推送，不自动回拉。

**配置**：复制 `config.example.json` 为 `config.local.json` 并填凭据 —— 这个文件已在 `.gitignore` 里，不会进版本库。也可以用环境变量 `WEBDAV_URL` / `WEBDAV_USER` / `WEBDAV_PASS` 覆盖（优先级：命令行 > 环境变量 > 配置文件 > 默认值）。缺凭据时自动降级为只本地运行，服务照常启动。

**云端目录**（`remoteRoot` 默认 `task-backup`）：

```
latest.json                       每次推送都覆盖，手机端只读这个
latest.meta.json                  同一次推送的元信息（导出时间/设备/sha256/计数）
hourly/2026_12_09____15.json      每天 6:00-23:00 每小时一份，保留最近 7 天
mod/2026_12_09____15_56_15.json   每次本地修改一份，保留最新 100 份
archive/2026_12_10.json           归档文件，每天最多一份，远端只留一份
```

两个目录都是扁平的，文件名就是时间：`年_月_日` + 4 个下划线 + `时`（修改快照再补 `_分_秒`）。固定宽度让字典序等于时间序，清理时不用解析 JSON，按文件名排就行。

**触发**：`store` 的每次变更 → 防抖 2s → 推一份 `modify`；每小时槽位（每 30s 检查一次）→ 补推一份 `hour`；退出时再推一份。小时快照不靠"整点瞬间"，而是"这一小时的槽位还没推过就补"，所以电脑睡眠/定时器漂移不会漏。

归档另走一条更慢的线：**每次启动检查一次**云端有没有今天的那份（`archive/2026_12_10.json`），没有才上传，有就跳过——所以一天最多一次，不会因为反复重启把免费额度刷完。

**恢复**（手动，不接业务）：

```powershell
# 先看一眼云端有什么
curl.exe -s -u "$env:WEBDAV_USER:$env:WEBDAV_PASS" -X PROPFIND -H "Depth: 1" https://dav.jianguoyun.com/dav/task-backup/

# 用最新快照覆盖本地（会先把当前数据备份成 tasks.json.before-restore-<时间>.json）
curl.exe -s -X POST -H "content-type: application/json" `
  --data-raw '{"confirm":"REPLACE_LOCAL"}' http://127.0.0.1:8787/api/sync/pull
```

也可以指定历史版本：`{"confirm":"REPLACE_LOCAL","key":"hourly/2026_12_09____15.json"}` 或 `{"confirm":"REPLACE_LOCAL","key":"mod/2026_12_09____15_56_15.json"}`。`key` 只允许 `.json`，禁止 `..` 和绝对路径。

**一致性**：WebDAV 没有事务，`latest.json` 和 `latest.meta.json` 是两次独立 PUT，中间有几十毫秒的空窗。做法是让 meta 带上 `sha256`（本份内容的摘要）、`prev_sha256`（上一份的摘要）、`bytes`（字节数），然后**在读的时候校验**：

- `GET /api/sync/verify` 纯读一次，返回 `match`（sha256 是否一致）/ `bytesMatch` / `counts`，不改任何东西。
- `pull` 取到 `latest.json` 后自动比对 meta 的 sha256；不一致就说明撞上了写入窗口，重读一次；两次都不一致直接 `INTEGRITY_MISMATCH`(502) 拒绝覆盖本地，宁可失败也不写坏数据。
- 日常推送不产生任何额外请求，只有 verify/pull 才多读一个 meta 文件。

**单实例锁**：启动时先抢 `data/server.lock`，抢不到直接退出并打印占用者 pid，绝不两个进程同时写同一个 JSON。进程异常退出留下的锁，下次启动会自动识别"进程已不存在"并回收（只打一条 WARN）。

## 日志

分级、可插拔，模块只依赖 logger 对象，不关心日志落在哪。

```
2026-12-09 16:53:10.569 INFO  [sync] 云端备份校验 key=latest.json bytes=9748 match=true tasks=24
2026-12-09 16:53:09.823 DEBUG [api] 请求完成 method=GET path=/api/health status=200 ms=2
```

- **级别**：`debug` < `info` < `warn` < `error` < `silent`，默认 `info`。改法：`config.local.json` 里 `"log": {"level": "debug"}`，或 `--log debug`，或环境变量 `TASK_LOG_LEVEL=debug`。
- **落盘**：`data/logs/server-YYYYMMDD.log`，按天自动轮转，默认保留 14 天（`log.keepDays`，设 0 不清理）。该目录已加进 `.gitignore`。
- **两个 sink**：控制台 + 文件。要加远端/告警通道，只需 `log.addSink(fn)`，业务代码一行都不用改。
- **作用域**：`log.child('store')` → 行首 `[store]`，还会继续嵌套成 `[sync/webdav]`，查问题时一眼看出是谁说的。
- **脱敏**：键名命中 `password / token / secret / authorization / cookie ...` 的值一律写成 `***`，坚果云密码不会进日志。
- **性能**：热路径先 `log.isEnabled('debug')` 再拼日志内容，info 级别下 debug 分支只是一次数字比较，不产生字符串拼接和 IO。
- **健壮**：文件写失败（磁盘满、被占用）自动降级为只打控制台，业务不受影响；`--log silent` 可完全关掉。

## 文件

```
server/store.mjs   数据层（铁律全在这，含 30/30 裁剪）
server/archive.mjs 归档文件（append-only、原子写、坏文件留档）
server/api.mjs     HTTP 路由 + JSON 收发
server/static.mjs  静态文件托管（只给前端发文件，不碰业务）
server/index.mjs   启动入口（建日志 → 读配置 → 抢锁 → 开数据 → 起同步 → 监听 → 优雅退出）
server/config.mjs  配置加载与脱敏（命令行 > 环境变量 > config.local.json > 默认）
server/log.mjs     分级日志（多 sink、按天轮转、脱敏、作用域）
server/lock.mjs    单实例锁（pid + 心跳 + 陈旧回收）
server/webdav.mjs  WebDAV 客户端（Basic Auth、原子替换、PROPFIND 解析）
server/sync.mjs    快照调度（小时槽位、时间戳命名、按文件名滚动清理、读时校验、灾难恢复、归档日推送）
server/test.mjs    42 个用例：铁律、操作语义、持久化、损坏恢复、HTTP、锁、同步、日志、归档
data/tasks.json    运行时生成，首次启动自动建库（只留最近各 30 条已完成/已删除）
data/archive.json  归档文件，超出的已删除/已完成条目追加到这里
data/sync-state.json  同步状态（小时槽位、修改快照计数、上次归档日期），丢了只会让清理时机重算
data/logs/         运行日志（按天轮转，已 gitignore）
config.example.json   配置模板（可提交）
config.local.json     本地凭据（已 gitignore，勿提交）
web/               前端（见 docs/web.md）
```

