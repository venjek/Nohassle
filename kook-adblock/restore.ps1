<#
  KOOK 广告屏蔽 —— 还原脚本（把 app.asar 恢复成官方原样）
#>
$ErrorActionPreference = 'Stop'

$kookRoot = Join-Path $env:LOCALAPPDATA 'KOOK'
$tool     = Join-Path $PSScriptRoot 'tools\patch-asar.js'

$apps = Get-ChildItem $kookRoot -Directory -Filter 'app-*' | Sort-Object Name -Descending
foreach ($a in $apps) {
  Write-Host "[restore] $($a.Name)"
  & node $tool restore $a.FullName
}
Write-Host '[restore] 完成，KOOK 已恢复原版（adblock 目录保留，可手动删除）'
