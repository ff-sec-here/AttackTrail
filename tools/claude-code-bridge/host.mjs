#!/usr/bin/env node
// AttackTrail ↔ Claude Code native messaging host.
//
// Chrome starts this process only when AttackTrail (with the "Claude Code"
// provider selected) opens a native port, and it exits when the port closes.
// It runs the official `claude` CLI in print mode with every tool disabled, so
// the article text (untrusted) can only produce text, never actions.
//
// Protocol: Chrome native messaging (uint32 little-endian length + UTF-8 JSON).
//   → {type:"ping"}                                  ← {ok, host, claude}
//   → {type:"analyze", system, prompt, model?}       ← {ok, text, model, usage} | {ok:false, error}
import { spawn, execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const HOST_VERSION = '0.1.0';
const CLAUDE_BIN = process.env.ATTACKTRAIL_CLAUDE_BIN || 'claude';
// Windows npm installs ship claude.cmd, which Node can only start through a
// shell. Running the CLI's JS entry with node avoids cmd.exe parsing our args.
const CLAUDE_JS = process.env.ATTACKTRAIL_CLAUDE_JS || '';
const claudeCommand = (args) => (CLAUDE_JS ? [process.execPath, [CLAUDE_JS, ...args]] : [CLAUDE_BIN, args]);
const TIMEOUT_MS = Number(process.env.ATTACKTRAIL_TIMEOUT_MS || 10 * 60 * 1000);
const MAX_RESPONSE_BYTES = 1024 * 1024; // Chrome's limit for host → extension messages
const MODEL_RE = /^(opus|sonnet|haiku|fable|claude-[a-z0-9.-]+)$/i;

const children = new Set();

// ------------------------------------------------------------ framing

let buffer = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const len = buffer.readUInt32LE(0);
    if (buffer.length < 4 + len) break;
    const body = buffer.subarray(4, 4 + len).toString('utf8');
    buffer = buffer.subarray(4 + len);
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      send({ ok: false, error: 'Bad message from extension.' });
      continue;
    }
    void handle(msg);
  }
});
// Port closed (panel closed, request cancelled): stop any running claude and exit.
process.stdin.on('end', shutdown);
process.on('SIGTERM', shutdown);

function send(obj) {
  let json = JSON.stringify(obj);
  if (Buffer.byteLength(json) > MAX_RESPONSE_BYTES) {
    json = JSON.stringify({ ok: false, error: 'Response from Claude Code was larger than 1 MB.' });
  }
  const body = Buffer.from(json, 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

/** Kill claude and anything it started (it runs in its own process group). */
function killTree(child) {
  if (process.platform === 'win32') {
    // No process groups on Windows: taskkill /T ends the whole tree.
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

function shutdown() {
  for (const c of children) killTree(c);
  setTimeout(() => process.exit(0), 200);
}

// ------------------------------------------------------------ handlers

async function handle(msg) {
  try {
    if (msg.type === 'ping') {
      send({ ok: true, host: HOST_VERSION, claude: await claudeVersion() });
    } else if (msg.type === 'analyze') {
      send(await analyze(msg));
    } else {
      send({ ok: false, error: `Unknown message type: ${msg.type}` });
    }
  } catch (err) {
    send({ ok: false, error: String(err?.message ?? err) });
  }
}

function claudeVersion() {
  return new Promise((resolve, reject) => {
    const [cmd, args] = claudeCommand(['--version']);
    execFile(cmd, args, { timeout: 15000 }, (err, stdout) => {
      if (err) reject(new Error(`Could not run "${CLAUDE_JS || CLAUDE_BIN}". Is Claude Code installed? (${err.code ?? err.message})`));
      else resolve(stdout.trim());
    });
  });
}

function analyze({ system, prompt, model }) {
  if (typeof prompt !== 'string' || !prompt) return Promise.resolve({ ok: false, error: 'Empty prompt.' });

  const args = [
    '-p',
    '--output-format', 'json',
    '--tools', '', // no tools: the model can only answer with text
    '--strict-mcp-config', // ignore the user's MCP servers
    '--no-session-persistence',
    '--disable-slash-commands',
  ];
  if (typeof system === 'string' && system) args.push('--system-prompt', system);
  if (typeof model === 'string' && MODEL_RE.test(model.trim())) args.push('--model', model.trim());

  // Empty scratch dir so no project CLAUDE.md or settings get picked up.
  const cwd = mkdtempSync(path.join(tmpdir(), 'attacktrail-'));

  return new Promise((resolve) => {
    const [cmd, cmdArgs] = claudeCommand(args);
    const child = spawn(cmd, cmdArgs, { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    children.add(child);
    let out = '';
    let err = '';
    const timer = setTimeout(() => killTree(child), TIMEOUT_MS);

    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      children.delete(child);
      rmSync(cwd, { recursive: true, force: true });
      resolve({ ok: false, error: `Could not start Claude Code: ${e.message}` });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      children.delete(child);
      rmSync(cwd, { recursive: true, force: true });
      if (signal) return resolve({ ok: false, error: `Claude Code stopped (${signal}).` });

      let result;
      try {
        result = JSON.parse(out);
      } catch {
        return resolve({ ok: false, error: (err || out || `claude exited with code ${code}`).trim().slice(0, 500) });
      }
      if (result.is_error || result.subtype !== 'success') {
        return resolve({ ok: false, error: String(result.result || result.subtype || 'Claude Code returned an error.').slice(0, 500) });
      }
      resolve({
        ok: true,
        text: String(result.result ?? ''),
        model: Object.keys(result.modelUsage ?? {})[0] ?? model ?? '',
        usage: result.usage ?? null,
      });
    });

    child.stdin.end(prompt);
  });
}
