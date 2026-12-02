// Bundles each test/unit/*.test.ts with esbuild and runs them with node:test.
import * as esbuild from 'esbuild';
import { readdirSync, rmSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const dir = 'test/unit';
const out = '.e2e-out/unit';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const files = readdirSync(dir).filter((f) => f.endsWith('.test.ts'));
await esbuild.build({
  entryPoints: files.map((f) => path.join(dir, f)),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  outdir: out,
  outExtension: { '.js': '.mjs' },
  inject: ['test/unit/setup.ts'],
  logLevel: 'error',
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
});
const res = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...files.map((f) => path.join(out, f.replace(/\.ts$/, '.mjs')))], {
  stdio: 'inherit',
});
process.exit(res.status ?? 1);
