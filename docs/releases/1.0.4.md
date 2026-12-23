# 清单 1.0.4（Linux ARM64）

1.0.3 装到麒麟机上打开网页只看到：

```
{"ok":false,"error":{"code":"NO_ROUTE","message":"未知路径：/"}}
```

1.0.4 专门解决这类「装了新包，浏览器却连着旧进程」的坑，并顺手补了发布包自身的两个瑕疵。

## 装了新版还是报 NO_ROUTE 怎么办（最省事的两行）

```bash
# 解压新包后，直接用它启动，它会自己把占着端口的旧实例停掉
./bin/tasklist open
```

如果已经用 `install.sh` 装好了，也可以：

```bash
tasklist stop
tasklist open
```

现在的 `open` / `start` 会先看端口上跑的是**哪一份程序**：

- 是当前目录这份 → 直接用；
- 是别的目录里的另一份（就是这次故障的情形）→ 打印
  `端口 8787 上跑的是另一份副本（pid xxxx），先停掉它，改用当前目录这份。`，停掉旧的再起新的。

## 这一版到底改了什么

1. **启动器认得出“这不是我”**：比对 `/proc/<pid>/cmdline` 里的脚本路径与当前程序目录，不再因为端口“有响应”就盲目复用。适用范围只限同一用户、同一端口，不会去动别人的服务。
2. **前端文件缺失不再裸奔成 NO_ROUTE**：`app/web` 不在时，启动阶段就报一条 ERROR，浏览器打开看到的是纯文本说明（应有的 `index.html` 路径、程序目录、修复动作），`/api/health` 里 `web:false`。数据文件不受影响。
3. **`tasklist status` 会告诉你到底连的是谁**：多打一行 `进程 <pid> <脚本路径>`；界面缺失时再补一句提示。
4. **`tasklist doctor` 新增「程序」段**：打印程序目录、界面是否完整，直接指出缺哪个文件。
5. **打包权限修正（1.0.3 的隐性坑）**：Windows 打的 tar 里所有文件都是 666、目录 777，`./bin/tasklist` 直接跑会 Permission denied，只有走 `install.sh` 才被 chmod 救回来。1.0.4 在构建末尾重写头部权限位（目录 755、脚本与 node 755、其余 644），解压即用。新增 `tools/normalize-tar.mjs`。

## 安装

两种都行，二选一。

**tar.gz（推荐，不写系统目录）**

```bash
tar -xzf tasklist-1.0.4-linux-arm64.tar.gz
cd tasklist-1.0.4-linux-arm64
sh install.sh          # 建 ~/.tasklist、桌面图标、开机自启
./bin/tasklist open
```

**deb**

```bash
sudo dpkg -i --force-architecture tasklist_1.0.4_arm64.deb
tasklist open
```

`--force-architecture` 是给“arm64 包装在 aarch64 系统上被 dpkg 认定架构名不符”的情况兜底。

## 校验

```
458c8574fba19c83f0c26814a7720920ef4440aef606aa2bf5dd377d3677433a  tasklist-1.0.4-linux-arm64.tar.gz
10ffcfd409cc9793e418a923d768a2cc54a395ac581ae6dbe87234968600e530  tasklist_1.0.4_arm64.deb
```

```bash
sha256sum -c SHA256SUMS.txt
```

## 已验证

在干净的 x86_64 Ubuntu 22.04 上把这个 arm64 包的 `runtime/node/bin/node` 换成系统 node，逐项跑过：

- 正常启动：`GET /` 200，`/api/health` 里 `web:true`。
- 删掉 `app/web` 再启动：`GET /` 503 且是一段中文说明，`web:false`，`status` 与 `doctor` 都点名缺文件。
- 旧副本占着端口（前端已删，`GET /` 正好复现用户看到的 `NO_ROUTE` 404）：用新目录的 `tasklist open`，先打印“另一份副本”，停掉旧 pid，新 pid 接管，`GET /` 恢复 200。
- 纯 `tar -xzf` 解包后 `bin/tasklist` 即为 `-rwxr-xr-x`，不需要 `install.sh` 也能执行。

## 回滚

```bash
tasklist stop
# 重新解压 1.0.3 并 sh install.sh，或 sudo dpkg -i tasklist_1.0.3_arm64.deb
```

数据在 `~/.tasklist`，跨版本通用，schema 仍为 2，无需迁移。

## 已知边界

- 启动器只管“同端口上的另一份清单”。若端口被完全无关的程序占用，仍然会启动失败，报 EADDRINUSE，`tasklist logs` 里能看到。
- 麒麟系统自带的龙芯浏览器内核够新，这一版没有再为老内核做兼容层。
