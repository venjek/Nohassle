<#
  KOOK 广告屏蔽 —— 安装 / 重装脚本
  用法（任意目录执行）：
    powershell -ExecutionPolicy Bypass -File .\apply.ps1
  每次 KOOK 自动更新后（会生成新的 app-x.y.z 目录）重跑一次即可。
#>
$ErrorActionPreference = 'Stop'

$kookRoot = Join-Path $env:LOCALAPPDATA 'KOOK'
$srcDir   = Join-Path $PSScriptRoot 'adblock'
$dstDir   = Join-Path $kookRoot 'adblock'
$tool     = Join-Path $PSScriptRoot 'tools\patch-asar.js'

if (-not (Test-Path $kookRoot)) { throw "找不到 KOOK 安装目录: $kookRoot" }

New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
Copy-Item (Join-Path $srcDir 'install.js') $dstDir -Force
Copy-Item (Join-Path $srcDir 'inject.js')  $dstDir -Force
if (-not (Test-Path (Join-Path $dstDir 'rules.json'))) {
  Copy-Item (Join-Path $srcDir 'rules.json') $dstDir -Force
} else {
  Write-Host "[apply] 保留已有的 rules.json（自定义规则不会被覆盖）"
}
Write-Host "[apply] 模块已就位: $dstDir"

$apps = Get-ChildItem $kookRoot -Directory -Filter 'app-*' | Sort-Object Name -Descending
if (-not $apps) { throw '没有找到 app-* 版本目录' }

foreach ($a in $apps) {
  Write-Host "[apply] 处理 $($a.Name)"
  & node $tool patch $a.FullName --force
}
Write-Host '[apply] 完成。启动 KOOK 生效；日志见 adblock\adblock.log'
