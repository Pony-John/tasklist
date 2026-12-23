# 清单 · minimal-tasklist

单人单机的极简任务清单。零依赖 Node 服务 + 一个原生 HTML 页面 + 一个 JSON 文件——
没有数据库、没有 `npm install`、没有前端构建，`node server/index.mjs` 就是全部。

- **界面**：分组（emoji 图标 + 主题色）、任务三态、完成后 0.4s 落进已完成区（顶栏「显示已完成 / 隐藏已完成」总开关统一控制）、删除/完成 1.5s 就地撤销、顶栏回收站
- **数据**：`tasks.json` 是唯一事实来源；已完成与已删除各只留最近 30 条，溢出的追加到 `archive.json`
- **备份**：坚果云 WebDAV，按小时滚动覆盖、云端保留 7 天；归档文件每天最多上传一次

## 快速开始

Node ≥ 16 即可（发版包自带 16.20.2，为了兼容 glibc 2.23 的老麒麟；新版 Node 也能跑）。

```bash
git clone git@github.com:Pony-John/tasklist.git
cd tasklist
node server/index.mjs     # http://127.0.0.1:8787，数据默认写 ./data/tasks.json
node server/test.mjs      # 42 个断言，改完必须全绿
```

验收请用 `node server/test.mjs`。`node --test server/test.mjs` 只报 `# tests 1`——内置 runner 把整个文件当一个用例，
看着是绿的却看不出到底跑了多少条。

常用参数：`--port 9000`、`--data /path/tasks.json`、`--config /path/config.json`、`--sync 0|1`、`--log debug`。

## 本机开发环境（麒麟 ARM64）

- 仓库：`~/project/tasklist`；Node 16 运行时：`~/env/node/bin/node`（系统自带 node 4.x 跑不了 ESM）
- 启停：`tools/tasklist-dev.sh start|stop|restart|status|logs|open|doctor`
  （`~/.local/bin/tasklist` 软链指向它，终端里直接 `tasklist status` 即可）
- 开机自启：`~/.config/autostart/tasklist.desktop` → `Exec=/home/user/project/tasklist/tools/tasklist-dev.sh start`
- 数据 / 配置 / 日志：`~/.tasklist/`，与仓库完全分离
- 脚本里的仓库路径和 Node 路径都相对自身或 `$HOME` 推导（可用 `TASKLIST_NODE` 覆盖），仓库搬家只需更新软链和 autostart

## 目录

```
server/           后端（零依赖 ESM）：api / store / archive / sync / webdav / static / log / lock
web/              前端（原生 JS/CSS）：js/core 四层解耦，js/ui 各视图模块
packaging/linux/  Linux 发布包“源码”：bin/tasklist 启动器、install.sh、uninstall.sh、README.txt、图标
tools/            构建：build-release.ps1（打 tar.gz）、build-deb.mjs（打 .deb）、normalize-tar.mjs；
                  tasklist-dev.sh（本机开发启动器，直接跑仓库源码）
docs/             文档；源码目录里不再藏 README
data/             开发时的默认数据目录（.gitignore 只放行 .gitkeep）
config.example.json   配置样例；真实配置在 ~/.tasklist/config.local.json，不入库
package.json      只有元信息和 scripts，没有依赖
```

## 文档

| 文档 | 内容 |
|---|---|
| [docs/server.md](docs/server.md) | 后端实现：数据层铁律、REST 接口、归档、WebDAV 同步、日志 |
| [docs/web.md](docs/web.md) | 前端实现：四层结构、主题与外观、各交互的实现细节 |
| [docs/packaging.md](docs/packaging.md) | 打包发布：产物构成、版本号出现的位置、tar/deb 怎么出 |
| [docs/webdav-manual-test.md](docs/webdav-manual-test.md) | 坚果云 WebDAV 手工验证清单（10 步） |
| [docs/releases/](docs/releases) | 每个版本的发布说明原文 |
| [CHANGELOG.md](CHANGELOG.md) | 一页看完所有版本改了什么 |

## 数据在哪

- 开发直接跑：`./data/tasks.json`、`./data/archive.json`
- 安装版跑：数据 `~/.tasklist/data/`，配置 `~/.tasklist/config.local.json`，日志 `~/.tasklist/logs/`
- 换位置：命令行 `--data`，或改配置里的 `dataFile` / `archiveFile`

## 发布

```powershell
pwsh -NoProfile -File tools/build-release.ps1 -Version 1.0.5   # 产物在 dist/
node tools/build-deb.mjs                                       # .deb，在 Linux 上打
```

版本号出现的位置见 [docs/packaging.md](docs/packaging.md)，改版时逐处对齐。
