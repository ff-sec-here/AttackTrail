// Runs one real analysis per provider you have a key for, using the exact
// extension code path (src/lib/providers.ts) on the sample write-up.
//
//   ANTHROPIC_API_KEY=… OPENAI_API_KEY=… GEMINI_API_KEY=… OPENROUTER_API_KEY=… npm run check:live
//
// Providers without a key are skipped. Costs a few cents per provider.
import * as esbuild from 'esbuild';
import { readFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const outFile = path.resolve('.e2e-out/live-check.mjs');
mkdirSync(path.dirname(outFile), { recursive: true });
await esbuild.build({
  stdin: {
    contents: `export { analyzePage } from './src/lib/providers';
               export { DEFAULT_SETTINGS } from './src/lib/settings';`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: outFile,
  inject: ['test/unit/setup.ts'],
  logLevel: 'error',
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
});
const { analyzePage, DEFAULT_SETTINGS } = await import(pathToFileURL(outFile).href);

// Turn the fixture into blocks the way the content script would (h1/h2/p/pre in order).
const html = readFileSync('test/fixtures/sample-writeup.html', 'utf8');
const article = html.slice(html.indexOf('<article>'), html.indexOf('</article>'));
const blocks = [];
for (const m of article.matchAll(/<(h1|h2|p|pre)[^>]*>([\s\S]*?)<\/\1>/g)) {
  const text = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (text) blocks.push({ id: `b${blocks.length}`, tag: m[1], text, links: [] });
}
const page = {
  url: 'https://example.test/post',
  title: 'Backdooring a release through a CI title injection',
  siteName: 'Example Security Blog',
  blocks,
  headings: [],
  totalChars: blocks.reduce((n, b) => n + b.text.length, 0),
  fullChars: 0,
  truncated: false,
};

const providers = [
  ['anthropic', process.env.ANTHROPIC_API_KEY],
  ['openai', process.env.OPENAI_API_KEY],
  ['gemini', process.env.GEMINI_API_KEY],
  ['openrouter', process.env.OPENROUTER_API_KEY],
];
let ran = 0;
let failed = 0;
for (const [provider, key] of providers) {
  if (!key) {
    console.log(`- ${provider.padEnd(10)} skipped (no key)`);
    continue;
  }
  ran++;
  const t = Date.now();
  try {
    const settings = { ...DEFAULT_SETTINGS, provider, keys: { [provider]: key }, models: {} };
    const res = await analyzePage(settings, page, new AbortController().signal);
    const anchored = res.steps.filter((s) => s.anchor).length;
    const ok = res.isAttackWriteup && res.steps.length >= 3 && anchored >= res.steps.length - 1;
    if (!ok) failed++;
    console.log(`${ok ? '✔' : '✖'} ${provider.padEnd(10)} ${((Date.now() - t) / 1000).toFixed(1)}s  ${res.steps.length} steps, ${anchored} anchored: ${res.steps.map((s) => s.title).join(' → ')}`);
  } catch (err) {
    failed++;
    console.log(`✖ ${provider.padEnd(10)} ${err.message}${err.hint ? ` (${err.hint})` : ''}`);
  }
}
if (!ran) console.log('No API keys set; nothing to check.');
process.exit(failed ? 1 : 0);
