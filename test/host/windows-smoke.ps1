# Windows CI smoke test for the Claude Code bridge: real registry + real cmd.exe launcher.
# Uses a fake npm-style claude.cmd + cli.js so no Claude login is needed.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP 'at bridge test'
$npm = Join-Path $root 'npm'
$pkg = Join-Path $npm 'node_modules\@anthropic-ai\claude-code'
New-Item -ItemType Directory -Force -Path $pkg | Out-Null
Set-Content -Path (Join-Path $npm 'claude.cmd') -Value '@echo off' -Encoding ascii
Set-Content -Path (Join-Path $pkg 'cli.js') -Encoding ascii -Value @'
if (process.argv[2] === '--version') { console.log('0.0.1 (CI fake)'); process.exit(0); }
let i = ''; process.stdin.on('data', d => i += d).on('end', () => process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'echo:' + i })));
'@

$ext = 'abcdefghijklmnopabcdefghijklmnop'
& "$PSScriptRoot\..\..\tools\claude-code-bridge\install.ps1" -ExtensionId $ext -ClaudePath (Join-Path $npm 'claude.cmd') -DataDir (Join-Path $root 'data')

$key = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.attacktrail.claude_code'
$manifestPath = (Get-Item $key).GetValue('')
$manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json
if ($manifest.allowed_origins[0] -ne "chrome-extension://$ext/") { throw 'bad allowed_origins' }

# Talk to the launcher the way Chrome does: cmd.exe runs the .cmd, stdio pipes carry framed JSON.
$node = @'
const { spawn } = require('child_process');
const p = spawn('cmd.exe', ['/d', '/c', process.argv[1]], { stdio: ['pipe', 'pipe', 'inherit'] });
const send = m => { const b = Buffer.from(JSON.stringify(m)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); p.stdin.write(Buffer.concat([h, b])); };
let buf = Buffer.alloc(0); const out = [];
p.stdout.on('data', d => { buf = Buffer.concat([buf, d]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) { out.push(JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)))); buf = buf.subarray(4 + buf.readUInt32LE(0)); }
  if (out.length === 2) { p.stdin.end(); console.log(JSON.stringify(out)); if (out[0].ok && out[1].text === 'echo:HELLO') process.exit(0); process.exit(1); } });
send({ type: 'ping' }); send({ type: 'analyze', system: 'a "q" & | > %PATH%', prompt: 'HELLO', model: 'opus' });
setTimeout(() => { console.error('timeout', out); process.exit(1); }, 20000);
'@
node -e $node $manifest.path
if ($LASTEXITCODE -ne 0) { throw 'bridge smoke test failed' }

& "$PSScriptRoot\..\..\tools\claude-code-bridge\uninstall.ps1"
if (Test-Path $key) { throw 'uninstall left the registry key' }
Write-Host 'WINDOWS BRIDGE SMOKE PASSED'
