// AttackTrail content script. Injected on demand (activeTab + scripting) into
// the page the user is reading. It extracts the article as numbered blocks,
// scrolls to / highlights blocks, and reports the reading position.
import { AttackPathOverlay } from './overlay';
import type { ContentRequest, PageBlock, PageExtract, PageHeading, PageLink, SpyMessage, UrlChangedMessage } from './lib/types';

declare global {
  interface Window {
    __attackTrailLoaded?: boolean;
  }
}

const ID_ATTR = 'data-attacktrail-id';
const BLOCK_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,figcaption,table,dt,dd';
const NESTED_PARENTS = 'p,li,pre,blockquote,table,figcaption,dt,dd';
const EXCLUDE = 'nav,footer,aside,header nav,[role="navigation"],[role="complementary"],[aria-hidden="true"],script,style,noscript,template,form,button';
const ROOT_CANDIDATES = [
  'article',
  '[itemprop="articleBody"]',
  'main',
  '[role="main"]',
  '.post-content',
  '.entry-content',
  '.post-body',
  '.article-body',
  '.article-content',
  '.markdown-body',
  '.prose',
  '#content',
  '.content',
].join(',');
const PER_BLOCK_MAX = 1500;
const PER_PRE_MAX = 700;

let blockEls: HTMLElement[] = [];
let spyTimer = 0;
let linksById = new Map<string, PageLink[]>();
let lastUrl = stripHash(location.href);
const overlay = new AttackPathOverlay({
  scrollTo: (anchor) => void scrollToBlock(anchor),
  linksFor: (anchor) => linksById.get(anchor) ?? [],
});

function stripHash(url: string): string {
  return url.split('#')[0];
}

if (!window.__attackTrailLoaded) {
  window.__attackTrailLoaded = true;
  chrome.runtime.onMessage.addListener((msg: ContentRequest, _sender, sendResponse) => {
    try {
      switch (msg.type) {
        case 'AT_PING':
          sendResponse({ ok: true, url: location.href, title: document.title });
          break;
        case 'AT_EXTRACT':
          sendResponse({ ok: true, page: extract(msg.maxChars) });
          scheduleInitialReport();
          break;
        case 'AT_SCROLL':
          sendResponse({ ok: scrollToBlock(msg.id) });
          break;
        case 'AT_SET_PATH':
          overlay.setRecord(msg.record && stripHash(msg.record.url) === stripHash(location.href) ? msg.record : null);
          overlay.setReading(readingPosition());
          sendResponse({ ok: true });
          break;
        case 'AT_SHOW_OVERLAY':
          overlay.show();
          sendResponse({ ok: true });
          break;
        default:
          return false;
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
    }
    return false;
  });
  // Capture phase also catches sites that scroll an inner container instead of the window.
  document.addEventListener('scroll', onScroll, { passive: true, capture: true });
  injectStyle();
  // Single-page blogs (Medium, Astro view transitions, Next.js…) swap articles
  // without a page load; tell the panel so it re-reads the new article.
  window.setInterval(checkUrl, 700);
  window.addEventListener('popstate', checkUrl);
}

function checkUrl(): void {
  const now = stripHash(location.href);
  if (now === lastUrl) return;
  lastUrl = now;
  blockEls = [];
  linksById = new Map();
  overlay.destroy();
  const msg: UrlChangedMessage = { type: 'AT_URL_CHANGED', url: location.href };
  chrome.runtime.sendMessage(msg).catch(() => {});
}

function scheduleInitialReport(): void {
  window.setTimeout(reportPosition, 400);
}

function textLength(el: Element): number {
  let n = 0;
  el.querySelectorAll('p,li,pre,h2,h3,blockquote').forEach((c) => {
    n += (c.textContent ?? '').length;
  });
  return n;
}

function pickRoot(): Element {
  const candidates = Array.from(document.querySelectorAll(ROOT_CANDIDATES)).filter(
    (el) => !el.closest('nav,footer,aside'),
  );
  let best: Element = document.body;
  let bestScore = textLength(document.body) * 0.5; // a candidate must hold at least half the page text
  for (const el of candidates) {
    const score = textLength(el);
    if (score > bestScore) {
      best = el;
      bestScore = score;
    }
  }
  // Prefer a more specific candidate nested inside the winner that keeps most of the text.
  for (const el of candidates) {
    if (el !== best && best.contains(el)) {
      const score = textLength(el);
      if (score >= bestScore * 0.85) {
        best = el;
        bestScore = score;
      }
    }
  }
  return best;
}

function isVisible(el: HTMLElement): boolean {
  if (el.getClientRects().length === 0) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none';
}

function clean(text: string, max: number, keepNewlines = false): string {
  let t = keepNewlines ? text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : text.replace(/\s+/g, ' ');
  t = t.trim();
  return t.length > max ? `${t.slice(0, max)} …[cut]` : t;
}

function linksOf(el: Element): PageLink[] {
  const out: PageLink[] = [];
  const seen = new Set<string>();
  for (const a of Array.from(el.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    let url: URL;
    try {
      url = new URL(a.href, location.href);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    // Skip in-page anchors.
    if (url.origin === location.origin && url.pathname === location.pathname) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    const text = clean(a.textContent ?? '', 60) || url.hostname;
    out.push({ text, href: url.href });
    if (out.length >= 4) break;
  }
  return out;
}

function extract(maxChars: number): PageExtract {
  const root = pickRoot();
  // Clear ids from a previous extraction so numbering stays deterministic.
  document.querySelectorAll(`[${ID_ATTR}]`).forEach((el) => el.removeAttribute(ID_ATTR));

  const blocks: PageBlock[] = [];
  const headings: PageHeading[] = [];
  blockEls = [];
  linksById = new Map();
  lastUrl = stripHash(location.href);
  let fullChars = 0;
  let totalChars = 0;
  let truncated = false;

  for (const node of Array.from(root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR))) {
    const excluded = node.closest(EXCLUDE);
    if (excluded && !excluded.contains(root)) continue;
    const parentBlock = node.parentElement?.closest(NESTED_PARENTS);
    if (parentBlock && root.contains(parentBlock)) continue;
    if (!isVisible(node)) continue;

    const tag = node.tagName.toLowerCase();
    const isPre = tag === 'pre';
    const raw = isPre ? node.textContent ?? '' : node.innerText ?? node.textContent ?? '';
    const text = clean(raw, isPre ? PER_PRE_MAX : PER_BLOCK_MAX, isPre);
    if (text.length < 2) continue;

    const id = `b${blockEls.length}`;
    node.setAttribute(ID_ATTR, id);
    blockEls.push(node);
    const nodeLinks = linksOf(node);
    if (nodeLinks.length) linksById.set(id, nodeLinks);
    fullChars += text.length;

    const level = /^h([1-6])$/.exec(tag);
    if (level && Number(level[1]) <= 4) {
      headings.push({ id, level: Number(level[1]), text: clean(text, 140) });
    }

    if (totalChars + text.length > maxChars) {
      truncated = true;
      continue; // keep numbering + headings for the TOC, but stop sending text to the model
    }
    totalChars += text.length;
    blocks.push({ id, tag, text, links: nodeLinks });
  }

  const siteName =
    document.querySelector<HTMLMetaElement>('meta[property="og:site_name"]')?.content?.trim() || location.hostname;
  const ogTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content?.trim();

  return {
    url: location.href,
    title: ogTitle || document.title || location.hostname,
    siteName,
    blocks,
    headings,
    totalChars,
    fullChars,
    truncated,
  };
}

function scrollToBlock(id: string): boolean {
  const el = document.querySelector<HTMLElement>(`[${ID_ATTR}="${CSS.escape(id)}"]`);
  if (!el) return false;
  el.classList.remove('attacktrail-flash');
  void el.offsetWidth; // restart the animation
  el.classList.add('attacktrail-flash');
  // Land just above the 30% reading line so the panel marks this step as active.
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  window.setTimeout(() => el.classList.remove('attacktrail-flash'), 2200);
  return true;
}

function readingPosition(): number {
  if (blockEls.length === 0) return -1;
  const line = window.innerHeight * 0.3;
  // Binary search for the last block whose top is above the reading line.
  let lo = 0;
  let hi = blockEls.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (blockEls[mid].getBoundingClientRect().top <= line) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function onScroll(): void {
  if (spyTimer) return;
  spyTimer = window.setTimeout(() => {
    spyTimer = 0;
    reportPosition();
  }, 120);
}

function reportPosition(): void {
  if (blockEls.length === 0) return;
  const num = readingPosition();
  overlay.setReading(num);
  const msg: SpyMessage = { type: 'AT_SPY', url: location.href, num };
  chrome.runtime.sendMessage(msg).catch(() => {
    /* side panel closed */
  });
}

function injectStyle(): void {
  if (document.getElementById('attacktrail-style')) return;
  const style = document.createElement('style');
  style.id = 'attacktrail-style';
  style.textContent = `
    @keyframes attacktrail-flash {
      0% { outline-color: rgba(13,128,142,0); background-color: rgba(78,76,159,0); }
      15% { outline-color: rgba(13,128,142,1); background-color: rgba(78,76,159,.18); }
      70% { outline-color: rgba(13,128,142,1); background-color: rgba(78,76,159,.12); }
      100% { outline-color: rgba(13,128,142,0); background-color: rgba(78,76,159,0); }
    }
    .attacktrail-flash {
      outline: 2px solid transparent !important;
      outline-offset: 6px !important;
      animation: attacktrail-flash 2.1s ease-out 1 !important;
      scroll-margin-top: 22vh !important;
    }`;
  (document.head ?? document.documentElement).appendChild(style);
}
