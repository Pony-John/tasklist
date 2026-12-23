# 更新记录

版本号与 git tag 一致（`v1.0.4` ↔ `1.0.4`）。每版发布说明原文在 [docs/releases/](docs/releases)。

## 未发布 · 仓库整理

- 目录归位：4 个 `RELEASE-*.md` 移入 `docs/releases/`；`server/README.md`、`web/README.md`、
  `packaging/linux/README-build.md` 统一移入 `docs/`；根目录补 `README.md`（GitHub 首页不再空白）。
- 新增本文件汇总历史改动，新增 `.editorconfig` 统一缩进与换行。
- `package.json` 补 `engines` / `repository` / `license`，修正 `npm test`：
  `node --test server/test.mjs` 只会报 1 个用例，改为直接跑 `node server/test.mjs`（42 条）。
- 行为、数据格式、界面零改动；后端 42 条断言仍全绿。

## 1.0.4

- 修 `{"ok":false,"error":{"code":"NO_ROUTE"}}`：装了解压包，8287 上应答的却是旧副本。启动器现在会识别端口上跑的是哪一份，
  必要时打印对方路径并停掉它，由新包接管。
- `doctor` / `status` 点名缺失文件；`app/web` 被删时 `GET /` 返回 503 中文说明而不是空 404。
- 不再为老内核留兼容层（龙芯浏览器 3.4.2082.1 = Chromium 138）。

## 1.0.3

- 「+ 新建任务」条默认整条收起（`max-height:0`），悬停分组才弹出：0 → 80px、上边框渐显、整体下落 4px，0.18s；
  按钮高度 26 → 52px。触屏用 `@media (hover: none)` 常驻。
- 启动器 `ensure_config`：`~/.tasklist/config.local.json` 缺失时自动生成兜底配置，
  修掉 .deb 装完直接点图标、数据落进程序目录的问题。

## 1.0.2

- 任务名 14 → 17px，勾选热区 34 → 38、圆环 20 → 22、行内边距 7 → 9，整体同步放大。
- 「编辑 / 挂起 / 删除」改为绝对定位悬浮覆盖：静止时不可见也不占宽，任务名可用满整行；
  悬停时右侧浮出同色渐变遮罩，按钮 32px 与首行垂直对齐，遮罩 `pointer-events:none` 不挡拖拽。

## 1.0.1

- 运行时 Node 20 → **16.20.2**（Node 18/20 的 arm64 二进制要求 glibc ≥ 2.28，麒麟只有 2.23；Node 16 只要 2.17）。
  新增 `server/fetch-node.mjs` 垫片补 `fetch`，业务代码无感。
- 撤掉 1.0 为老浏览器做的四处兼容替换，回到原生 `<dialog>` + `showModal()`、`color-mix()`、`conic-gradient()`、
  `replaceChildren()`；删掉 `ui/accent.js`。
- 安装脚本：`tasklist` 找不到时补 `~/.local/bin` 软链与 PATH 提示；启动前 `node -v` 自检，失败直接打印 `ldd --version`。

## 1.0.0

- 首个可在麒麟机器上「拷过去就能跑」的封闭包：自带 Node 运行时、不需要 root、不需要 npm、登录静默自启、桌面双击打开。
- 分组卡片不再显示备注（`group.note` 字段保留）；任务圆圈与标题首行严格垂直居中。
- 删除非空分组：组内条目全部软删除并搬进收集箱，可整组就地撤销。
- 归档：主文件只留最近各 30 条已完成/已删除，溢出进 `archive.json`，每天最多上传一次云端。

## 0.1 – 0.8.2

早期迭代（分组、三态、拖拽排序、回收站、撤销、emoji 图标、主题色、WebDAV 同步）见
`git log --oneline v0.1..v0.8.2`，对应发布说明已并入本文件之前的版本条目。
