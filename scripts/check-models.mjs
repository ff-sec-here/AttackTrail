// Verifies that every default/suggested model id in src/lib/settings.ts still
// exists, using OpenRouter's public model catalog (no API key needed). Catches
// provider deprecations like gpt-5 / gemini-2.5 before users hit them.
import * as esbuild from 'esbuild';

const { outputFiles } = await esbuild.build({ entryPoints: ['src/lib/settings.ts'], bundle: true, format: 'esm', write: false, platform: 'neutral' });
const { PROVIDERS } = await import(`data:text/javascript,${encodeURIComponent(outputFiles[0].text)}`);

const res = await fetch('https://openrouter.ai/api/v1/models');
if (!res.ok) throw new Error(`OpenRouter catalog HTTP ${res.status}`);
const catalog = new Set((await res.json()).data.map((m) => m.id));

// Map each provider's native id to its OpenRouter id.
const toCatalog = {
  anthropic: (id) => `anthropic/${id.replace(/^claude-(\w+)-(\d+)-(\d+)$/, 'claude-$1-$2.$3')}`,
  openai: (id) => `openai/${id}`,
  gemini: (id) => `google/${id}`,
  openrouter: (id) => id,
};

const missing = [];
let checked = 0;
for (const [provider, info] of Object.entries(PROVIDERS)) {
  const map = toCatalog[provider];
  if (!map) continue; // claudecode aliases / custom endpoints are user-specific
  for (const id of new Set([info.defaultModel, ...info.models])) {
    checked++;
    const key = map(id);
    if (!catalog.has(key)) missing.push(`${provider}: ${id} (looked up as ${key})`);
  }
}
if (missing.length) {
  console.error(`✖ ${missing.length} model id(s) not found in the live catalog:\n  - ${missing.join('\n  - ')}`);
  process.exit(1);
}
console.log(`✔ all ${checked} default/suggested model ids exist in the live catalog`);
