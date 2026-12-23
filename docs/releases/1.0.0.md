# 清单 1.0 · 发布说明

**一句话**：这是一个能在你办公电脑（飞腾腾锐 D2000 / 8GB / 银河麒麟 V10 桌面 / ARM64）上"拷过去就能跑"的封闭包——自带 Node 运行时、一个命令启动、登录后静默自启、桌面双击打开，不需要 root，不需要 npm。

---

## 1. 这个包里有什么

```
tasklist-1.0.0-linux-arm64/
├── install.sh              安装（含可选的坚果云账号录入、桌面图标、开机自启）
├── uninstall.sh            卸载（默认保留数据）
├── README.txt              一页纸使用说明
├── VERSION                 版本标记
├── bin/tasklist            唯一入口：open / start / stop / status / logs / doctor
├── runtime/node/bin/node   Node 20.19.5（linux-arm64 官方构建，未改一行）
├── assets/icon.png         桌面图标
└── app/
    ├── server/*.mjs        后端（不含测试、种子、开发文档）
    └── web/                前端（原生 JS，无构建步骤）
```

不放进包里的东西：`server/test.mjs`、`server/seed.mjs`、所有 README、`config.local.json`、任何账号密码。凭据只在你本机的 `~/.tasklist/config.local.json`（权限 600）。

## 2. 安装（在这台麒麟机器上，只做一次）

```bash
# 把目录放到一个固定位置，例如 ~/清单-1.0
cd ~/清单-1.0
sh install.sh
```

`install.sh` 会依次：

1. 校验运行时能否执行（架构、glibc）；
2. 建 `~/.tasklist/{data,logs}`，可选录入坚果云 WebDAV 账号（直接回车即跳过）；
3. 生成桌面图标「任务清单」、`~/.config/autostart/tasklist.desktop`（登录后静默起服务，不弹窗）、`~/.local/bin/tasklist`；
4. 打印一次体检结果。

如果要更稳的后台托管（崩溃自动重启），用：

```bash
sh install.sh --systemd
```

没有 systemd 的桌面环境会自动退回 autostart 方式。

## 3. 日常使用

| 操作 | 做法 |
|---|---|
| 打开 | 双击桌面「任务清单」，或终端 `tasklist` |
| 只启动（不弹浏览器） | `tasklist start` |
| 停止 | `tasklist stop` |
| 看状态 | `tasklist status` |
| 看日志 | `tasklist logs` |
| 体检 | `tasklist doctor` |

数据位置：`~/.tasklist/data/tasks.json`（唯一数据源）、`archive.json`（30/30 之外的归档）、`logs/`（分级日志，保留 14 天）。

## 4. 1.0 相对 0.8.2 改了什么

**先补上 0.9 的三项**（这一版才正式提交）：

- 卡片上不再显示分组备注（`group.note` 字段仍在，只是不画）；
- 任务圆圈与标题首行严格垂直居中（外边距 `-4px`，三种行高实测 delta = 0）；
- 删除非空分组时，组内全部条目标记软删除并搬进收集箱，可就地整组撤销（2.4 秒）。

**1.0 新增的是"能不能在另一台机器上跑"**：

| 风险点 | 处理 |
|---|---|
| 系统可能没有 Node，或版本太旧 | 打包官方 Node 20.19.5 arm64；启动脚本优先用包内运行时，不碰系统 Node |
| 麒麟 V10 glibc 版本 | 官方构建要求 glibc ≥ 2.28；麒麟 V10 桌面为 2.28 / 2.31，满足；`doctor` 会打印实际版本 |
| 浏览器可能是 Firefox 78 ESR / 旧 Chromium | 去掉 `<dialog>`、`color-mix()`、`conic-gradient()`、`replaceChildren()` 四处新特性依赖，全部改为老浏览器可用的实现 |
| 命令行入口太"开发者" | 收敛成 `tasklist` 一个命令；桌面图标、autostart、`~/.local/bin` 软链由安装脚本生成 |
| 账号密码容易被提交 | 凭据只写本机 `~/.tasklist/config.local.json`（600），安装包与仓库都不含 |
| 双开/重复启动 | 后端实例锁 + 启动脚本先探 `/api/health`，已在跑就直接复用 |

## 5. 兼容矩阵（实测与推断）

| 组件 | 目标 | 说明 |
|---|---|---|
| CPU / 架构 | aarch64 | 包内运行时是 linux-arm64，其它架构会提示但可继续用系统 Node 18+ |
| glibc | ≥ 2.28 | 麒麟 V10 桌面：2.28（部分平台）/ 2.31（其它平台） |
| Node | 20.19.5（包内）或系统 ≥ 18 | 代码用到全局 `fetch`（WebDAV 客户端），Node 16 及以下不行 |
| 浏览器 | Firefox ≥ 78 / Chromium ≥ 90 | 界面无构建、ES module；旧 Chromium 84 以下 flex `gap` 失效（版面挤，但功能可用） |
| 内存 | 8GB 足够 | 服务常驻约 40–60MB |

## 6. 已验证 / 未验证（诚实清单）

**已在开发机与一台 Linux x64 云主机上验证**：

- 后端 42/42 测试通过；
- 安装脚本在 `HOME=/tmp/...` 的干净环境里跑通（含"跳过云端备份"路径、`--systemd` 不可用时的回退）；
- `tasklist start / status / stop` 全链路：启动 → `/api/health` 200 → 状态行 → SIGTERM 收尾 → 锁释放；
- 新弹窗（遮罩层）在现代 Chrome 下打开/ESC 关闭、无异常；
- 台架测试用的是 x64 Node（把包内 node 换成系统 node 的软链），**arm64 运行时本身未在麒麟机器上实跑**——这一步只能到你那台机器上完成。

**没验证、需要你首跑时留意**：

- 麒麟自带浏览器对 CSS `gap`、`backdrop-filter` 的具体支持程度；
- UKUI 对 `~/.config/autostart` 的识别（若不生效，双击桌面图标即可，之后服务会常驻）；
- 坚果云 WebDAV 在该网络环境下的连通性（`install.sh` 里没做联网测试，避免安装被网络卡住）。

## 7. 首跑检查（30 秒）

```bash
cd ~/清单-1.0
sh install.sh
tasklist doctor          # 看 node / glibc / 浏览器 / 端口
tasklist                 # 起服务并开浏览器
```

页面能打开、能新建一条任务、刷新后还在 → 1.0 就位。

出问题时的顺序：`tasklist logs` → `~/.tasklist/logs/launcher.log` → `tasklist doctor`。

## 8. 回滚

- 代码回滚：把旧版本目录换回来即可，数据格式仍是 schema 2，兼容 0.8.x；
- 数据回滚：`~/.tasklist/data/tasks.json` 每次原子写入前都有 `.bak`，配合坚果云 `hourly/` 与 `mod/` 的滚动备份；
- 彻底卸载：`sh uninstall.sh`（保数据）或 `sh uninstall.sh --purge`（连数据删，二次确认）。

## 9. 关于"正式发布"

本仓库当前**没有配置 git remote，也没有安装 `gh`**，所以这次"发布"落在本地：

- git 提交 +  annotated tag `v1.0.0`；
- 生成 `dist/tasklist-1.0.0-linux-arm64.tar.gz` 与 `dist/SHA256SUMS.txt`。

要发到 GitHub Release，需要先有远端仓库并登录 `gh`：

```bash
git remote add origin <你的仓库地址>
git push -u origin main --tags
gh release create v1.0.0 dist/tasklist-1.0.0-linux-arm64.tar.gz \
  --title "清单 1.0 · Linux ARM64" --notes-file RELEASE-1.0.md
```
