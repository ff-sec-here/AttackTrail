// Tests for tools/claude-code-bridge/host.mjs using a fake `claude` binary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const FAKE = path.resolve('test/host/fake-claude.sh');

function startHost(mode = 'ok') {
  const dir = mkdtempSync(path.join(tmpdir(), 'at-host-test-'));
  const log = path.join(dir, 'log');
  const proc = spawn(process.execPath, ['tools/claude-code-bridge/host.mjs'], {
    env: { ...process.env, ATTACKTRAIL_CLAUDE_BIN: FAKE, FAKE_LOG: log, FAKE_MODE: mode },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = Buffer.alloc(0);
  const waiters = [];
  proc.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      const len = buf.readUInt32LE(0);
      waiters.shift()?.(JSON.parse(buf.subarray(4, 4 + len).toString()));
      buf = buf.subarray(4 + len);
    }
  });
  const sendRaw = (body) => {
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    proc.stdin.write(Buffer.concat([head, body]));
    return new Promise((r) => waiters.push(r));
  };
  return {
    proc,
    log,
    call: (msg) => sendRaw(Buffer.from(JSON.stringify(msg))),
    sendRaw,
    args: () => readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('ARG=')).map((l) => l.slice(5, -1)),
    cwd: () => readFileSync(log, 'utf8').match(/^CWD=(.*)$/m)[1],
    stop: () => proc.stdin.end(),
  };
}

test('ping reports host and claude versions', async () => {
  const h = startHost();
  const r = await h.call({ type: 'ping' });
  assert.deepEqual(r, { ok: true, host: '0.1.0', claude: '9.9.9 (Fake Claude)' });
  h.stop();
});

test('analyze runs claude in print mode with every tool and MCP server disabled', async () => {
  const h = startHost();
  const r = await h.call({ type: 'analyze', system: 'SYS', prompt: 'ARTICLE TEXT', model: 'haiku' });
  assert.equal(r.ok, true);
  assert.equal(r.text, '{"ok":1}');
  assert.equal(r.model, 'claude-haiku-5-5');
  const a = h.args();
  assert.equal(a[0], '-p');
  assert.equal(a[a.indexOf('--tools') + 1], '', 'tools disabled');
  assert.ok(a.includes('--strict-mcp-config'));
  assert.ok(a.includes('--no-session-persistence'));
  assert.ok(a.includes('--disable-slash-commands'));
  assert.equal(a[a.indexOf('--system-prompt') + 1], 'SYS');
  assert.equal(a[a.indexOf('--model') + 1], 'haiku');
  assert.ok(!a.includes('ARTICLE TEXT'), 'article goes via stdin, not argv');
  assert.equal(readFileSync(h.log + '.stdin', 'utf8'), 'ARTICLE TEXT');
  const cwd = h.cwd();
  assert.match(path.basename(cwd), /^attacktrail-/);
  assert.equal(existsSync(cwd), false, 'scratch dir removed afterwards');
  h.stop();
});

test('model values that are not plain model names are ignored (no flag injection)', async () => {
  for (const model of ['--dangerously-skip-permissions', 'haiku --tools Bash', 'opus;rm -rf /', '../../x', '']) {
    const h = startHost();
    await h.call({ type: 'analyze', system: 's', prompt: 'p', model });
    const a = h.args();
    assert.ok(!a.includes('--model'), `model ${JSON.stringify(model)} must be dropped`);
    assert.ok(!a.includes('--dangerously-skip-permissions'));
    assert.equal(a[a.indexOf('--tools') + 1], '');
    h.stop();
  }
});

test('reports claude errors, junk output, empty prompts and unknown messages', async () => {
  let h = startHost('error');
  assert.deepEqual(await h.call({ type: 'analyze', prompt: 'p' }), { ok: false, error: 'model overloaded' });
  h.stop();
  h = startHost('junk');
  const junk = await h.call({ type: 'analyze', prompt: 'p' });
  assert.equal(junk.ok, false);
  assert.match(junk.error, /segfault/);
  h.stop();
  h = startHost();
  assert.deepEqual(await h.call({ type: 'analyze', prompt: '' }), { ok: false, error: 'Empty prompt.' });
  assert.deepEqual(await h.call({ type: 'nope' }), { ok: false, error: 'Unknown message type: nope' });
  assert.deepEqual(await h.sendRaw(Buffer.from('{not json')), { ok: false, error: 'Bad message from extension.' });
  h.stop();
});

test('responses over Chrome’s 1 MB limit become an error instead of breaking the port', async () => {
  const h = startHost('huge');
  const r = await h.call({ type: 'analyze', prompt: 'p' });
  assert.equal(r.ok, false);
  assert.match(r.error, /larger than 1 MB/);
  h.stop();
});

test('closing the port (cancel) kills the running claude process and exits', async () => {
  const h = startHost('hang');
  void h.call({ type: 'analyze', prompt: 'p' });
  for (let i = 0; i < 50 && !existsSync(h.log + '.pid'); i++) await new Promise((r) => setTimeout(r, 50));
  const [pid, grandchild] = readFileSync(h.log + '.pid', 'utf8').trim().split(' ').map(Number);
  const exited = new Promise((r) => h.proc.on('exit', r));
  h.stop();
  await exited;
  await new Promise((r) => setTimeout(r, 300));
  const alive = (p) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(alive(pid), false, 'claude was killed');
  assert.equal(alive(grandchild), false, 'processes started by claude were killed too');
});

test('missing claude binary gives an actionable ping error', async () => {
  const proc = spawn(process.execPath, ['tools/claude-code-bridge/host.mjs'], {
    env: { ...process.env, ATTACKTRAIL_CLAUDE_BIN: '/nonexistent/claude' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const body = Buffer.from(JSON.stringify({ type: 'ping' }));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  proc.stdin.write(Buffer.concat([head, body]));
  const reply = await new Promise((r) => proc.stdout.once('data', (d) => r(JSON.parse(d.subarray(4).toString()))));
  assert.equal(reply.ok, false);
  assert.match(reply.error, /Is Claude Code installed/);
  proc.stdin.end();
});

test('install.sh registers a working launcher, even with quotes and spaces in paths', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync, chmodSync } = await import('node:fs');
  const home = mkdtempSync(path.join(tmpdir(), "at home 'q' "));
  const bin = path.join(home, "my bin's");
  mkdirSync(bin, { recursive: true });
  mkdirSync(path.join(home, '.config', 'google-chrome'), { recursive: true });
  // Fake claude on PATH under a hostile-looking directory name.
  writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n[ "$1" = "--version" ] && echo "7.7.7 (Installed Fake)"\n`);
  chmodSync(path.join(bin, 'claude'), 0o755);
  const extId = 'a'.repeat(32);
  const out = execFileSync('bash', ['tools/claude-code-bridge/install.sh', extId], {
    env: { ...process.env, HOME: home, XDG_DATA_HOME: '', PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` },
  }).toString();
  assert.match(out, /registered for google-chrome/);
  const manifestPath = path.join(home, '.config/google-chrome/NativeMessagingHosts/com.attacktrail.claude_code.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${extId}/`]);
  assert.equal(manifest.type, 'stdio');

  // Run the launcher exactly as Chrome would (empty environment) and ping.
  const proc = spawn(manifest.path, [], { env: {}, stdio: ['pipe', 'pipe', 'inherit'] });
  const body = Buffer.from(JSON.stringify({ type: 'ping' }));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  proc.stdin.write(Buffer.concat([head, body]));
  const reply = await new Promise((r) => proc.stdout.once('data', (d) => r(JSON.parse(d.subarray(4).toString()))));
  proc.stdin.end();
  assert.equal(reply.ok, true);
  assert.equal(reply.claude, '7.7.7 (Installed Fake)');
});

test('install.sh rejects malformed extension ids', async () => {
  const { spawnSync } = await import('node:child_process');
  for (const bad of ['', 'abc', 'Z'.repeat(32), 'a'.repeat(31) + '"']) {
    const r = spawnSync('bash', ['tools/claude-code-bridge/install.sh', bad]);
    assert.equal(r.status, 1, `id ${JSON.stringify(bad)} must be rejected`);
  }
});

test('ATTACKTRAIL_CLAUDE_JS runs the CLI entry with node (Windows .cmd installs), no shell', async () => {
  const { writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(path.join(tmpdir(), 'at-js-'));
  const js = path.join(dir, 'cli.js');
  const log = path.join(dir, 'argv.json');
  writeFileSync(
    js,
    `const fs=require('fs');const a=process.argv.slice(2);if(a[0]!=='--version')fs.writeFileSync(${JSON.stringify(log)},JSON.stringify(a));
     if(a[0]==='--version'){console.log('5.5.5 (JS entry)');process.exit(0)}
     let i='';process.stdin.on('data',d=>i+=d).on('end',()=>process.stdout.write(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'got:'+i})));`,
  );
  const proc = spawn(process.execPath, ['tools/claude-code-bridge/host.mjs'], {
    env: { ...process.env, ATTACKTRAIL_CLAUDE_BIN: '/nonexistent/claude.cmd', ATTACKTRAIL_CLAUDE_JS: js },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const replies = [];
  let buf = Buffer.alloc(0);
  proc.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      replies.push(JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString()));
      buf = buf.subarray(4 + buf.readUInt32LE(0));
    }
  });
  const send = (m) => {
    const b = Buffer.from(JSON.stringify(m));
    const hd = Buffer.alloc(4);
    hd.writeUInt32LE(b.length);
    proc.stdin.write(Buffer.concat([hd, b]));
  };
  send({ type: 'ping' });
  send({ type: 'analyze', system: 'a "quoted" & | > system prompt', prompt: 'ARTICLE', model: 'opus' });
  for (let i = 0; i < 100 && replies.length < 2; i++) await new Promise((r) => setTimeout(r, 30));
  proc.stdin.end();
  // Replies arrive in completion order (the extension uses one message per port).
  const ping = replies.find((r) => 'claude' in r);
  const analysis = replies.find((r) => 'text' in r);
  assert.equal(ping?.claude, '5.5.5 (JS entry)');
  assert.equal(analysis?.ok, true);
  assert.equal(analysis?.text, 'got:ARTICLE');
  const argv = JSON.parse(readFileSync(log, 'utf8'));
  assert.equal(argv[argv.indexOf('--system-prompt') + 1], 'a "quoted" & | > system prompt', 'args reach claude verbatim');
});
