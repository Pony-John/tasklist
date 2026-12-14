#!/usr/bin/env node
/**
 * 把 tar.gz 里的权限位统一改写一遍。
 *
 * 为什么需要：Windows 上没有 POSIX 权限位，bsdtar 打包时只能把文件记成 666、
 * 目录记成 777，解包后 `./bin/tasklist` 会 Permission denied（只能靠 install.sh
 * 事后 chmod 补救）。这个工具直接在压缩包里重写头部，让解压即可执行。
 *
 * 规则：
 *   目录            0755
 *   可执行（见 EXEC） 0755
 *   其他文件        0644
 *
 * 用法：node tools/normalize-tar.mjs dist/tasklist-1.0.4-linux-arm64.tar.gz
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const EXEC_BASENAMES = new Set(['tasklist', 'install.sh', 'uninstall.sh']);
const EXEC_PATHS = new Set(['runtime/node/bin/node']);

const BLOCK = 512;

function readString(buffer, start, length) {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? length : end).toString('utf8');
}

function readOctal(buffer, start, length) {
  const text = readString(buffer, start, length).trim();
  if (!text) return 0;
  const value = parseInt(text, 8);
  return Number.isFinite(value) ? value : 0;
}

function writeOctal(buffer, start, length, value) {
  const text = value.toString(8).padStart(length - 1, '0');
  buffer.write(text, start, length - 1, 'ascii');
  buffer[start + length - 1] = 0;
}

function rewriteChecksum(header) {
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += header[i];
  const text = sum.toString(8).padStart(6, '0');
  header.write(text, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
}

function wantedMode(fullPath, typeflag) {
  if (typeflag === '5') return 0o755;
  if (EXEC_BASENAMES.has(path.posix.basename(fullPath))) return 0o755;
  if (EXEC_PATHS.has(fullPath)) return 0o755;
  if (fullPath.endsWith('/runtime/node/bin/node')) return 0o755;
  return 0o644;
}

function isZeroBlock(block) {
  for (let i = 0; i < BLOCK; i += 1) if (block[i] !== 0) return false;
  return true;
}

export function normalizeTarGz(file) {
  const packed = fs.readFileSync(file);
  const raw = zlib.gunzipSync(packed);
  const out = Buffer.from(raw);
  const report = { dir: 0, exec: 0, file: 0 };

  let offset = 0;
  let pendingLongName = '';
  while (offset + BLOCK <= out.length) {
    const header = out.subarray(offset, offset + BLOCK);
    if (isZeroBlock(header)) break;

    const typeflagRaw = String.fromCharCode(header[156]);
    const typeflag = typeflagRaw === '\0' ? '0' : typeflagRaw;
    const prefix = readString(header, 345, 155);
    const name = readString(header, 0, 100);
    const fullPath = prefix ? `${prefix}/${name}` : name;
    const size = readOctal(header, 124, 12);

    // GNU/PAX 扩展头：本身只是元数据，按普通文件记权限
    if (typeflag === 'x' || typeflag === 'g' || typeflag === 'L' || typeflag === 'K') {
      writeOctal(header, 100, 8, 0o644);
      rewriteChecksum(header);
    } else {
      const effective = pendingLongName || fullPath;
      const mode = wantedMode(effective, typeflag);
      writeOctal(header, 100, 8, mode);
      rewriteChecksum(header);
      if (typeflag === '5') report.dir += 1;
      else if (mode === 0o755) report.exec += 1;
      else report.file += 1;
    }

    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }

  fs.writeFileSync(file, zlib.gzipSync(out, { level: 9 }));
  return report;
}

const target = process.argv[2];
if (target) {
  const report = normalizeTarGz(target);
  console.log(`modes: dir 755 x${report.dir}, exec 755 x${report.exec}, file 644 x${report.file}`);
}
