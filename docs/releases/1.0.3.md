# 清单 1.0.3（Linux ARM64）

面向：飞腾 D2000 / 麒麟 V10 一类 aarch64 桌面（glibc ≥ 2.17 即可）。
两种装法，内容完全一样，二选一：

- `tasklist-1.0.3-linux-arm64.tar.gz` — 解压即用，不需要 root，装在自己家目录。
- `tasklist_1.0.3_arm64.deb` — 系统级安装到 `/opt/tasklist`，`tasklist` 进 `/usr/bin`。

## 这一版改了什么

**1. 任务名放大，行内按钮改为悬浮覆盖（1.0.2）**

- 任务名 14px → 17px，勾选热区 34 → 38px、圆环 20 → 22px、行内边距 7 → 9px 同步放大。
- 「编辑 / 挂起 / 删除」绝对定位到行右侧：静止时完全隐藏、不占宽度，任务名可用满整行；
  鼠标进入时浮出同色渐变遮罩盖住标题右半段，按钮 32px 高、与首行垂直对齐。
- 遮罩不拦截指针，行右侧仍可拖拽排序或点开任务；只有三个按钮接收点击。

**2. 新建任务条改为悬停弹出（1.0.3）**

- 卡片底部的「+ 新建任务」默认整条收起（`max-height:0`），卡片底边不再留空带子。
- 鼠标进入分组（或键盘焦点进入）时展开：高度 0 → 80px、上边框渐显、整体下落 4px，
  动画走 `--ease-sort`（0.18s），120ms 时已完成约 90%。
- 按钮高度 26 → 52px，占满卡片宽度、文字左对齐。
- 触屏等无 hover 的环境用 `@media (hover: none)` 常驻显示。

**3. 启动器自带兜底配置**

- `bin/tasklist` 新增 `ensure_config`：`~/.tasklist/config.local.json` 不存在时，
  自动补一份「只本地、不带凭据」的默认配置（目录 700、文件 600、路径全绝对）。
- 解决的是 .deb 装完直接点图标这种场景：以前没有配置文件，数据会落进程序目录，
  普通用户写不进去。

## 装法一：tar.gz（不需要 root）

```bash
tar -xzf tasklist-1.0.3-linux-arm64.tar.gz
cd tasklist-1.0.3-linux-arm64
sh install.sh                  # 装桌面图标 + 开机自启 + ~/.local/bin/tasklist
# sh install.sh --no-autostart  # 只要程序，不开机自启
```

已有 `~/.tasklist` 的机器直接覆盖安装，数据、配置、日志都沿用。

## 装法二：.deb

```bash
sudo dpkg -i tasklist_1.0.3_arm64.deb
# 缺依赖时：sudo apt-get -f install

tasklist          # 启动并打开浏览器
tasklist start    # 只起服务
tasklist status / logs / doctor
```

装到哪：

- 程序：`/opt/tasklist`（app / runtime / bin / assets）
- 命令：`/usr/bin/tasklist` → `/opt/tasklist/bin/tasklist`
- 菜单：`/usr/share/applications/tasklist.desktop`，图标 `/usr/share/icons/hicolor/256x256/apps/tasklist.png`
- 数据与配置：`~/.tasklist`（**卸载不会删**）

想同时要桌面图标和开机自启，再执行一次 `sh /opt/tasklist/install.sh`。

卸载：`sudo dpkg -r tasklist`（或 `--purge`），`~/.tasklist` 保留。

## 校验

```
404bfb8f79245a37152b3af5267227bcf6ffca6c5641101e5eab7381e461762e  tasklist-1.0.3-linux-arm64.tar.gz
3c1a8a8a3ad9acf9b7a27d5ffc9e3980db4fdde670f3af1d9c4f2e69d3e1af4b  tasklist_1.0.3_arm64.deb
```

## 已验证

- 后端 42 项测试全过（Node 22 开发机 / Node 16 发行运行时各一遍）。
- tar.gz：在 Ubuntu 22.04 + Node 16 上走完 `install.sh → tasklist start/status/stop`；
  启动脚本 `sh -n` 语法检查通过；`ensure_config` 单测确认目录 700、文件 600、JSON 可解析。
- .deb：`dpkg-deb --info/--contents` 结构正常，权限位正确（node 与 tasklist 均 0755）；
  在 Ubuntu 22.04 上 `dpkg --force-architecture -i` 解包 + configure + purge 全通过
  （正常 arm64 机器不需要 force，架构正好匹配）。
- 前端：Chromium 146 实测悬停遮罩、按钮点击打开原生弹窗、折叠/展开高度与动画时长。

## 回滚

tar.gz 装法：解压 1.0.1 覆盖回去，`tasklist stop && tasklist start`。
deb 装法：`sudo dpkg -i tasklist_1.0.1_arm64.deb`（若已保留旧包）。
数据在 `~/.tasklist/data/tasks.json`，与版本无关；需要回滚数据时用
`~/.tasklist/data/tasks.json.before-restore-*.json` 或云端快照。
