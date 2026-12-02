<#
.SYNOPSIS
  Remove the AttackTrail <-> Claude Code native messaging host on Windows.
#>
$ErrorActionPreference = 'Continue'
$Name = 'com.attacktrail.claude_code'
foreach ($root in @(
    'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
    'HKCU:\Software\Chromium\NativeMessagingHosts',
    'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts',
    'HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts')) {
  $key = Join-Path $root $Name
  if (Test-Path $key) { Remove-Item -Path $key -Force; Write-Host "removed $key" }
}
$dir = Join-Path $env:LOCALAPPDATA 'AttackTrail'
if (Test-Path $dir) { Remove-Item -Recurse -Force $dir; Write-Host "removed $dir" }
Write-Host 'Done.'
