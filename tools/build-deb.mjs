// 用已有的 Linux 发布目录打一个 .deb（不依赖 dpkg-deb：Windows 上也能出包）
//
//   node tools/build-deb.mjs --version 1.0.3
//
// 输入：dist/tasklist-<ver>-linux-arm64/（由 tools/build-release.ps1 生成）
// 输出：dist/tasklist_<ver>_arm64.deb
//
// .deb 就是一个 ar 归档，里面三份：debian-binary / control.tar.gz / data.tar.gz。
// 这里 data 与 control 用系统自带 bsdtar 打，ar 容器自己拼 60 字节头。
// Windows 上 tar 写不出可执行位，所以 postinst 里统一 chmod。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const version = arg('version', JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
const pkgRoot = path.join(root, 'dist', `tasklist-${version}-linux-arm64`);
const outFile = path.join(root, 'dist', `tasklist_${version}_arm64.deb`);
const stage = path.join(root, '.tmp/deb/stage');
const ctrl = path.join(root, '.tmp/deb/control');

if (!fs.existsSync(pkgRoot)) throw new Error(`缺少发布目录：${pkgRoot}（先跑 build-release.ps1）`);

// ---------------------------------------------------------------- 数据树

fs.rmSync(path.join(root, '.tmp/deb'), { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

const APP_DIR = path.join(stage, 'opt/tasklist');
copyDir(pkgRoot, APP_DIR);

// 桌面入口 + 图标（放系统目录，任何用户都能从菜单打开）
fs.mkdirSync(path.join(stage, 'usr/share/applications'), { recursive: true });
fs.writeFileSync(path.join(stage, 'usr/share/applications/tasklist.desktop'), `[Desktop Entry]
Type=Application
Name=任务清单
Name[zh_CN]=任务清单
Comment=本地待办清单
Exec=/opt/tasklist/bin/tasklist open
Icon=tasklist
Terminal=false
Categories=Utility;Office;
StartupNotify=false
`, 'utf8');

fs.mkdirSync(path.join(stage, 'usr/share/icons/hicolor/256x256/apps'), { recursive: true });
fs.copyFileSync(path.join(pkgRoot, 'assets/icon.png'), path.join(stage, 'usr/share/icons/hicolor/256x256/apps/tasklist.png'));

// ---------------------------------------------------------------- 控制信息

fs.mkdirSync(ctrl, { recursive: true });

function dirBytes(dir) {
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) bytes += dirBytes(p);
    else bytes += fs.statSync(p).size;
  }
  return bytes;
}
const installedKb = Math.ceil(dirBytes(stage) / 1024);

fs.writeFileSync(path.join(ctrl, 'control'), `Package: tasklist
Version: ${version}
Section: utils
Priority: optional
Architecture: arm64
Installed-Size: ${installedKb}
Maintainer: Topfeel <topfeel@localhost>
Depends: libc6 (>= 2.17)
Description: 本地待办清单（单人单机，一个 JSON）
 极简任务清单：内置 Node 运行时，不需要联网、不需要装 node。
 数据、配置、日志都在 ~/.tasklist，卸载程序不会删除。
 可选坚果云 WebDAV 备份，配置写 ~/.tasklist/config.local.json。
`, 'utf8');

const postinst = `#!/bin/sh
set -e
chmod 755 /opt/tasklist/runtime/node/bin/node 2>/dev/null || true
chmod 755 /opt/tasklist/bin/tasklist 2>/dev/null || true
chmod 755 /opt/tasklist/install.sh /opt/tasklist/uninstall.sh 2>/dev/null || true
ln -sfn /opt/tasklist/bin/tasklist /usr/bin/tasklist
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q || true
echo ""
echo "清单 ${version} 已安装。"
echo "  打开：tasklist        仅启动：tasklist start"
echo "  状态：tasklist status 日志：  tasklist logs"
echo "  体检：tasklist doctor"
echo "  开机自启：sh /opt/tasklist/install.sh（顺带装桌面图标与自启条目）"
echo "数据与配置在 ~/.tasklist（首次启动自动创建）。"
echo ""
exit 0
`;

const prerm = `#!/bin/sh
set -e
if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
  pkill -f '/opt/tasklist/app/server/index.mjs' 2>/dev/null || true
fi
exit 0
`;

const postrm = `#!/bin/sh
set -e
rm -f /usr/bin/tasklist
exit 0
`;

for (const [name, text] of [['postinst', postinst], ['prerm', prerm], ['postrm', postrm]]) {
  const p = path.join(ctrl, name);
  fs.writeFileSync(p, text, 'utf8');
}

// ---------------------------------------------------------------- 打 tar

// Windows 自带 bsdtar 写不出正确的权限位（全变 666/777），而 dpkg 会原样解出来。
// 所以这里自己写 ustar：每个条目都能精确指定 mode / uid / gid / mtime。
function ustarEntry(name, { mode, size = 0, mtime, type = '0', linkname = '' }) {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, 'utf8');
  header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write(mtime.toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii');
  header.write('        ', 148, 8, 'ascii'); // 校验和先填空格
  header.write(type, 156, 1, 'ascii');
  header.write(linkname, 157, 100, 'utf8');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return header;
}

function collect(dir, prefix, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, entry.name);
    const rel = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      out.push({ name: `${rel}/`, type: '5', mode: 0o755, size: 0 });
      collect(p, `${rel}/`, out);
    } else {
      const stat = fs.statSync(p);
      const exec = (stat.mode & 0o111) !== 0
        || /(^|\/)(node|tasklist)$/.test(rel)
        || rel.endsWith('.sh')
        || ['postinst', 'prerm', 'postrm', 'preinst'].includes(entry.name);
      out.push({ name: rel, type: '0', mode: exec ? 0o755 : 0o644, path: p, size: stat.size });
    }
  }
}

function tarball(dir, out, mtime) {
  const items = [{ name: './', type: '5', mode: 0o755, size: 0 }];
  collect(dir, './', items);

  const blocks = [];
  for (const item of items) {
    blocks.push(ustarEntry(item.name, { mode: item.mode, size: item.size, mtime, type: item.type }));
    if (item.type === '0') {
      const body = fs.readFileSync(item.path);
      blocks.push(body);
      const pad = (512 - (body.length % 512)) % 512;
      if (pad) blocks.push(Buffer.alloc(pad, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0)); // 结束标记：两个全零块

  let raw = Buffer.concat(blocks);
  const tail = raw.length % 10240;
  if (tail) raw = Buffer.concat([raw, Buffer.alloc(10240 - tail, 0)]);

  fs.writeFileSync(out, zlib.gzipSync(raw, { level: 9 }));
}

const FIXED_MTIME = Math.floor(Date.parse('2026-01-01T00:00:00Z') / 1000);
const dataTar = path.join(root, '.tmp/deb/data.tar.gz');
const ctrlTar = path.join(root, '.tmp/deb/control.tar.gz');
tarball(stage, dataTar, FIXED_MTIME);
tarball(ctrl, ctrlTar, FIXED_MTIME);

// ---------------------------------------------------------------- 拼 ar

function arMember(name, filePath, mtime) {
  const size = fs.statSync(filePath).size;
  const header = Buffer.from(
    name.padEnd(16, ' ')
    + String(mtime).padEnd(12, ' ')
    + '0'.padEnd(6, ' ')
    + '0'.padEnd(6, ' ')
    + '100644'.padEnd(8, ' ')
    + String(size).padEnd(10, ' ')
    + '`\n',
    'ascii',
  );
  if (header.length !== 60) throw new Error(`ar 头长度异常：${header.length}`);
  const body = fs.readFileSync(filePath);
  const parts = [header, body];
  if (body.length % 2 === 1) parts.push(Buffer.from('\n', 'ascii'));
  return Buffer.concat(parts);
}

const debianBinary = path.join(root, '.tmp/deb/debian-binary');
fs.writeFileSync(debianBinary, '2.0\n', 'ascii');

const out = Buffer.concat([
  Buffer.from('!<arch>\n', 'ascii'),
  arMember('debian-binary', debianBinary, FIXED_MTIME),
  arMember('control.tar.gz', ctrlTar, FIXED_MTIME),
  arMember('data.tar.gz', dataTar, FIXED_MTIME),
]);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, out);

console.log(`built: ${outFile}`);
console.log(`size: ${(out.length / 1024 / 1024).toFixed(1)} MB, installed: ${installedKb} KB`);
