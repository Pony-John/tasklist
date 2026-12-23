# Linux 发布包（维护者说明）

给最终用户的包只包含运行必需物；这个目录是它的"源码"。

```
packaging/linux/
├── bin/tasklist      唯一入口（open/start/stop/status/logs/doctor）
├── install.sh        安装：运行时校验、~/.tasklist、图标、autostart、systemd(可选)、PATH
├── uninstall.sh      卸载（默认保数据）
├── README.txt        随包发给用户的一页纸
└── assets/icon.png   桌面图标 256×256
```

## 构建

```powershell
# 需要先把 node-v16.20.2-linux-arm64.tar.xz 放到 .tmp/node/
pwsh -NoProfile -File tools/build-release.ps1 -Version 1.0.1 -NodeVersion 16.20.2
```

脚本会：
1. 校验运行时 tarball 的官方 SHA256（16.20.2：`e88d86...b770c4`）；
2. 只解出 `bin/node` 与 `LICENSE`（绕开 Windows 无法解软链）；
3. 固定包内所有文件的 mtime 后再打包。

产物：

```
dist/tasklist-1.0.1-linux-arm64.tar.gz
dist/SHA256SUMS.txt
```

`dist/` 已在 `.gitignore` 里，不入库。

## 设计约束（改之前先看）

- 目标机器是 **ARM64 + glibc 2.23 左右 + 龙芯浏览器 3.4（Chromium 138）**：
  - 运行时必须 **glibc ≤ 2.17 依赖**，所以是 Node 16.20.2（Node 18/20 要 2.28）；
  - 脚本只用 POSIX sh，不依赖 bash 4、python、curl；需要 HTTP 探测的地方一律用包内 node。
- Node 16 没有全局 `fetch`：`server/fetch-node.mjs` 是垫片，`webdav.mjs` 自动回退，业务代码不分支。
- 前端按 Chromium 138 写，**不要**再为 Firefox 78 / Chromium 86 做兼容；已撤掉 `<dialog>`、`color-mix`、`conic-gradient`、`replaceChildren` 的替换层。
- 运行时只保留 `runtime/node/bin/node` 与 `LICENSE`，不打包 npm/npx/corepack。
- 所有用户状态放 `~/.tasklist`，安装目录只放代码；升级整目录替换即可，数据不受影响。
- 凭据永远不进包、不进仓库；`install.sh` 只在交互时写入本机 `config.local.json`（600）。
- 版本号出现的位置：`package.json`、`web/index.html` 的 `?v=`、`web/js/main.js` 的 `console.info`、`VERSION`、`docs/releases/<版本>.md`。
- 测试包（不含运行时）用于在 Linux 上验证脚本：
  `tar -czf dist/tasklist-scripts-test.tar.gz -C dist/tasklist-1.0.1-linux-arm64 app bin install.sh uninstall.sh README.txt assets VERSION`
  到目标机后把 `runtime/node/bin/node` 换成系统 node（建议 Node 16）的软链，再 `HOME=/tmp/fh sh install.sh --no-autostart`。
