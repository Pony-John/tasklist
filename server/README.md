# 极简任务清单 · 后端实现说明

对照 data-layer README v1。数据只存事实，前端随便怎么画；这一层只负责内存状态、铁律校验、原子落盘。

## 跑起来

```powershell
cd C:\Users\topfeel\DoubaoWork\chats\2026-12-04\new-chat
node server/index.mjs                 # http://127.0.0.1:8787，数据写 data/tasks.json
node server/index.mjs --port 9000     # 换端口
node server/index.mjs --data D:\x.json # 换数据文件
node --test server/test.mjs           # 20 个用例
```

同一个地址就是前端页面：浏览器打开 `http://127.0.0.1:8787/`。接口在 `/api/*`，其余路径由 `static.mjs` 托管 `web/` 目录。

零依赖，不需要 `npm install`。Node ≥ 18（本机 22.23）。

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
| POST | `/api/groups` | `{name, note?}` |
| PATCH | `/api/groups/:id` | `{name?, note?}` |
| DELETE | `/api/groups/:id` | 非空 409；收集箱 409 |
| PUT | `/api/groups/order` | `{ids: [...]}` 必须含全部分组 |
| GET | `/api/tasks?group_id=&include_deleted=1` | 任务列表 |
| POST | `/api/tasks` | `{title, group_id?, due_at?, note?}` |
| PATCH | `/api/tasks/:id` | `{title?, group_id?, index?, due_at?, note?, status?, suspend_reason?}` |
| DELETE | `/api/tasks/:id` | 软删除 |
| POST | `/api/tasks/:id/restore` | 撤销软删除 |
| PUT | `/api/tasks/:id/status` | `{status, suspend_reason?}` |
| POST | `/api/tasks/:id/move` | `{group_id, index?}` 跨组移动 |
| PUT | `/api/tasks/order` | `{group_id, ids}` 覆盖该组全部活任务 |

错误码：`BAD_TITLE` `BAD_NAME` `BAD_STATUS` `MISSING_REASON` `BAD_DATE` `BAD_ORDER` `BAD_INDEX` `UNKNOWN_FIELD` `GROUP_NOT_FOUND` `TASK_NOT_FOUND` `GROUP_NOT_EMPTY`(409) `INBOX_PROTECTED`(409) `TASK_DELETED`(409) `BAD_JSON` `SCHEMA_TOO_NEW`。

## 数据层方法（store.mjs）

分组：`listGroups` `getGroup` `createGroup({name,note})` `updateGroup(id,{name,note})` `deleteGroup(id)` `reorderGroups(ids)`

任务：`listTasks({group_id,include_deleted})` `getTask` `createTask` `updateTask` `setStatus(id,status,reason?)` `suspendTask(id,reason)` `resumeTask(id)` `deleteTask` `restoreTask` `moveTask(id,toGroupId,index?)` `reorderTasks(groupId,ids)`

其他：`snapshot()` `validate()` `flush()` `close()` `stats()` `warnings()` `onChange(fn)` `file`

## 文档里几处没写死，我这样定了

写代码总会撞上文档的缝隙，这几条是明确取舍，前端照此预期即可：

1. **软删除与序号**。删除、撤销都不动 `sort_index`，所以撤销能回原位，期间序号会出现被占用的“空号”。一旦发生拖拽/跨组移动，整组重排：活任务 `1..k`，已软删的顺延 `k+1..`。因此校验只保证「组内唯一」，重排后才保证「严格连续」。
2. **删组连坐**。组内只剩软删任务时允许删组，这些任务随组一起从数组移除，避免 `group_id` 指向不存在的组。分组对象本身是硬删（文档也把软删限定在任务上）。
3. **ID 不复用**。生成时做同毫秒碰撞检测；跨重启理论上需「同一毫秒 + 同一 4 位后缀」才可能撞（约 1/167 万），未额外记录已作废 ID 表，以保持文件结构不变。
4. **加载即修复**。手工改坏 JSON 不会让程序崩：结构问题自动修（缺字段、空串、序号重复、缺收集箱），语义问题降级到安全值（状态非法→normal、挂起无因→normal、悬浮任务→收集箱），全部写进 `warnings()`。任务不会静默丢失；唯一例外是缺 `task_id` 的条目（无法引用，只能跳过并警告）。
5. **时间只认本地 ISO**。`due_at` 仅接受 `YYYY-MM-DD` 与 `YYYY-MM-DDTHH:mm`，日期会做真实性校验（2 月 30 日直接拒）。其余时间字段由程序生成到秒。
6. **收集箱**。加载时若被改名会强制恢复为「收集箱」。允许在分组顺序里拖动，但不允许改名、删除。

## 文件

```
server/store.mjs   数据层（铁律全在这）
server/api.mjs     HTTP 路由 + JSON 收发
server/static.mjs  静态文件托管（只给前端发文件，不碰业务）
server/index.mjs   启动入口（参数、组装、信号、优雅退出）
server/test.mjs    20 个用例：铁律、操作语义、持久化、损坏恢复、HTTP
data/tasks.json    运行时生成，首次启动自动建库
web/               前端（见 web/README.md）
```
