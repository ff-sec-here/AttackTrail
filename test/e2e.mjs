// End-to-end test for AttackTrail with a mocked Anthropic API.
// usage: node test/e2e.mjs [distDir] [articleHtmlPath] [outDir]
// Defaults: dist/, test/fixtures/sample-writeup.html, .e2e-out/
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [distDir = 'dist', articlePath = 'test/fixtures/sample-writeup.html', outDir = '.e2e-out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
rmSync(path.join(outDir, 'profile'), { recursive: true, force: true });

// Test copy of the extension with <all_urls> so scripting works without a toolbar click.
const ext = path.join(outDir, 'ext');
rmSync(ext, { recursive: true, force: true });
cpSync(distDir, ext, { recursive: true });
const manifest = JSON.parse(readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('<all_urls>');
writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));

// Serve the article.
const html = readFileSync(articlePath);
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/post')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  } else {
    res.writeHead(404);
    res.end();
  }
}).listen(8765);

const ctx = await chromium.launchPersistentContext(path.join(outDir, 'profile'), {
  headless: false,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--headless=new'],
  viewport: { width: 1280, height: 800 },
  acceptDownloads: true,
});

let sw = ctx.serviceWorkers()[0];
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
console.log('extension id', extId);

let capturedRequest = null;
let mockMode = 'ok'; // ok | 401 | not-attack
let capturedHeaders = null;
await ctx.route('https://api.anthropic.com/**', async (route) => {
  const req = route.request();
  if (req.method() === 'OPTIONS') {
    return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
  }
  capturedRequest = JSON.parse(req.postData());
  capturedHeaders = req.headers();
  const prompt = capturedRequest.messages[0].content;
  const h2 = prompt.split('\n').filter((l) => /^\[b\d+ h2\]/.test(l)).map((l) => /^\[(b\d+)/.exec(l)[1]);
  console.log('hidden injection sent to model:', prompt.includes('PWNED'), 'h2 count', h2.length);
  const order = ['A workflow issue', 'Prompting the prompter', 'Codex sandbox escape', 'debug pipes', '__environ', 'Cache', 'the final attack'];
  const idFor = (needle) => (h2.length ? h2[order.indexOf(needle) % h2.length] : 'b9999');
  if (mockMode === '401') {
    return route.fulfill({ status: 401, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) });
  }
  if (mockMode === 'not-attack') {
    const body = { isAttackWriteup: false, title: 'A recipe', target: '', summary: 'Not security related.', severity: 'info', steps: [] };
    return route.fulfill({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: JSON.stringify(body) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) });
  }
  const out = {
    isAttackWriteup: true,
    title: 'Backdooring Codex releases via GitHub Actions',
    target: 'openai/codex · @openai/codex npm',
    summary: 'A prompt injection in an issue-labeling workflow gives code execution in the Codex sandbox, which escapes through CLR debug pipes, steals runner secrets from memory and poisons the Actions cache to backdoor the npm release.',
    severity: 'critical',
    steps: [
      { title: 'issue-labeler.yml', subtitle: 'issues: opened', description: 'A workflow runs the Codex agent on every new issue and places the issue text straight into the prompt.', category: 'asset', edgeLabel: '', critical: false, mitreId: '', mitreName: '', anchor: idFor('A workflow issue'), parentIndex: -1 },
      { title: 'Prompt injection', subtitle: 'base64-gzip payload', description: 'The issue body closes the real prompt and makes the agent run an encoded payload the guardrails cannot inspect.', category: 'vector', edgeLabel: 'carries', critical: true, mitreId: 'T1059.004', mitreName: 'Unix Shell', anchor: idFor('Prompting the prompter'), parentIndex: 0 },
      { title: 'Guardrails bypassed', subtitle: 'encoded payload', description: 'Because the payload is gzip-compressed and base64-encoded, the guardrails cannot assess it before it runs.', category: 'defense', edgeLabel: 'slips past', critical: false, mitreId: '', mitreName: '', anchor: idFor('Prompting the prompter'), parentIndex: 1 },
      { title: 'Codex sandbox', subtitle: 'workspace-write', description: 'The payload gets a shell in the workspace-write sandbox with network and ptrace blocked.', category: 'execution', edgeLabel: 'runs in', critical: false, mitreId: '', mitreName: '', anchor: idFor('Codex sandbox escape'), parentIndex: 1 },
      { title: '/tmp debug pipes', subtitle: 'clr-debug-pipe', description: 'The .NET runner leaves unauthenticated CLR debugger pipes in /tmp, reachable with plain open().', category: 'escalation', edgeLabel: 'escapes via', critical: true, mitreId: 'T1611', mitreName: 'Escape to Host', anchor: idFor('debug pipes'), parentIndex: 3 },
      { title: 'Runtime token', subtitle: '__environ', description: 'Reading Runner.Worker memory through the debugger exposes ACTIONS_RUNTIME_TOKEN.', category: 'credential', edgeLabel: 'reads', critical: false, mitreId: 'T1552', mitreName: 'Unsecured Credentials', anchor: idFor('__environ'), parentIndex: 4 },
      { title: 'Cache poisoning', subtitle: 'actions/cache', description: 'The token is used to write a poisoned cache entry that a release workflow later restores.', category: 'persistence', edgeLabel: 'poisons', critical: false, mitreId: '', mitreName: '', anchor: idFor('Cache'), parentIndex: 5 },
      { title: '@openai/codex release', subtitle: 'npm publish', description: 'The release pipeline publishes a backdoored package to millions of developers.', category: 'supplychain', edgeLabel: 'publishes', critical: true, mitreId: 'T1195.002', mitreName: 'Compromise Software Supply Chain', anchor: idFor('the final attack'), parentIndex: 6 },
      { title: 'Auto-update users', subtitle: 'no diff review', description: 'Developers with auto-update get the backdoor without any review.', category: 'blast', edgeLabel: 'lands on', critical: false, mitreId: '', mitreName: '', anchor: 'b-invalid', parentIndex: 7 },
    ],
  };
  await route.fulfill({
    status: 200,
    headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'request-id': 'req_test' },
    body: JSON.stringify({
      id: 'msg_test', type: 'message', role: 'assistant', model: capturedRequest.model,
      content: [{ type: 'text', text: JSON.stringify(out) }],
      stop_reason: 'end_turn', stop_sequence: null, stop_details: null,
      usage: { input_tokens: 1000, output_tokens: 500 },
    }),
  });
});

// Article tab.
const article = await ctx.newPage();
await article.goto('http://localhost:8765/post.html', { waitUntil: 'domcontentloaded' });
await article.waitForTimeout(500);
const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost:8765/*' }))[0].id);

// Seed settings with a fake key.
await sw.evaluate(async () => chrome.storage.local.set({ settings: { provider: 'anthropic', keys: { anthropic: 'sk-ant-test' }, models: {}, customBaseUrl: '', maxChars: 150000, autoAnalyze: false, compact: false } }));

// Panel as a page pinned to the article tab, sized like a side panel.
const panel = await ctx.newPage();
await panel.setViewportSize({ width: 400, height: 3200 }); // tall: no scrollbar, so full-page captures keep the full 400px width
const errors = [];
panel.on('pageerror', (e) => errors.push(String(e)));
panel.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
await panel.goto(`chrome-extension://${extId}/sidepanel.html?tabId=${tabId}`);
await panel.waitForSelector('.page-title', { timeout: 10000 });
await panel.waitForTimeout(400);
await panel.screenshot({ path: path.join(outDir, '1-ready.png'), fullPage: false });

const extract = await panel.evaluate(() => ({ title: document.querySelector('.page-title')?.textContent, toc: document.querySelectorAll('.toc-li').length, btn: document.querySelector('.btn.primary')?.textContent }));
console.log('ready state', extract);

await panel.click('.btn.primary');
await panel.waitForSelector('.chain .step', { timeout: 15000 });
await panel.waitForTimeout(300);
// The finished analysis opens the expanded attack path on the page itself.
await article.bringToFront();
await article.waitForTimeout(600);
const overlayHost = await article.$('#attacktrail-overlay-host');
console.log('on-page overlay present', !!overlayHost);
// Expanded view is a branching graph (Playwright pierces the overlay's shadow root).
const gnodes = await article.locator('.gnode').count();
const gedges = await article.locator('.gedge').count();
const branchTops = await article.evaluate(() => {
  const root = document.getElementById('attacktrail-overlay-host').shadowRoot;
  return ['2', '3'].map((i) => root.querySelector(`.gnode[data-step="${i}"]`).style.top);
});
console.log('graph nodes', gnodes, 'edges', gedges, 'branch rows', branchTops.join(' / '));
assert.equal(gnodes, 9);
assert.equal(gedges, 8);
assert.equal(branchTops[0], branchTops[1], 'both children of "Prompt injection" sit on the same row');
await article.screenshot({ path: path.join(outDir, '2b-on-page-expanded.png'), animations: 'disabled' });
// Hover → popover with the step's description.
await article.locator('.gnode[data-step="2"]').hover();
await article.locator('.pop:not([hidden])').waitFor({ timeout: 3000 });
const popText = await article.locator('.pop').textContent();
console.log('popover:', popText.slice(0, 80));
assert.match(popText, /guardrails cannot assess it/);
assert.match(popText, /Click the node to read this section/);
await article.screenshot({ path: path.join(outDir, '2d-graph-popover.png'), animations: 'disabled' });
// Popover opens on the roomier side: "Guardrails" (left branch) gets it on the left.
const sides = await article.evaluate(() => {
  const root = document.getElementById('attacktrail-overlay-host').shadowRoot;
  const n = root.querySelector('.gnode[data-step="2"]').getBoundingClientRect();
  const p = root.querySelector('.pop').getBoundingClientRect();
  return { popRight: p.right, nodeLeft: n.left };
});
assert.ok(sides.popRight <= sides.nodeLeft, 'popover for a left-side node opens to its left');
// Graph / Steps toggle.
await article.locator('.seg-btn', { hasText: 'Steps' }).click();
assert.equal(await article.locator('.card').count(), 9, 'Steps view shows every step as a card');
assert.match(await article.locator('.connector').nth(2).textContent(), /from 02 · runs in/, 'branch connector names its parent');
await article.locator('.seg-btn', { hasText: 'Graph' }).click();
await article.locator('.gnode').first().waitFor();
// Click a node → overlay closes and the article scrolls to that section.
const yBeforeNode = await article.evaluate(() => scrollY);
await article.locator('.gnode[data-step="4"]').click();
await article.waitForTimeout(1200);
const afterNode = await article.evaluate(() => ({ y: scrollY, flash: document.querySelectorAll('.attacktrail-flash').length }));
const overlayStillOpen = await article.locator('.backdrop').count();
console.log('node click: scrolled', yBeforeNode, '→', afterNode.y, 'overlay open', overlayStillOpen);
assert.ok(afterNode.y > yBeforeNode && afterNode.flash === 1, 'node click scrolls to and highlights its section');
assert.equal(overlayStillOpen, 0, 'graph closes after jumping to the section');
await article.evaluate(() => scrollTo(0, 0));
await article.waitForTimeout(300);
// Reopen from the floating launcher for the Escape check below.
await article.locator('.launch').click();
await article.locator('.gnode').first().waitFor();
await article.keyboard.press('Escape');
await article.waitForTimeout(300);
await article.screenshot({ path: path.join(outDir, '2c-on-page-launcher.png') });
await panel.bringToFront();
console.log('request model', capturedRequest.model, 'output_config', JSON.stringify(capturedRequest.output_config).slice(0, 120), 'fallbacks', capturedRequest.fallbacks, 'beta', capturedHeaders['anthropic-beta'], 'browser hdr', capturedHeaders['anthropic-dangerous-direct-browser-access']);
const firstPrompt = capturedRequest.messages[0].content;
console.log('prompt chars', capturedRequest.messages[0].content.length, 'system has untrusted note', capturedRequest.system.includes('untrusted'));
await panel.screenshot({ path: path.join(outDir, '2-expanded.png'), fullPage: true });
// The panel must never scroll sideways at side-panel widths.
const overflow = await panel.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const wide = Array.from(document.querySelectorAll('body *'))
    .filter((e) => e.getBoundingClientRect().right > vw + 0.5)
    .slice(0, 5)
    .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]} right=${Math.round(e.getBoundingClientRect().right)}`);
  return { vw, sw: document.documentElement.scrollWidth, wide };
});
console.log('panel overflow check', JSON.stringify(overflow));

// Click step 4 -> article should scroll there and flash.
const before = await article.evaluate(() => scrollY);
await panel.click('.chain .step[data-step="3"] .step-card');
await article.waitForTimeout(1200);
const after = await article.evaluate(() => ({ y: scrollY, flash: document.querySelectorAll('.attacktrail-flash').length }));
console.log('scroll before', before, 'after', after);
await panel.waitForTimeout(500);
const states = await panel.evaluate(() => Array.from(document.querySelectorAll('.chain .step')).map((li) => li.dataset.state).join(','));
console.log('step states after scroll', states);
const tocStates = await panel.evaluate(() => Array.from(document.querySelectorAll('.toc-li')).map((li) => li.dataset.state[0]).join(''));
console.log('toc states', tocStates);
await article.bringToFront(); await article.screenshot({ path: path.join(outDir, '3-article.png') });
await panel.bringToFront(); await panel.screenshot({ path: path.join(outDir, '4-progress.png'), fullPage: true });

// Compact mode.
await panel.click('.card-head .btn.small:not(.primary)');
await panel.waitForTimeout(300);
await panel.screenshot({ path: path.join(outDir, '5-compact.png'), fullPage: true });

// Exports.
await panel.click('.topbar .menu-wrap .icon-btn');
await panel.waitForSelector('.menu');
await panel.screenshot({ path: path.join(outDir, '6-menu.png') });
const [dl] = await Promise.all([panel.waitForEvent('download'), panel.click('.menu-item:nth-child(1)')]);
await dl.saveAs(path.join(outDir, 'export.png'));
await panel.click('.topbar .menu-wrap .icon-btn');
const [dl2] = await Promise.all([panel.waitForEvent('download'), panel.click('.menu-item:nth-child(3)')]);
await dl2.saveAs(path.join(outDir, 'export.mmd'));
await panel.click('.topbar .menu-wrap .icon-btn');
const [dl3] = await Promise.all([panel.waitForEvent('download'), panel.click('.menu-item:nth-child(4)')]);
await dl3.saveAs(path.join(outDir, 'export.json'));

// Settings view.
await panel.click('.topbar > .icon-btn');
await panel.waitForSelector('.settings');
await panel.screenshot({ path: path.join(outDir, '7-settings.png'), fullPage: true });

// Reload panel: result should come from cache without a new request.
capturedRequest = null;
await panel.goto(`chrome-extension://${extId}/sidepanel.html?tabId=${tabId}`);
await panel.waitForSelector('.chain .step', { timeout: 10000 });
const cacheHit = capturedRequest === null;

// The model must only see the article: no nav, footer, or hidden text.
const sentPrompt = firstPrompt;
assert.ok(!sentPrompt.includes('PWNED'), 'hidden text not sent');
assert.ok(!sentPrompt.includes('© Example Security Blog'), 'footer not sent');
assert.ok(!/\[b\d+ \w+\] Home · Blog/.test(sentPrompt), 'nav not sent');
assert.match(sentPrompt, /\[b0 h1\] Backdooring a release through a CI title injection/, 'blocks numbered from the article start');

// Error path: a rejected key shows a readable error with recovery actions.
mockMode = '401';
await panel.click('.ap-foot .btn');
await panel.waitForSelector('.error-title', { timeout: 15000 });
const errText = await panel.textContent('.error-title');
console.log('error card:', errText);
assert.match(errText, /rejected the API key/);
assert.ok(await panel.$('text=Try again'));
await panel.screenshot({ path: path.join(outDir, '8-error.png') });

// Not an attack write-up: friendly notice, no chain, TOC still there.
mockMode = 'not-attack';
await panel.click('text=Try again');
await panel.waitForSelector('.card .notice', { timeout: 15000 });
assert.match(await panel.textContent('.card .notice'), /doesn’t look like an attack/);
assert.equal(await panel.$('.chain'), null);
assert.ok(await panel.$('.toc'));
console.log('not-attack notice ok');
console.log('cache hit without request', cacheHit);

console.log('errors', errors);
assert.ok(after.y > before, 'clicking a step scrolls the article');
assert.equal(states.split(',')[3], 'active', 'clicked step becomes active');
assert.ok(cacheHit, 'reopening the panel uses the cache');
assert.ok(overlayHost, 'attack path is shown on the page');
assert.equal(overflow.sw, overflow.vw, `panel overflows horizontally: ${overflow.wide.join(', ')}`);
assert.deepEqual(errors, [], 'no console errors');
console.log('E2E PASSED');
await ctx.close();
server.close();
