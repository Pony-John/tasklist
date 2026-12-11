# 组装 Linux ARM64 发布包（只在开发机上跑，产物在 dist/）
#   powershell -File tools/build-release.ps1 -Version 1.0.0
#
# 需要：Windows 自带 tar（bsdtar）、.tmp/node 下已下载的 node-v20.19.5-linux-arm64.tar.xz

param(
  [string]$Version = '1.0.0',
  [string]$NodeVersion = '20.19.5'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$name = "tasklist-$Version-linux-arm64"
$dist = Join-Path $root 'dist'
$out = Join-Path $dist $name
$nodeTar = Join-Path $root ".tmp/node/node-v$NodeVersion-linux-arm64.tar.xz"

if (-not (Test-Path $nodeTar)) { throw "缺少运行时压缩包：$nodeTar" }

if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force $out, "$out/app", "$out/runtime", "$out/bin" | Out-Null

# 1. 启动脚本 / 安装脚本 / 说明 / 图标
Copy-Item (Join-Path $root 'packaging/linux/bin/tasklist') "$out/bin/tasklist"
Copy-Item (Join-Path $root 'packaging/linux/install.sh') "$out/install.sh"
Copy-Item (Join-Path $root 'packaging/linux/uninstall.sh') "$out/uninstall.sh"
Copy-Item (Join-Path $root 'packaging/linux/README.txt') "$out/README.txt"
New-Item -ItemType Directory -Force "$out/assets" | Out-Null
Copy-Item (Join-Path $root 'packaging/linux/assets/icon.png') "$out/assets/icon.png"

# 2. 后端：只带运行必需的模块（测试、种子、开发文档不进包）
New-Item -ItemType Directory -Force "$out/app/server" | Out-Null
Get-ChildItem (Join-Path $root 'server') -Filter *.mjs |
  Where-Object { $_.Name -notin @('test.mjs', 'seed.mjs') } |
  ForEach-Object { Copy-Item $_.FullName "$out/app/server/$($_.Name)" }

# 3. 前端（README 不进包）
New-Item -ItemType Directory -Force "$out/app/web" | Out-Null
Copy-Item (Join-Path $root 'web/*') "$out/app/web" -Recurse
Get-ChildItem "$out/app/web" -Recurse -Filter *.md | Remove-Item -Force

# 4. 运行时：解包后只留 bin/node 与 LICENSE
$tmp = Join-Path $root '.tmp/node/extract'
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory -Force $tmp | Out-Null
& tar -xf $nodeTar -C $tmp
$src = Join-Path $tmp "node-v$NodeVersion-linux-arm64"
New-Item -ItemType Directory -Force "$out/runtime/node/bin" | Out-Null
Copy-Item "$src/bin/node" "$out/runtime/node/bin/node"
Copy-Item "$src/LICENSE" "$out/runtime/node/LICENSE"
Remove-Item $tmp -Recurse -Force

# 5. 版本标记
Set-Content -Path "$out/VERSION" -Value "$Version (node $NodeVersion, linux-arm64)" -Encoding utf8
(Get-Content "$out/VERSION" -Raw) | Set-Content "$out/VERSION" -NoNewline -Encoding utf8

# 6. 打包（gzip 单文件，解压后 sh install.sh）
$tarball = Join-Path $dist "$name.tar.gz"
if (Test-Path $tarball) { Remove-Item $tarball -Force }
& tar -czf $tarball -C $dist $name

# 7. 校验和 + 体积清单
$hash = (Get-FileHash $tarball -Algorithm SHA256).Hash.ToLower()
"$hash  $name.tar.gz" | Set-Content (Join-Path $dist 'SHA256SUMS.txt') -Encoding ascii
$sizeMb = [math]::Round((Get-Item $tarball).Length / 1MB, 1)
Write-Output "built: $tarball ($sizeMb MB)"
Write-Output "sha256: $hash"
