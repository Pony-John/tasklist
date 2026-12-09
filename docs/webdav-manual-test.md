# 坚果云 WebDAV 手动测试清单

> 目的：在写任何代码之前，先用命令行把「建目录 / 上传 / 读回校验 / 覆盖 / 原子改名 / 列目录 / CORS」跑一遍。
> 全部命令都在 PowerShell 7 下、用 Windows 自带的 `curl.exe` 执行，一条一条粘贴即可。

---

## 0. 先准备三样东西

| 项 | 值 | 说明 |
|---|---|---|
| 用户名 | **你的坚果云注册邮箱** | 不是昵称，不是手机号 |
| 密码 | **应用密码** | 不是账号登录密码 |
| 服务地址 | `https://dav.jianguoyun.com/dav` | 末尾的 `/dav` 不能省，也不要重复写 |

先设两个环境变量（不要写进任何 `.ps1` / `.js` 文件，那些文件会进 git）：

```powershell
$env:NUTSTORE_USER = "你的坚果云注册邮箱"
$env:NUTSTORE_PASS = "应用密码"

$U = "https://dav.jianguoyun.com/dav"
$A = "$($env:NUTSTORE_USER):$($env:NUTSTORE_PASS)"
```

以后所有命令里统一用 `-u "$A"`。

**第一件事先确认用户名。** 如果填错，后面每一条都会返回 401，容易误判成"服务不可用"。

---

## 1. 连通性：PROPFIND 根目录（1 次请求）

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" -X PROPFIND -H "Depth: 0" "$U/"
```

预期 **207**。

`207 Multi-Status` 是 WebDAV 的正常响应，不是错误。返回 401 说明用户名/密码有问题，先解决这一条，别往下走。

---

## 2. 看根目录里有什么（1 次请求）

```powershell
curl.exe -s -u "$A" -X PROPFIND -H "Depth: 1" "$U/" | Select-String "href"
```

预期 207，并列出你坚果云根目录下的文件夹（`href` 里是路径）。

**注意：`/dav/` 下面直接就是你的文件，不存在"我的坚果云"这一层。** 所以你的文件夹 `work` 对应 `/dav/work`，不要写成 `/dav/我的坚果云/work`。这一步就是用来确认这件事的。

---

## 3. 建目录：MKCOL 逐级创建（4 次请求）

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" -X MKCOL "$U/task-backup"
curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" -X MKCOL "$U/task-backup/hourly"
curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" -X MKCOL "$U/task-backup/hourly/2026-12-09"
curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" -X MKCOL "$U/task-backup/mod"
```

预期：第一次 **201**，重复执行 **405**。

`405` 在这里是"目录已存在"，不是故障。**MKCOL 只能建一级，父目录必须先存在**，所以上面是三级分开建，不能一次写成 `task-backup/hourly/2026-12-09`。

---

## 4. 上传真实数据：PUT（1 次请求）

用你项目里真实的那份 `data/tasks.json`（当前 9,724 字节）：

```powershell
$f = "C:\Users\topfeel\DoubaoWork\chats\2026-12-04\new-chat\data\tasks.json"

curl.exe -s -o NUL -w "%{http_code} %{size_upload}`n" -u "$A" `
  -X PUT -H "Content-Type: application/json; charset=utf-8" `
  --data-binary "@$f" "$U/task-backup/latest.json"
```

预期 **201 9724**。

两个细节：
- `--data-binary` 前面的 `@` 不能省，它表示"文件内容原样作为请求体"；用 `-d` 会把内容当表单处理。
- 路径必须是 `.json` 结尾的普通文件名，不要带空格或英文句点结尾（坚果云会拒）。

---

## 5. 读回并校验：GET + SHA256（1 次请求）

```powershell
curl.exe -s -u "$A" "$U/task-backup/latest.json" -o "$env:TEMP\latest-readback.json"

Get-FileHash -LiteralPath $f -Algorithm SHA256
Get-FileHash -LiteralPath "$env:TEMP\latest-readback.json" -Algorithm SHA256
```

**两个 Hash 必须完全一致。** 这是"上传没有被改坏、没有被截断"的唯一硬证据。不一致就先别往下走。

---

## 6. 看响应头：HEAD（1 次请求）

```powershell
curl.exe -s -I -u "$A" "$U/task-backup/latest.json"
```

重点看三个：

| 头 | 含义 | 你的预期 |
|---|---|---|
| `Content-Length` | 字节数 | 9724 |
| `Last-Modified` | 最后修改时间（**GMT**） | 刚刚 |
| `ETag` | 内容指纹 | 存在 |

`ETag` 很有用：手机端或定时任务可以用它判断"云端这份是不是变过"，省一次下载。

---

## 7. 覆盖测试：验证"滚动覆盖"真的生效（2 次请求）

造一份"改过一个字段"的副本，再 PUT 同一个路径：

```powershell
$j = Get-Content -LiteralPath $f -Raw -Encoding utf8 | ConvertFrom-Json
$j | Add-Member -NotePropertyName "_probe" -NotePropertyValue (Get-Date -Format o) -Force
$probe = "$env:TEMP\tasks-probe.json"
$j | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $probe -Encoding utf8

curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" `
  -X PUT -H "Content-Type: application/json; charset=utf-8" `
  --data-binary "@$probe" "$U/task-backup/latest.json"

curl.exe -s -I -u "$A" "$U/task-backup/latest.json"
```

预期 **204**（覆盖成功；新建才是 201），`Last-Modified` 变了，`Content-Length` 也变了。

这一步通了，你的"同名覆盖 = 自动滚动、不用写删除代码"就成立了。

---

## 8. 原子覆盖：PUT 到 `.tmp` 再 MOVE（3 次请求）

这是整份清单里**最重要**的一条。直接 PUT 覆盖正式文件，中途断网会留下半截 JSON；正解是先写临时文件，再让服务端做一次原子改名：

```powershell
# 8.1 先写 .tmp
curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" `
  -X PUT -H "Content-Type: application/json; charset=utf-8" `
  --data-binary "@$probe" "$U/task-backup/latest.json.tmp"

# 8.2 让服务端把 .tmp 改名覆盖正式文件
curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" `
  -X MOVE -H "Destination: $U/task-backup/latest.json" -H "Overwrite: T" `
  "$U/task-backup/latest.json.tmp"

# 8.3 复核
curl.exe -s -I -u "$A" "$U/task-backup/latest.json"
```

预期：201 → 201（或 204）→ 200，最后 `Content-Length` 等于 `$probe` 的大小，且 `.tmp` 不再存在。

两个必须注意的点：
- `Destination` 必须是**完整的绝对 URL**，不能只写路径。
- `Overwrite: T` 表示允许覆盖；不带这个头默认是 `F`，目标存在时 MOVE 会失败（412）。

---

## 9. 列目录：验证"能列出 7 天 133 份"（1 次请求）

```powershell
curl.exe -s -u "$A" -X PROPFIND -H "Depth: 1" "$U/task-backup/hourly/2026-12-09" | Select-String "href"
```

预期看到该目录下的文件列表。

坚果云单次 PROPFIND 最多返回 750 个对象，你的 133 份远低于这个数，不需要分页。

如果想验证"归档层"：再建两个日期目录（`2026-12-10`、`2026-12-11`），各放 1 个文件，再对 `hourly` 做一次 `Depth: 1`，就能看到"按日期分目录"的结构长什么样。

---

## 10. CORS 检查：决定你手机端的形态（1 次请求）

```powershell
curl.exe -s -D - -o NUL -u "$A" -H "Origin: http://localhost:8080" "$U/task-backup/latest.json"
```

**预期：响应头里没有 `Access-Control-Allow-Origin`。**

这条结果直接决定你以后怎么写手机端：

| 手机端形态 | WebDAV 能不能直连 | 原因 |
|---|---|---|
| 原生 App / Capacitor 打包 App | ✅ 能 | 不受浏览器同源策略约束 |
| 网页（H5）/ 网页套壳 | ❌ 不能 | 没有 CORS 头，`fetch` 会被拦 |
| 网页 + 一个转发代理（Worker/Function） | ✅ 能 | 代理加 CORS 头再转发 |

如果你的手机端就是"网页"，这一步的结果意味着你**要么加一个十几行的代理，要么改用支持配 CORS 的对象存储**。现在知道，比写完界面才发现要省事得多。

---

## 11. 清理（2 次请求）

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" -X DELETE "$U/task-backup/latest.json.tmp"
curl.exe -s -o NUL -w "%{http_code}`n" -u "$A" -X DELETE "$U/task-backup/latest.json"
```

预期 **204**。目录 `task-backup` 可以留着，不影响后续开发；想清干净也可以用 DELETE 删目录（**注意：删目录是递归的，会连里面的东西一起删**）。

---

## 请求预算

上面全部跑一遍约 **20 次请求**，占免费版「30 分钟 600 次」的 **3%**。你正式运行时一天约 120 次，30 分钟最多 2～8 次，安全系数 100 倍，不用担心。

---

## 错误码对照

| 状态码 | 真正原因 | 怎么修 |
|---|---|---|
| 401 | 用户名/密码错 | 用了登录密码、邮箱写错、复制时带了空格 |
| 403 | 频率超限（30 分钟 600 次）或权限不足 | 等半小时再试；确认目录是你自己的 |
| 404 | 路径不存在 | 父目录没建（回到第 3 步） |
| 405 | MKCOL 目标已存在 / 方法不允许 | 这是"已存在"，正常 |
| 409 | 父目录不存在（Conflict） | 逐级 MKCOL |
| 412 | MOVE 时目标已存在但没带 `Overwrite: T` | 补上这个头 |
| 423 | 文件被锁定 | 坚果云客户端正在编辑这个文件，先关掉 |
| 507 | 空间/流量不足 | 看当月上传流量（免费版 1GB/月） |

---

## 开发时的等价写法（Node 22，仅作对照，不写进项目）

```js
const U = "https://dav.jianguoyun.com/dav";
const auth = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");

async function put(path, text) {
  const r = await fetch(`${U}${path}`, {
    method: "PUT",
    headers: { Authorization: auth, "Content-Type": "application/json; charset=utf-8" },
    body: text,
  });
  if (!r.ok) throw new Error(`PUT ${path} -> ${r.status}`);
}

async function move(from, to) {
  const r = await fetch(`${U}${from}`, {
    method: "MOVE",
    headers: { Authorization: auth, Destination: `${U}${to}`, Overwrite: "T" },
  });
  if (!r.ok) throw new Error(`MOVE ${from} -> ${to} : ${r.status}`);
}

// 原子覆盖：先写 .tmp，再改名
await put("/task-backup/latest.json.tmp", json);
await move("/task-backup/latest.json.tmp", "/task-backup/latest.json");
```

Node 22 自带 `fetch`，自定义 `method: "MOVE"` 和 `Destination` 头都能正常发出去，不需要引第三方 WebDAV 库。

---

## 建议的目录布局（贴合你的滚动需求）

```
/dav/task-backup/
  latest.json                       ← 每次写都覆盖；手机端只读这一个
  hourly/2026-12-09/06.json … 23.json
  hourly/2026-12-10/06.json … 23.json
  ...
  mod/0000.json … mod/0099.json     ← 100 份环形，本地记 cursor
```

三条设计说明：

1. **零删除滚动**：路径里带"日期/小时"，第 8 天写同名日期时自动顶掉第 1 天，不需要 DELETE、不需要 LIST。
2. **24:00 就是次日 0:00**：按 `6:00–23:00` 共 18 份更干净，否则这个点会重复写两次。
3. **`latest.json` 单独存在**：手机端只读这一个文件，不用列目录、不用挑最新，少一次请求，也少一类 bug。

---

## 跑完把结果贴给我

按编号贴每步的状态码就行（例如 `1:207 / 3:201,405 / 4:201 / 5:一致 / 7:204 / 8:201,201 / 10:无 CORS 头`）。我据此判断两件事：

- 能不能直接用真实数据覆盖写入（第 7、8 步决定加不加"先写 tmp 再 MOVE"）；
- 你的手机端要不要加代理（第 10 步决定）。

---

## 安全提醒（重要）

你贴出来的这串应用密码，**可以读写你整个坚果云账户**，不是"只读"。测试跑完后请立刻到：

`坚果云网页版 → 账户信息 → 安全选项 → 第三方应用管理 → 撤销该应用密码`

然后重新生成一个，只保存在环境变量或 `.env` 里，**不要写进任何会提交到 git 的文件**（`.env` 要加进 `.gitignore`）。
