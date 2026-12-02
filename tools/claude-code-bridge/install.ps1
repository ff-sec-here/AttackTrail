<#
.SYNOPSIS
  Install the AttackTrail <-> Claude Code native messaging host on Windows.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\claude-code-bridge\install.ps1 -ExtensionId abcdefghijklmnopabcdefghijklmnop

  Find the extension id at chrome://extensions (Developer mode on).
  Registers the host for Chrome, Chromium, Edge and Brave (current user only).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ExtensionId,
  # Overrides (mainly for testing).
  [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'AttackTrail'),
  [string]$NodePath = '',
  [string]$ClaudePath = '',
  [switch]$SkipRegistry
)

$ErrorActionPreference = 'Stop'
$Name = 'com.attacktrail.claude_code'

if ($ExtensionId -cnotmatch '^[a-p]{32}$') {
  Write-Error 'ExtensionId must be 32 letters a-p (copy it from chrome://extensions).'
  exit 1
}

function Find-Command([string]$name) {
  $c = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.Source }
  return ''
}

if (-not $NodePath) { $NodePath = Find-Command 'node' }
if (-not $NodePath) { Write-Error 'node not found in PATH. Install Node.js 18+.'; exit 1 }
if (-not $ClaudePath) { $ClaudePath = Find-Command 'claude' }
if (-not $ClaudePath) { Write-Error "claude (Claude Code CLI) not found in PATH. Install it and run 'claude' once to log in."; exit 1 }

# npm installs claude as a .cmd shim, which Node cannot start without a shell.
# Point the host at the CLI's JavaScript entry instead (run with node, no shell).
$ClaudeJs = ''
if ($ClaudePath -match '\.(cmd|bat|ps1)$') {
  $candidates = @(
    (Join-Path (Split-Path $ClaudePath) 'node_modules\@anthropic-ai\claude-code\cli.js'),
    (Join-Path (Split-Path $ClaudePath) 'node_modules/@anthropic-ai/claude-code/cli.js')
  )
  $ClaudeJs = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $ClaudeJs) {
    Write-Error "Found $ClaudePath but not the Claude Code cli.js next to it. Install the native Claude Code build (claude.exe) or reinstall with npm."
    exit 1
  }
}

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'host.mjs') (Join-Path $DataDir 'host.mjs')

# Launcher Chrome starts. Values are set with `set "VAR=value"` so spaces are safe;
# the host never passes user data through cmd.exe.
$Launcher = Join-Path $DataDir 'claude-code-host.cmd'
$lines = @(
  '@echo off',
  ('set "ATTACKTRAIL_CLAUDE_BIN={0}"' -f $ClaudePath),
  ('set "ATTACKTRAIL_CLAUDE_JS={0}"' -f $ClaudeJs),
  ('"{0}" "{1}"' -f $NodePath, (Join-Path $DataDir 'host.mjs'))
)
Set-Content -Path $Launcher -Value $lines -Encoding ascii

$ManifestPath = Join-Path $DataDir "$Name.json"
[ordered]@{
  name            = $Name
  description     = 'AttackTrail bridge to the local Claude Code CLI'
  path            = $Launcher
  type            = 'stdio'
  allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json | Set-Content -Path $ManifestPath -Encoding utf8

if (-not $SkipRegistry) {
  $roots = @(
    'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
    'HKCU:\Software\Chromium\NativeMessagingHosts',
    'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts',
    'HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts'
  )
  foreach ($root in $roots) {
    $key = Join-Path $root $Name
    New-Item -Path $key -Force | Out-Null
    Set-Item -Path $key -Value $ManifestPath
    Write-Host "registered  $key"
  }
}

Write-Host ''
Write-Host "Host:     $Launcher"
Write-Host "Manifest: $ManifestPath"
Write-Host "Claude:   $ClaudePath $(if ($ClaudeJs) { "(via $ClaudeJs)" })"
Write-Host "Done. Restart the browser, then in AttackTrail -> Settings pick 'Claude Code (local)', Save, and 'Test connection'."
