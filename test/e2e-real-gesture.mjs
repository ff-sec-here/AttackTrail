// Verifies the real user-gesture flow that Playwright alone cannot drive:
// production manifest (activeTab only, no <all_urls>), real side panel,
// OS-level Alt+Shift+K keystrokes (the extension's _execute_action command,
// the same activation path as clicking the toolbar icon).
//
// Needs an X display and xdotool:  xvfb-run -a node test/e2e-real-gesture.mjs
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

if (!process.env.DISPLAY) throw new Error('No DISPLAY: run with xvfb-run -a');
const out = path.resolve('.e2e-out/gesture');
rmSync(out, { recursive: true, force: true });
const ext = path.join(out, 'ext');
cpSync('dist', ext, { recursive: true });
const manifest = JSON.parse(readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
assert.ok(!manifest.host_permissions.includes('<all_urls>'), 'must test the production permission model');

const page = (name, extra = '') =>
  `<!doctype html><title>${name}</title><body style="font:18px serif;max-width:700px;margin:40px auto"><article><h1>${name}</h1><h2>${name} section one</h2><p>${'Body text. '.repeat(120)}</p><h2>${name} section two</h2><p>${'More text. '.repeat(120)}</p>${extra}</article></body>`;
const server = http
  .createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/a') res.end(page('Post A', '<a id="next" href="/b">next post</a>'));
    else if (req.url === '/b') res.end(page('Post B'));
    else if (req.url === '/c') res.end(page('Post C'));
    else res.end(page('Other'));
  })
  .listen(8768);

const ctx = await chromium.launchPersistentContext(path.join(out, 'profile'), {
  headless: false,
  viewport: null,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--window-size=1400,900', '--window-position=0,0'],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));

// Confirm Chrome actually bound the shortcut for this unpacked extension.
const commands = await sw.evaluate(() => chrome.commands.getAll());
const shortcut = commands.find((c) => c.name === '_execute_action')?.shortcut;
console.log('bound shortcut:', JSON.stringify(shortcut));
assert.ok(shortcut, 'Alt+Shift+K must be bound (Chrome drops suggested keys that conflict)');

const pressShortcut = async (p) => {
  await p.bringToFront();
  const wid = execFileSync('xdotool', ['search', '--onlyvisible', '--class', 'chromium']).toString().trim().split('\n').pop();
  execFileSync('xdotool', ['windowfocus', '--sync', wid]); // no window manager under Xvfb, so focus directly
  execFileSync('xdotool', ['key', '--clearmodifiers', 'alt+shift+k']);
  await new Promise((r) => setTimeout(r, 1800));
};

// Read the real side panel's text over CDP (it is not a Playwright page).
const cdpPage = ctx.pages()[0] ?? (await ctx.newPage());
const cdp = await ctx.newCDPSession(cdpPage);
let msgId = 0;
async function panelText() {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const t = targetInfos.find((x) => x.url.includes('/sidepanel.html'));
  if (!t) return '(side panel not open)';
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: false });
  const id = ++msgId;
  const value = await new Promise((resolve) => {
    const on = (ev) => {
      if (ev.sessionId !== sessionId) return;
      const m = JSON.parse(ev.message);
      if (m.id === id) {
        cdp.off('Target.receivedMessageFromTarget', on);
        resolve(m.result?.result?.value ?? '');
      }
    };
    cdp.on('Target.receivedMessageFromTarget', on);
    cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: "document.body.innerText.replace(/\\s+/g,' ')", returnByValue: true } }),
    });
  });
  await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  return value;
}
async function panelEval(expression, userGesture = false) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const t = targetInfos.find((x) => x.url.includes('/sidepanel.html'));
  if (!t) throw new Error('side panel not open');
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: false });
  const id = ++msgId;
  const value = await new Promise((resolve) => {
    const on = (ev) => {
      if (ev.sessionId !== sessionId) return;
      const m = JSON.parse(ev.message);
      if (m.id === id) {
        cdp.off('Target.receivedMessageFromTarget', on);
        resolve(m.result?.result?.value);
      }
    };
    cdp.on('Target.receivedMessageFromTarget', on);
    cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true, userGesture } }),
    });
  });
  await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  return value;
}

const results = [];
const expectPanel = async (label, re) => {
  const text = await panelText();
  const ok = re.test(text);
  results.push({ label, ok });
  console.log(`${ok ? '✔' : '✖'} ${label.padEnd(44)} → ${text.slice(0, 90)}`);
};

const a = cdpPage;
await a.goto('http://localhost:8768/a');
await expectPanel('before any gesture: panel closed', /side panel not open/);

await pressShortcut(a);
await expectPanel('shortcut on Post A: panel opens on Post A', /AttackTrail .*Post A Map the attack path|AttackTrail .*Post A ATTACK PATH/);

const c = await ctx.newPage();
await c.goto('http://localhost:8768/c');
await c.bringToFront();
await new Promise((r) => setTimeout(r, 1500));
await expectPanel('new tab Post C, no gesture yet: asks access', /Allow AttackTrail to read this page/);
await pressShortcut(c);
await expectPanel('shortcut on Post C: panel shows Post C', /Post C/);

await a.bringToFront();
await new Promise((r) => setTimeout(r, 1500));
await expectPanel('back to tab A: panel shows Post A again', /Post A/);

await a.click('#next');
await a.waitForURL('**/b');
await new Promise((r) => setTimeout(r, 1500));
const afterNav = await panelText();
console.log(`  after same-tab navigation to B (activeTab revoked): ${afterNav.slice(0, 80)}`);
assert.ok(!/Post A/.test(afterNav), 'must not keep showing the previous article');
await pressShortcut(a);
await expectPanel('shortcut on Post B: panel shows Post B', /Post B/);

// ---- Claude Code provider: real optional-permission prompt + automatic panel reload.
// Register a native host for this profile that uses a fake claude (no quota used).
{
  const { writeFileSync, mkdirSync, chmodSync } = await import('node:fs');
  const extId = new URL(sw.url()).host;
  const launcher = path.join(out, 'host-launcher');
  writeFileSync(launcher, `#!/bin/sh\nexport ATTACKTRAIL_CLAUDE_BIN=${JSON.stringify(path.resolve('test/host/fake-claude.sh'))}\nexport FAKE_LOG=${JSON.stringify(path.join(out, 'fake.log'))}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.resolve('tools/claude-code-bridge/host.mjs'))}\n`);
  chmodSync(launcher, 0o755);
  mkdirSync(path.join(out, 'profile', 'NativeMessagingHosts'), { recursive: true });
  writeFileSync(path.join(out, 'profile', 'NativeMessagingHosts', 'com.attacktrail.claude_code.json'), JSON.stringify({ name: 'com.attacktrail.claude_code', description: 't', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${extId}/`] }));

  assert.equal(await sw.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] })), false, 'starts without nativeMessaging');
  const reloadMarker = await panelEval("window.__marker = Math.random(); String(window.__marker)");
  await panelEval("document.querySelector('.topbar > .icon-btn').click(); true");
  await new Promise((r) => setTimeout(r, 500));
  await panelEval("Array.from(document.querySelectorAll('.provider-opt')).find(b => b.textContent.includes('Claude Code')).click(); true");
  await new Promise((r) => setTimeout(r, 300));
  // Trusted click on Save → Chrome shows the real permission prompt.
  void panelEval("Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Save').click(); true", true);
  await new Promise((r) => setTimeout(r, 1500));
  execFileSync('xdotool', ['key', 'Tab', 'Return']); // Chrome focuses Deny by default; Tab moves to Allow
  await new Promise((r) => setTimeout(r, 2500));
  const granted = await sw.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] }));
  console.log(`${granted ? '✔' : '✖'} permission prompt accepted → nativeMessaging granted`);
  results.push({ label: 'nativeMessaging granted via real prompt', ok: granted });
  const marker = await panelEval('String(window.__marker)');
  const reloaded = marker !== reloadMarker;
  console.log(`${reloaded ? '✔' : '✖'} panel reloaded itself after the grant`);
  results.push({ label: 'panel reloaded after grant', ok: reloaded });
  const hasApi = await panelEval("typeof chrome.runtime.connectNative === 'function'");
  console.log(`${hasApi ? '✔' : '✖'} connectNative available in the reloaded panel`);
  results.push({ label: 'connectNative available', ok: hasApi });
  // Test connection from the reloaded panel.
  await panelEval("document.querySelector('.topbar > .icon-btn').click(); true");
  await new Promise((r) => setTimeout(r, 400));
  void panelEval("Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Test connection').click(); true", true);
  let status = '';
  for (let i = 0; i < 30 && !/Connected|✗/.test(status); i++) {
    await new Promise((r) => setTimeout(r, 300));
    status = (await panelEval("document.querySelector('[role=status]')?.textContent ?? ''")) ?? '';
  }
  const connected = /Connected: bridge .*Fake Claude/.test(status);
  console.log(`${connected ? '✔' : '✖'} Test connection → ${status}`);
  results.push({ label: 'Test connection after grant', ok: connected });
}

await ctx.close();
server.close();
const failed = results.filter((r) => !r.ok);
assert.equal(failed.length, 0, `failed: ${failed.map((f) => f.label).join('; ')}`);
console.log('REAL GESTURE E2E PASSED');
