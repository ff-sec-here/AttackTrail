// Talks to tools/claude-code-bridge/host.mjs over the native messaging protocol.
// Smoke test against the REAL claude CLI. usage: node test/host-smoke.mjs [--analyze]
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const host = spawn(process.execPath, ['tools/claude-code-bridge/host.mjs'], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = Buffer.alloc(0);
const waiters = [];
host.stdout.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
    const len = buf.readUInt32LE(0);
    waiters.shift()(JSON.parse(buf.subarray(4, 4 + len).toString()));
    buf = buf.subarray(4 + len);
  }
});
function call(msg) {
  const body = Buffer.from(JSON.stringify(msg));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  host.stdin.write(Buffer.concat([head, body]));
  return new Promise((r) => waiters.push(r));
}

const ping = await call({ type: 'ping' });
console.log('ping', ping);
assert.equal(ping.ok, true);

if (process.argv.includes('--analyze')) {
  const t = Date.now();
  const res = await call({
    type: 'analyze',
    model: 'haiku',
    system: 'Reply with JSON only: {"steps": [string]} listing the attack steps in the text.',
    prompt: '<article>[b0 p] Attacker opens a GitHub issue with a prompt injection. [b1 p] The agent runs the payload and dumps the runner token. [b2 p] The token poisons the build cache.</article>',
  });
  console.log('analyze', (Date.now() - t) / 1000 + 's', res.ok ? res.text : res.error);
  assert.equal(res.ok, true);
  assert.ok(JSON.parse(res.text.replace(/^```json\s*|```\s*$/g, '')).steps.length >= 2);
}
host.stdin.end();
console.log('HOST TEST PASSED');
