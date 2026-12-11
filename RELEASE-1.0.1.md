# 清单 1.0.1（Linux ARM64）发布说明

## 这一版解决什么

1.0 的包在目标机器上启动失败，根因不是代码，而是**运行时**：

```
runtime/node/bin/node: /lib/aarch64-linux-gnu/libm.so.6: version `GLIBC_2.27' not found
runtime/node/bin/node: /lib/aarch64-linux-gnu/libc.so.6: version `GLIBC_2.28' not found
runtime/node/bin/node: /lib/aarch64-linux-gnu/libc.so.6: version `GLIBC_2.25' not found
```

Node 20 的官方 linux-arm64 二进制要求 glibc ≥ 2.28，这台麒麟机器实际低于 2.25。
1.0.1 把发行包的运行时换成 **Node 16.20.2**，并用 `readelf -V` 核实它最高只引用
`GLIBC_2.17`（C++ 符号最高 `GLIBCXX_3.4.18`，系统 GCC 7/9 都满足），因此能在这台机器上执行。

Node 16 没有全局 `fetch`，所以新增 `server/fetch-node.mjs`：用 `node:http/https` 实现
WebDAV 需要的 status / headers.get / text / json，以及超时与 AbortSignal。
`server/webdav.mjs` 在 `globalThis.fetch` 不存在时自动使用它；Node 18+ 仍走原生 fetch。
业务逻辑、接口、数据格式、前端行为都不变。

## 同时撤掉不必要的浏览器兼容层

目标浏览器是**龙芯浏览器 3.4.2082.1**，3.4.2039.0 起就是 Chromium 138 内核，
原生支持 `<dialog>`、`color-mix()`、`conic-gradient()`、`replaceChildren()`、flex gap。
1.0 里为"Firefox 78 ESR"做的四处替换因此全部回退，视觉与交互回到 0.9 预览的状态：

- `dialog.js` / `index.html`：回到原生 `<dialog>` + `showModal()`（恢复焦点陷阱、背景 inert）；
- 删除 `ui/accent.js`，帽子色派生重新交给 CSS `color-mix()`；
- `components.css`：去掉 conic 的纯色垫底与 swatch 的静态描边兜底；
- `dom.js`：`clear()` 回到 `replaceChildren()`。

副作用只有一个方向：**更少代码、更接近原生**。弹窗打开时不再锁 body 滚动（原生 dialog
由浏览器管理背景 inert），截图与 0.9 一致。

## 安装脚本的两处体验修复

- `tasklist` 找不到：1.0 只装了 `~/.local/bin` 软链，该目录不一定在 PATH。
  现在 `install.sh` 会向 `~/.bashrc` 与 `~/.profile` 追加一个带标记的 PATH 块
  （`# tasklist: local bin in PATH`），重复安装不会堆积。
  已开着的终端执行 `source ~/.bashrc` 或新开终端即可。
- 失败信息更直白：`bin/tasklist` 启动前先执行 `node -v`，失败就直接打印当前 `ldd --version`
  第一行与"要求 glibc ≥ 2.17"，不再留下空日志。

## 验证

| 项目 | 结果 |
|---|---|
| 后端测试（Node 22.23.2，Windows） | 42/42 通过 |
| 后端测试（Node 16.20.2，Windows） | 42/42 通过 |
| WebDAV 垫片（Node 16，本地 mock：MKCOL/PUT/GET/HEAD/PROPFIND/MOVE/DELETE） | 全部通过 |
| Linux 安装链路（Ubuntu 22.04，Node 16.20.2） | `install.sh` → `tasklist start/status/stop` 全通过，health 200 |
| PATH 块 | 新 bash 中 `command -v tasklist` 指向 `~/.local/bin/tasklist` |
| 前端整页渲染（Chromium 146） | 正常，无脚本异常 |
| 原生弹窗（Chromium 146） | `dialog.open=true`、表单渲染、Esc 关闭、无异常 |

未在真机验证的部分：飞腾 D2000 / 麒麟 V10 上的实际渲染与字体。Node 16 的 glibc 依赖已用
`readelf` 静态核实；如仍报 GLIBC 错误，请把 `ldd --version | head -n 1` 的输出发来。

## 产物

```
tasklist-1.0.1-linux-arm64.tar.gz   29.1 MB
sha256  49e2687264101d67741b77dfee03173aa2089ba69be9dd1438b2e6d84cc1c362
```

## 安装（真机）

```bash
# 1) 解压到固定位置
mkdir -p ~/清单-1.0
tar -xzf tasklist-1.0.1-linux-arm64.tar.gz -C ~/清单-1.0 --strip-components=1

# 2) 安装（会问是否配置坚果云，可跳过）
cd ~/清单-1.0
sh install.sh

# 3) 新开一个终端，或先 source ~/.bashrc
tasklist            # 启动并打开浏览器
tasklist doctor     # 体检
```

如果只想先试运行、不装机：

```bash
cd ~/清单-1.0
./bin/tasklist      # 直接前台脚本启动（数据仍写 ~/.tasklist）
./bin/tasklist logs
```

## 回滚

1.0.0 的包在这台机器上跑不起来（glibc），没有可用回滚目标；直接使用 1.0.1 即可。
数据目录 `~/.tasklist` 与 1.0 完全兼容，无需迁移。
