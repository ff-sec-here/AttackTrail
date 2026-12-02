// Checks the packaged extension against Chrome Web Store requirements and our
// own rules before a release. Run after `node build.mjs --zip`.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
const zipPath = `release/attacktrail-${manifest.version}.zip`;
const problems = [];
const check = (ok, msg) => {
  if (!ok) problems.push(msg);
};

// ---------------------------------------------------------------- manifest
check(manifest.manifest_version === 3, 'manifest_version must be 3');
check(/^\d+\.\d+\.\d+$/.test(manifest.version), 'version must be x.y.z');
check(manifest.version === pkg.version, `manifest version ${manifest.version} != package.json ${pkg.version}`);
check(manifest.name.length <= 45, 'name longer than 45 chars');
check(manifest.description.length <= 132, `description is ${manifest.description.length} chars (max 132)`);
for (const size of ['16', '32', '48', '128']) check(manifest.icons?.[size], `missing ${size}px icon`);

const EXPECTED_PERMISSIONS = ['activeTab', 'contextMenus', 'scripting', 'sidePanel', 'storage'];
check(
  JSON.stringify([...manifest.permissions].sort()) === JSON.stringify(EXPECTED_PERMISSIONS),
  `unexpected required permissions: ${manifest.permissions}`,
);
check(JSON.stringify(manifest.optional_permissions) === JSON.stringify(['nativeMessaging']), 'optional_permissions changed');
check(!manifest.host_permissions.includes('<all_urls>'), '<all_urls> must stay optional');
check(manifest.content_security_policy?.extension_pages === "script-src 'self'; object-src 'self'", 'CSP changed');
for (const war of manifest.web_accessible_resources ?? []) {
  check(war.use_dynamic_url === true, 'web_accessible_resources must use dynamic URLs (anti-fingerprinting)');
  check(war.resources.every((r) => r.startsWith('fonts/')), 'only fonts may be web accessible');
}

// ---------------------------------------------------------------- files referenced by the manifest exist
const referenced = [
  manifest.background.service_worker,
  manifest.side_panel.default_path,
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
];
for (const f of referenced) check(exists(`dist/${f}`), `manifest references missing file ${f}`);

// ---------------------------------------------------------------- bundles: no remote or dynamic code
for (const f of ['background.js', 'content.js', 'sidepanel.js']) {
  const code = readFileSync(`dist/${f}`, 'utf8');
  check(!/\beval\s*\(/.test(code), `${f} contains eval()`);
  check(!/new Function\s*\(/.test(code), `${f} contains new Function()`);
  check(!/<script[^>]+src=["']https?:/i.test(code), `${f} references a remote script`);
  check(!/\bimportScripts\s*\(\s*["']https?:/.test(code), `${f} imports remote scripts`);
  check(!code.includes('sourceMappingURL'), `${f} ships a source map`);
}
const html = readFileSync('dist/sidepanel.html', 'utf8');
check(!/https?:\/\//.test(html.replace(/<!--[\s\S]*?-->/g, '')), 'sidepanel.html loads remote resources');

// ---------------------------------------------------------------- zip contents
const listing = execFileSync('python3', ['-c', 'import sys,zipfile;print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', zipPath])
  .toString()
  .trim()
  .split('\n')
  .filter((f) => !f.endsWith('/')); // directory entries, if a zip tool added them
const distFiles = walk('dist').map((f) => path.relative('dist', f));
check(JSON.stringify([...listing].sort()) === JSON.stringify([...distFiles].sort()), 'zip contents differ from dist/');
for (const f of listing) {
  check(!/\.(ts|map|mjs)$|node_modules|\.e2e-out|^tools\/|^test\//.test(f), `zip contains dev file ${f}`);
}
const zipKb = Math.round(statSync(zipPath).size / 1024);
check(zipKb < 2048, `zip is ${zipKb} KB`);

if (problems.length) {
  console.error('✖ release check failed:\n  - ' + problems.join('\n  - '));
  process.exit(1);
}
console.log(`✔ release check passed: ${zipPath} (${zipKb} KB, ${listing.length} files, v${manifest.version})`);

function exists(p) {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}
