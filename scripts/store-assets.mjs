// Builds Chrome Web Store images from the e2e run's real screenshots.
// usage: npm run test:e2e && node scripts/store-assets.mjs   → store/*.png
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const src = '.e2e-out';
for (const f of ['2b-on-page-expanded.png', '2-expanded.png', '5-compact.png', '3-article.png', 'export.png']) {
  if (!existsSync(path.join(src, f))) throw new Error(`missing ${src}/${f}: run npm run test:e2e first`);
}
mkdirSync('store', { recursive: true });
const img = (f) => `data:image/png;base64,${readFileSync(path.join(src, f)).toString('base64')}`;
const font = (f) => `data:font/woff2;base64,${readFileSync(`node_modules/@fontsource/titillium-web/files/${f}`).toString('base64')}`;
const base = `
  @font-face { font-family: T; font-weight: 400; src: url(${font('titillium-web-latin-400-normal.woff2')}); }
  @font-face { font-family: T; font-weight: 700; src: url(${font('titillium-web-latin-700-normal.woff2')}); }
  * { box-sizing: border-box; margin: 0; }
  body { background: #16171e; color: #e5e4de; font-family: T, sans-serif; overflow: hidden; }
  .grad { border: 1px solid; border-image: linear-gradient(135deg, #0d808e, #4e4c9f) 1; }
  .eyebrow { font-weight: 700; letter-spacing: .16em; text-transform: uppercase; color: #0d808e; }
  .dots { position: absolute; background-image: radial-gradient(#252737 1.5px, transparent 1.7px); background-size: 14px 14px; }
`;

const shots = [
  {
    name: 'screenshot-1-on-page.png',
    w: 1280, h: 800,
    html: `<img src="${img('2b-on-page-expanded.png')}" style="width:1280px;height:800px;object-fit:cover;object-position:top">`,
  },
  {
    name: 'screenshot-2-side-panel.png',
    w: 1280, h: 800,
    html: `<div style="display:flex;height:800px">
      <img src="${img('3-article.png')}" style="width:880px;height:800px;object-fit:cover;object-position:left top">
      <div style="width:400px;height:800px;overflow:hidden;border-left:1px solid #383c5c"><img src="${img('2-expanded.png')}" style="width:400px"></div></div>`,
  },
  {
    name: 'screenshot-3-compact-and-toc.png',
    w: 1280, h: 800,
    html: `<div class="dots" style="inset:0 0 auto auto;width:520px;height:340px"></div>
      <div style="position:absolute;left:72px;top:150px;width:520px">
        <div class="eyebrow" style="font-size:16px">AttackTrail</div>
        <h1 style="font-size:46px;line-height:1.1;margin:14px 0 18px">Every step of the attack, one click from the paragraph that explains it.</h1>
        <p style="font-size:20px;color:#cccbc6;line-height:1.5">Compact attack chain, a table of contents that follows your reading, and progress that fills in as you scroll.</p>
      </div>
      <div class="grad" style="position:absolute;right:96px;top:40px;width:400px;height:720px;overflow:hidden"><img src="${img('5-compact.png')}" style="width:400px"></div>`,
  },
  {
    name: 'screenshot-4-export.png',
    w: 1280, h: 800,
    html: `<div style="position:absolute;left:72px;top:170px;width:420px">
        <div class="eyebrow" style="font-size:16px">Export</div>
        <h1 style="font-size:44px;line-height:1.1;margin:14px 0 18px">Share the attack path anywhere.</h1>
        <p style="font-size:20px;color:#cccbc6;line-height:1.5">PNG card for slides and chat, Mermaid for GitHub, Notion and Obsidian, JSON for your own tooling.</p>
      </div>
      <div style="position:absolute;right:72px;top:40px;width:620px;height:720px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.5)"><img src="${img('export.png')}" style="width:620px"></div>`,
  },
  {
    name: 'promo-small-440x280.png',
    w: 440, h: 280,
    html: `<div class="dots" style="inset:0 0 auto auto;width:220px;height:160px"></div>
      <div class="grad" style="position:absolute;inset:12px"></div>
      <div style="position:absolute;left:34px;top:46px;right:30px">
        <svg width="64" height="64" viewBox="0 0 24 24"><path d="M5 5 L12 12 L19 19" stroke="#4b5079" stroke-width="2" stroke-dasharray="2 3" fill="none"/><circle cx="5" cy="5" r="3.2" fill="#0d808e" stroke="#e5e4de" stroke-width="1.2"/><circle cx="12" cy="12" r="3.2" fill="#4e4c9f" stroke="#e5e4de" stroke-width="1.2"/><circle cx="19" cy="19" r="3.2" fill="#dc3c38" stroke="#e5e4de" stroke-width="1.2"/></svg>
        <div style="font-size:38px;font-weight:700;margin-top:10px">AttackTrail</div>
        <div style="font-size:17px;color:#cccbc6;margin-top:4px">Map the attack path of any security write-up.</div>
      </div>`,
  },
];

const browser = await chromium.launch();
for (const s of shots) {
  const page = await browser.newPage({ viewport: { width: s.w, height: s.h } });
  await page.setContent(`<!doctype html><style>${base}</style><body style="width:${s.w}px;height:${s.h}px;position:relative">${s.html}</body>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join('store', s.name) });
  await page.close();
  console.log(`store/${s.name} (${s.w}x${s.h})`);
}
await browser.close();
