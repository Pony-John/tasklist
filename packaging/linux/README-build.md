# Linux 发布包（维护者说明）

给最终用户的包只包含运行必需物；这个目录是它的"源码"。

```
packaging/linux/
├── bin/tasklist      唯一入口（open/start/stop/status/logs/doctor）
├── install.sh        安装：运行时校验、~/.tasklist、图标、autostart、systemd(可选)
├── uninstall.sh      卸载（默认保数据）
├── README.txt        随包发给用户的一页纸
└── assets/icon.png   桌面图标 256×256
```

## 构建

```powershell
# 需要先把 node-v20.19.5-linux-arm64.tar.xz 放到 .tmp/node/
powershell -File tools/build-release.ps1 -Version 1.0.0
```

产物：

```
dist/tasklist-1.0.0-linux-arm64.tar.gz
dist/SHA256SUMS.txt
```

`dist/` 已在 `.gitignore` 里，不入库。

## 设计约束（改之前先看）

- 用户机器可能是 **ARM64 + glibc 2.28/2.31 + Firefox 78 ESR**：脚本只用 POSIX sh，不依赖 bash 4、python、curl；
  需要 HTTP 探测的地方一律用包内 node，避免"系统没有 curl"。
- 运行时只保留 `runtime/node/bin/node` 与 `LICENSE`，不打包 npm/npx/corepack（Windows 也无法创建它们的软链）。
- 所有用户状态放 `~/.tasklist`，安装目录只放代码；升级整目录替换即可，数据不受影响。
- 凭据永远不进包、不进仓库；`install.sh` 只在交互时写入本机 `config.local.json`（600）。
- 版本号出现的位置：`package.json`、`web/index.html` 的 `?v=`、`web/js/main.js` 的 `console.info`、`VERSION`、`RELEASE-1.0.md`。
- 测试包（不含 97MB 运行时）用于在 Linux 上验证脚本：
  `tar -czf dist/tasklist-scripts-test.tar.gz -C dist/tasklist-1.0.0-linux-arm64 app bin install.sh uninstall.sh README.txt assets VERSION`
  到目标机后把 `runtime/node/bin/node` 换成系统 node 的软链，再 `HOME=/tmp/fh sh install.sh`。
