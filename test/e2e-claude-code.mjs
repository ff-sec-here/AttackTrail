// Real end-to-end run of the "Claude Code (local)" provider: Chromium starts the
// native host, which calls the locally installed `claude` CLI (uses your plan).
// usage: npm run build && node test/e2e-claude-code.mjs [model]
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { execSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

const model = process.argv[2] || 'haiku';
const fixture = process.argv[3] || 'test/fixtures/sample-writeup.html';
const outDir = path.resolve('.e2e-out/claude-code');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

// Test copy of the extension with the optional permissions pre-granted.
const ext = path.join(outDir, 'ext');
cpSync('dist', ext, { recursive: true });
const manifest = JSON.parse(readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('<all_urls>');
manifest.permissions.push('nativeMessaging');
writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));

const html = readFileSync(fixture);
const server = http.createServer((_, res) => res.end(html)).listen(8766);

const profile = path.join(outDir, 'profile');
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--headless=new'],
});
let sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const extId = new URL(sw.url()).host;

// Register the native host for this profile (what install.sh does per browser).
const launcher = path.join(outDir, 'claude-code-host');
const claudeBin = execSync('command -v claude').toString().trim();
writeFileSync(launcher, `#!/bin/sh\nexport ATTACKTRAIL_CLAUDE_BIN="${claudeBin}"\nexec "${process.execPath}" "${path.resolve('tools/claude-code-bridge/host.mjs')}"\n`);
chmodSync(launcher, 0o755);
mkdirSync(path.join(profile, 'NativeMessagingHosts'), { recursive: true });
writeFileSync(
  path.join(profile, 'NativeMessagingHosts', 'com.attacktrail.claude_code.json'),
  JSON.stringify({ name: 'com.attacktrail.claude_code', description: 'test', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${extId}/`] }),
);

const article = await ctx.newPage();
await article.goto('http://localhost:8766/post.html');
const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost:8766/*' }))[0].id);
await sw.evaluate(
  async (m) => chrome.storage.local.set({ settings: { provider: 'claudecode', keys: {}, models: { claudecode: m }, customBaseUrl: '', maxChars: 150000, autoAnalyze: false, compact: false } }),
  model,
);

const panel = await ctx.newPage();
await panel.setViewportSize({ width: 400, height: 1400 });
const errors = [];
panel.on('pageerror', (e) => errors.push(String(e)));
await panel.goto(`chrome-extension://${extId}/sidepanel.html?tabId=${tabId}`);

// Settings → Test connection.
await panel.click('.topbar > .icon-btn');
await panel.click('text=Test connection');
await panel.locator('[role=status]').filter({ hasText: /Connected|✗/ }).waitFor({ timeout: 30000 });
const status = await panel.textContent('[role=status]');
console.log('test connection:', status);
await panel.screenshot({ path: path.join(outDir, 'settings.png'), fullPage: true });
assert.match(status, /Connected/);

// Analyze for real.
await panel.goto(`chrome-extension://${extId}/sidepanel.html?tabId=${tabId}`);
await panel.waitForSelector('.btn.primary');
console.log('button:', await panel.textContent('.btn.primary'));
const t = Date.now();
await panel.click('.btn.primary');
await panel.waitForSelector('.chain .step, .error-title, .notice', { timeout: 300000 });
await panel.waitForTimeout(300);
const err = await panel.$('.error-title');
if (err) console.log('ERROR:', await err.textContent(), await panel.textContent('.state p').catch(() => ''));
const steps = await panel.$$eval('.chain .step .step-title', (els) => els.map((e) => e.textContent));
const anchored = await panel.$$eval('.chain .step', (els) => els.filter((e) => Number(e.dataset.anchorNum) >= 0).length);
console.log(`analysis took ${((Date.now() - t) / 1000).toFixed(1)}s →`, steps.length, 'steps,', anchored, 'anchored');
const stored = await sw.evaluate(async () => Object.values((await chrome.storage.local.get('analysisCache')).analysisCache ?? {})[0]?.path.steps ?? []);
stored.forEach((s, i) => console.log(`  ${i + 1}. ${s.title}  (parent ${s.parentIndex >= 0 ? s.parentIndex + 1 : '-'}${s.edgeLabel ? `, "${s.edgeLabel}"` : ''})`));
assert.ok(stored.every((s, i) => Number.isInteger(s.parentIndex) && s.parentIndex < i), 'real model returns valid parent links');
await panel.screenshot({ path: path.join(outDir, 'result.png'), fullPage: true });
// The finished analysis opens the expanded graph on the article.
await article.bringToFront();
await article.setViewportSize({ width: 1400, height: 900 });
await article.locator('.gnode').first().waitFor({ timeout: 10000 });
await article.waitForTimeout(400);
await article.screenshot({ path: path.join(outDir, 'graph.png'), animations: 'disabled' });
assert.ok(steps.length >= 3, 'got an attack path');
assert.ok(anchored >= steps.length - 1, 'steps link back to the article');
assert.deepEqual(errors, []);
console.log('CLAUDE CODE E2E PASSED');
await ctx.close();
server.close();
