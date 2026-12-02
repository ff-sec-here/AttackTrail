import { clearCache, getCached, putCached } from '../lib/cache';
import { CATEGORIES, PALETTE, mitreUrl, stepColor } from '../lib/categories';
import { normalizeParents } from '../lib/graph';
import { h, icon, safeHttpUrl, type Child } from '../lib/dom';
import { downloadBlob, slugify, toJson, toMermaid, toPng } from '../lib/export';
import { AnalysisError, analyzePage, callClaudeCodeHost } from '../lib/providers';
import type { AnalysisRecord, Step } from '../lib/schema';
import {
  PROVIDERS,
  isConfigured,
  loadSettings,
  modelFor,
  saveSettings,
  type ProviderId,
  type Settings,
} from '../lib/settings';
import { blockNum, type ActivatedMessage, type ContentRequest, type PageExtract, type SpyMessage, type UrlChangedMessage } from '../lib/types';

type Status = 'loading' | 'noaccess' | 'unsupported' | 'ready' | 'analyzing' | 'error';

interface State {
  settings: Settings;
  view: 'main' | 'settings';
  windowId: number | null;
  tabId: number | null;
  page: PageExtract | null;
  record: AnalysisRecord | null;
  status: Status;
  error: { message: string; hint?: string; needsReload?: boolean } | null;
  readingNum: number;
  abort: AbortController | null;
  analyzingUrl: string | null;
  menuOpen: boolean;
}

const state: State = {
  settings: null as unknown as Settings,
  view: 'main',
  windowId: null,
  tabId: null,
  page: null,
  record: null,
  status: 'loading',
  error: null,
  readingNum: -1,
  abort: null,
  analyzingUrl: null,
  menuOpen: false,
};

const app = document.getElementById('app')!;
let loadSeq = 0;

// ================================================================ bootstrap

void init();

async function init(): Promise<void> {
  state.settings = await loadSettings();
  actionShortcut = (await chrome.commands.getAll()).find((c) => c.name === '_execute_action')?.shortcut ?? '';
  const win = await chrome.windows.getCurrent();
  state.windowId = win.id ?? null;

  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    if (windowId === state.windowId) void loadTab(tabId);
  });
  chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.status !== 'complete') return;
    // Follow whichever tab is active in this window, not only the one we last loaded.
    if (tabId === state.tabId || (tab.active && tab.windowId === state.windowId)) void loadTab(tabId);
  });
  chrome.tabs.onReplaced.addListener((added, removed) => {
    // Prerendering / discarding can swap the tab for a new id.
    if (removed === state.tabId) void loadTab(added);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncActiveTab();
  });
  chrome.runtime.onMessage.addListener((msg: SpyMessage | ActivatedMessage | UrlChangedMessage, sender) => {
    if (msg.type === 'AT_SPY' && sender.tab?.id === state.tabId) {
      state.readingNum = msg.num;
      updateProgress();
    } else if (msg.type === 'AT_URL_CHANGED' && sender.tab?.id === state.tabId) {
      void loadTab(sender.tab.id);
    } else if (msg.type === 'AT_ACTIVATED' && !sender.tab) {
      // Only the background service worker (no sender tab) may announce a toolbar click.
      void chrome.tabs.get(msg.tabId).then((tab) => {
        if (tab.windowId === state.windowId) void loadTab(msg.tabId);
      });
    }
  });
  document.addEventListener('click', (e) => {
    if (state.menuOpen && !(e.target as Element).closest('.menu-wrap')) {
      state.menuOpen = false;
      render();
    }
  });

  // Debug hook: sidepanel.html?tabId=123 pins the panel to one tab (used by the e2e test).
  const pinned = Number(new URLSearchParams(location.search).get('tabId'));
  if (pinned) {
    state.windowId = -1; // ignore tab switches
    await loadTab(pinned);
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, windowId: state.windowId ?? undefined });
  if (tab?.id) await loadTab(tab.id);
  else {
    state.status = 'unsupported';
    render();
  }
}

/** Re-attach to the active tab of this window if the panel drifted off it. */
async function syncActiveTab(): Promise<void> {
  if (state.windowId === null || state.windowId < 0) return;
  const [tab] = await chrome.tabs.query({ active: true, windowId: state.windowId });
  if (tab?.id && tab.id !== state.tabId) void loadTab(tab.id);
}

/** Give the page's on-screen attack path the current result (or clear it). */
function pushToPage(open = false): void {
  if (!state.tabId) return;
  const tabId = state.tabId;
  sendToTab(tabId, { type: 'AT_SET_PATH', record: state.record })
    .then(() => (open && state.record ? sendToTab(tabId, { type: 'AT_SHOW_OVERLAY' }) : undefined))
    .catch(() => {});
}

async function sendToTab<T>(tabId: number, msg: ContentRequest): Promise<T> {
  return chrome.tabs.sendMessage(tabId, msg) as Promise<T>;
}

async function loadTab(tabId: number): Promise<void> {
  const seq = ++loadSeq;
  if (tabId !== state.tabId) {
    // Never show the previous tab's article while the new one loads.
    state.page = null;
    state.record = null;
  }
  state.tabId = tabId;
  state.readingNum = -1;
  state.menuOpen = false;
  if (state.status !== 'analyzing') {
    state.status = 'loading';
    state.error = null;
  }
  render();

  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  } catch (err) {
    if (seq !== loadSeq) return;
    const msg = String((err as Error)?.message ?? err);
    state.page = null;
    state.record = null;
    state.status = /chrome:\/\/|chrome-extension:|extensions gallery|webstore|cannot be scripted|edge:\/\//i.test(msg)
      ? 'unsupported'
      : 'noaccess';
    render();
    return;
  }

  let res: { ok: boolean; page?: PageExtract; error?: string };
  try {
    res = await sendToTab(tabId, { type: 'AT_EXTRACT', maxChars: state.settings.maxChars });
  } catch {
    res = { ok: false };
  }
  if (seq !== loadSeq) return;
  if (!res.ok || !res.page) {
    state.status = 'unsupported';
    render();
    return;
  }
  state.page = res.page;
  state.record = await getCached(res.page.url);
  if (seq !== loadSeq) return;

  if (state.analyzingUrl && state.analyzingUrl === res.page.url) state.status = 'analyzing';
  else state.status = 'ready';
  render();
  pushToPage();

  if (!state.record && state.status === 'ready' && state.settings.autoAnalyze && isConfigured(state.settings)) {
    void analyze();
  }
}

// ================================================================ actions

async function analyze(): Promise<void> {
  if (!state.page || !state.tabId) return;
  if (!isConfigured(state.settings)) {
    state.view = 'settings';
    render();
    toast('Add an API key to start analyzing.');
    return;
  }
  state.abort?.abort();
  const abort = new AbortController();
  state.abort = abort;

  // Re-extract so the block ids match the live page.
  let page = state.page;
  try {
    const res = await sendToTab<{ ok: boolean; page?: PageExtract }>(state.tabId, {
      type: 'AT_EXTRACT',
      maxChars: state.settings.maxChars,
    });
    if (res.ok && res.page) page = res.page;
  } catch {
    /* use the existing extract */
  }
  state.page = page;
  state.analyzingUrl = page.url;
  state.status = 'analyzing';
  state.error = null;
  render();

  const settings = state.settings;
  try {
    const path = await analyzePage(settings, page, abort.signal);
    const record: AnalysisRecord = {
      url: page.url,
      pageTitle: page.title,
      siteName: page.siteName,
      provider: PROVIDERS[settings.provider].label,
      model: modelFor(settings),
      createdAt: new Date().toISOString(),
      path,
    };
    await putCached(record);
    if (state.page?.url === page.url) {
      state.record = record;
      state.status = 'ready';
      pushToPage(true);
    }
  } catch (err) {
    if (state.page?.url === page.url) {
      state.status = 'error';
      state.error =
        err instanceof AnalysisError
          ? { message: err.message, hint: err.hint, needsReload: err.needsReload }
          : { message: 'Something went wrong while analyzing.', hint: String((err as Error)?.message ?? err) };
    }
  } finally {
    if (state.abort === abort) state.abort = null;
    if (state.analyzingUrl === page.url) state.analyzingUrl = null;
    render();
  }
}

function cancel(): void {
  state.abort?.abort();
}

async function scrollTo(anchor: string): Promise<void> {
  if (!state.tabId || !anchor) return;
  try {
    const res = await sendToTab<{ ok: boolean }>(state.tabId, { type: 'AT_SCROLL', id: anchor });
    if (!res.ok) toast('That section is no longer on the page. Try re-analyzing.');
  } catch {
    toast('Lost connection to the page. Click the AttackTrail icon again.');
  }
}

function requestAllSites(): void {
  chrome.permissions.request({ origins: ['<all_urls>'] }).then((granted) => {
    if (granted && state.tabId) void loadTab(state.tabId);
  });
}

async function setCompact(compact: boolean): Promise<void> {
  state.settings = { ...state.settings, compact };
  await saveSettings(state.settings);
  render();
}

let toastTimer = 0;
function toast(text: string): void {
  const el = document.getElementById('toast')!;
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2600);
}

async function doExport(kind: 'png' | 'mermaid-copy' | 'mermaid-file' | 'json'): Promise<void> {
  const record = state.record;
  state.menuOpen = false;
  render();
  if (!record) return;
  const base = slugify(record.path.title || record.pageTitle);
  try {
    if (kind === 'png') {
      downloadBlob(await toPng(record), `${base}.png`);
      toast('PNG exported');
    } else if (kind === 'json') {
      downloadBlob(new Blob([toJson(record)], { type: 'application/json' }), `${base}.json`);
      toast('JSON exported');
    } else if (kind === 'mermaid-file') {
      downloadBlob(new Blob([toMermaid(record)], { type: 'text/plain' }), `${base}.mmd`);
      toast('Mermaid file exported');
    } else {
      await navigator.clipboard.writeText(toMermaid(record));
      toast('Mermaid copied to clipboard');
    }
  } catch (err) {
    toast(`Export failed: ${(err as Error).message}`);
  }
}

// ================================================================ rendering

function render(): void {
  const scroll = document.scrollingElement?.scrollTop ?? 0;
  if (state.view !== 'settings') settingsEl = null;
  app.replaceChildren(topbar(), state.view === 'settings' ? settingsView() : mainView());
  if (document.scrollingElement) document.scrollingElement.scrollTop = scroll;
  updateProgress();
}

function brandMark(): HTMLElement {
  const span = document.createElement('span');
  span.className = 'brand-mark';
  span.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><defs><linearGradient id="bm" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d808e"/><stop offset="1" stop-color="#4e4c9f"/></linearGradient></defs><path d="M5 5 L12 12 L19 19" stroke="url(#bm)" stroke-width="2" stroke-dasharray="2 3" fill="none"/><circle cx="5" cy="5" r="3.2" fill="#0d808e" stroke="#e5e4de" stroke-width="1.4"/><circle cx="12" cy="12" r="3.2" fill="#4e4c9f" stroke="#e5e4de" stroke-width="1.4"/><circle cx="19" cy="19" r="3.2" fill="#dc3c38" stroke="#e5e4de" stroke-width="1.4"/></svg>`;
  return span;
}

function topbar(): HTMLElement {
  const settingsOpen = state.view === 'settings';
  const exportMenu = state.record
    ? h(
        'div',
        { class: 'menu-wrap' },
        h(
          'button',
          {
            class: 'icon-btn',
            title: 'Export',
            'aria-label': 'Export attack path',
            'aria-haspopup': 'menu',
            'aria-expanded': String(state.menuOpen),
            onclick: (e: Event) => {
              e.stopPropagation();
              state.menuOpen = !state.menuOpen;
              render();
            },
          },
          icon('download-simple'),
        ),
        state.menuOpen &&
          h(
            'div',
            { class: 'menu', role: 'menu' },
            menuItem('image', 'PNG image', 'Attack path card, ready to share', () => doExport('png')),
            menuItem('copy', 'Copy Mermaid', 'Paste into GitHub, Notion, Obsidian', () => doExport('mermaid-copy')),
            menuItem('tree-structure', 'Mermaid file (.mmd)', null, () => doExport('mermaid-file')),
            menuItem('brackets-curly', 'JSON', 'Structured data for tooling', () => doExport('json')),
          ),
      )
    : null;

  return h(
    'header',
    { class: 'topbar' },
    h('div', { class: 'brand' }, brandMark(), 'AttackTrail'),
    !settingsOpen && exportMenu,
    h(
      'button',
      {
        class: 'icon-btn',
        title: settingsOpen ? 'Close settings' : 'Settings',
        'aria-label': settingsOpen ? 'Close settings' : 'Open settings',
        onclick: () => {
          state.view = settingsOpen ? 'main' : 'settings';
          state.menuOpen = false;
          render();
        },
      },
      icon(settingsOpen ? 'x' : 'gear-six'),
    ),
  );
}

function menuItem(ic: Parameters<typeof icon>[0], label: string, sub: string | null, onClick: () => void): HTMLElement {
  return h('button', { class: 'menu-item', role: 'menuitem', onclick: onClick }, icon(ic), h('span', null, label, sub && h('small', null, sub)));
}

function mainView(): HTMLElement {
  const main = h('main', { class: 'main' });
  const { page } = state;
  if (page) {
    main.append(
      h('div', { class: 'page-meta' }, h('span', { class: 'page-site' }, page.siteName), h('h1', { class: 'page-title' }, page.title)),
    );
  }

  switch (state.status) {
    case 'loading':
      main.append(statusCard(h('div', { class: 'scan' }, scanDots(), h('span', { class: 'muted' }, 'Reading page…'))));
      break;
    case 'noaccess':
      main.append(noAccessCard());
      break;
    case 'unsupported':
      main.append(
        statusCard(
          h('h2', null, 'This page can’t be read'),
          h('p', null, 'Chrome doesn’t let extensions read browser pages, the Chrome Web Store, or the built-in PDF viewer. Open a blog post or write-up to map its attack path.'),
        ),
      );
      break;
    case 'analyzing':
      main.append(analyzingCard());
      break;
    case 'error':
      main.append(errorCard());
      break;
    case 'ready':
      main.append(state.record ? attackPathCard(state.record) : analyzeCard());
      break;
  }

  if (page && page.headings.length > 0 && state.status !== 'loading') main.append(tocCard(page));
  return main;
}

function statusCard(...children: Child[]): HTMLElement {
  return h('section', { class: 'card' }, h('div', { class: 'dots-bg' }), h('div', { class: 'state' }, ...children));
}

function scanDots(): HTMLElement {
  return h('span', { class: 'scan-dots' }, h('span'), h('span'), h('span'));
}

function noAccessCard(): HTMLElement {
  return statusCard(
    h('h2', null, 'Allow AttackTrail to read this page'),
    h(
      'p',
      null,
      'Click the AttackTrail icon in the toolbar',
      ...(actionShortcut ? [', or press ', h('span', { class: 'kbd' }, actionShortcut)] : []),
      '. That gives access to this tab only. AttackTrail reads a page only when you ask it to.',
    ),
    !actionShortcut &&
      h('p', { class: 'muted' }, 'Tip: set a keyboard shortcut at chrome://extensions/shortcuts.'),
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'btn small', onclick: requestAllSites }, 'Allow on all sites instead'),
    ),
  );
}

function analyzeCard(): HTMLElement {
  const page = state.page!;
  const configured = isConfigured(state.settings);
  const tokens = Math.round(page.totalChars / 4 / 1000);
  const provider = PROVIDERS[state.settings.provider];
  return statusCard(
    h('span', { class: 'eyebrow' }, 'Attack Path'),
    h('h2', null, 'Map the attack path of this article'),
    h(
      'p',
      null,
      'AttackTrail reads the article, pulls out each stage of the attack, and links every step back to the section that explains it.',
    ),
    h(
      'div',
      { class: 'notice' },
      icon('article'),
      h('span', null, `${page.blocks.length} blocks · about ${tokens < 1 ? '<1' : tokens}k tokens will be sent to ${provider.label}.`),
    ),
    page.truncated &&
      h(
        'div',
        { class: 'notice' },
        icon('warning-circle'),
        h(
          'span',
          null,
          `This article is long (${Math.round(page.fullChars / 1000)}k characters). Only the first ${Math.round(page.totalChars / 1000)}k will be analyzed. You can raise the limit in Settings.`,
        ),
      ),
    h(
      'div',
      { class: 'row' },
      configured
        ? h('button', { class: 'btn primary', onclick: () => void analyze() }, icon('sparkle'), `Analyze with ${modelFor(state.settings)}`)
        : h(
            'button',
            {
              class: 'btn primary',
              onclick: () => {
                state.view = 'settings';
                render();
              },
            },
            icon('gear-six'),
            'Set up a model provider',
          ),
    ),
  );
}

function analyzingCard(): HTMLElement {
  return statusCard(
    h('span', { class: 'eyebrow' }, 'Attack Path'),
    h('div', { class: 'scan' }, scanDots(), h('span', null, `Tracing the attack path with ${modelFor(state.settings)}…`)),
    h('p', { class: 'muted' }, 'Long write-ups can take up to a minute.'),
    h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: cancel }, icon('stop-circle'), 'Cancel')),
  );
}

function errorCard(): HTMLElement {
  const err = state.error ?? { message: 'Something went wrong.' };
  if (err.needsReload) {
    return statusCard(
      h('h2', null, err.message),
      err.hint && h('p', null, err.hint),
      h('div', { class: 'row' }, h('button', { class: 'btn primary small', onclick: () => location.reload() }, icon('arrow-clockwise'), 'Reload panel')),
    );
  }
  return statusCard(
    h('h2', { class: 'error-title' }, err.message),
    err.hint && h('p', null, err.hint),
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'btn primary small', onclick: () => void analyze() }, icon('arrow-clockwise'), 'Try again'),
      h(
        'button',
        {
          class: 'btn small',
          onclick: () => {
            state.view = 'settings';
            render();
          },
        },
        icon('gear-six'),
        'Settings',
      ),
    ),
  );
}

// ---------------------------------------------------------------- attack path card

function attackPathCard(record: AnalysisRecord): HTMLElement {
  const { path } = record;
  const compact = state.settings.compact;
  const card = h('section', { class: 'card', 'aria-label': 'Attack path' }, h('div', { class: 'dots-bg' }));

  card.append(
    h(
      'div',
      { class: 'card-head' },
      h('span', { class: 'eyebrow' }, 'Attack Path'),
      path.steps.length > 0 && h('span', { class: 'count' }, `${path.steps.length} steps`),
      h('span', { class: 'spacer' }),
      path.steps.length > 0 &&
        h(
          'button',
          { class: 'btn small primary', title: 'Show the expanded attack path on the page', onclick: () => pushToPage(true) },
          icon('path'),
          'Show on page',
        ),
      path.steps.length > 0 &&
        h(
          'button',
          {
            class: 'btn small',
            title: compact ? 'Show full step cards' : 'Show a compact list',
            onclick: () => void setCompact(!compact),
          },
          icon(compact ? 'corners-out' : 'corners-in'),
          compact ? 'Expand' : 'Compact',
        ),
    ),
  );

  card.append(
    h(
      'div',
      { class: 'ap-tldr' },
      h('h2', { class: 'ap-title' }, path.title),
      h(
        'div',
        { class: 'ap-meta' },
        path.isAttackWriteup && h('span', { class: `tag sev-${path.severity}` }, path.severity),
        path.target && h('span', { class: 'ap-target' }, path.target),
      ),
      path.summary && h('p', { class: 'ap-summary' }, path.summary),
    ),
  );

  if (!path.isAttackWriteup || path.steps.length === 0) {
    card.append(
      h(
        'div',
        { class: 'notice' },
        icon('warning-circle'),
        h('span', null, 'This doesn’t look like an attack or vulnerability write-up, so there is no attack path to draw. The table of contents below still works.'),
      ),
    );
  } else {
    const chain = h('ol', { class: `chain ${compact ? 'is-compact' : 'is-expanded'}` });
    const parents = normalizeParents(path.steps);
    path.steps.forEach((step, i) => {
      if (i > 0) chain.append(edgeRow(step, parents[i] === i - 1 ? null : parents[i]));
      chain.append(compact ? compactStep(step, i) : expandedStep(step, i));
    });
    card.append(chain);
  }

  const date = new Date(record.createdAt);
  card.append(
    h(
      'div',
      { class: 'ap-foot' },
      h('span', null, `${record.model} · ${date.toLocaleDateString()}`),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn ghost small', title: 'Run the analysis again', onclick: () => void analyze() }, icon('arrow-clockwise'), 'Re-analyze'),
    ),
  );
  return card;
}

/** Connector row above a step. When the step branches off an earlier one (not the step above), say which. */
function edgeRow(step: Step, branchFrom: number | null): HTMLElement {
  const label = [branchFrom !== null && branchFrom >= 0 ? `from ${String(branchFrom + 1).padStart(2, '0')}` : '', step.edgeLabel]
    .filter(Boolean)
    .join(' · ');
  return h(
    'li',
    { class: 'edge chain-item', 'aria-hidden': 'true', 'data-anchor-num': String(step.anchor ? blockNum(step.anchor) : -1) },
    h('div', { class: 'rail-col' }, h('span', { class: 'rail' })),
    label ? h('span', { class: `edge-label${branchFrom !== null ? ' branch' : ''}` }, label) : h('span'),
  );
}

function stepColorVars(step: Step): Record<string, string> {
  const color = stepColor(step.category, step.critical);
  const pal = PALETTE[color];
  return { '--fill': pal.fill, '--dark': pal.dark, '--cat': color === 'grey' ? 'var(--gray-05)' : pal.fill };
}

function compactStep(step: Step, i: number): HTMLElement {
  const cat = CATEGORIES[step.category];
  const color = stepColor(step.category, step.critical);
  return h(
    'li',
    { class: 'chain-item step', 'data-step': String(i), 'data-anchor-num': String(step.anchor ? blockNum(step.anchor) : -1), style: stepColorVars(step) },
    h('div', { class: 'rail-col' }, h('span', { class: 'rail' }), h('span', { class: 'dot', 'data-color': color })),
    h(
      'button',
      {
        class: 'step-hit',
        title: step.description,
        disabled: !step.anchor,
        onclick: () => void scrollTo(step.anchor),
      },
      h('span', { class: 'step-text' }, h('span', { class: 'step-cat' }, icon(cat.icon), cat.label), h('span', { class: 'step-title' }, step.title)),
      step.critical && h('span', { class: 'tag critical' }, 'Critical'),
      h('span', { class: 'step-no' }, String(i + 1).padStart(2, '0')),
    ),
  );
}

function expandedStep(step: Step, i: number): HTMLElement {
  const cat = CATEGORIES[step.category];
  const color = stepColor(step.category, step.critical);
  const mitre = step.mitreId ? mitreUrl(step.mitreId) : null;
  const links = step.anchor ? (state.page?.blocks.find((b) => b.id === step.anchor)?.links ?? []) : [];

  const cardEl = h(
    'article',
    {
      class: `step-card${step.critical ? ' is-critical' : ''}`,
      tabindex: step.anchor ? '0' : undefined,
      role: step.anchor ? 'button' : undefined,
      'aria-label': step.anchor ? `${step.title}: go to section` : undefined,
      onclick: (e: Event) => {
        if ((e.target as Element).closest('a')) return;
        void scrollTo(step.anchor);
      },
      onkeydown: (e: KeyboardEvent) => {
        if ((e.key === 'Enter' || e.key === ' ') && !(e.target as Element).closest('a')) {
          e.preventDefault();
          void scrollTo(step.anchor);
        }
      },
    },
    h(
      'div',
      { class: 'step-top' },
      h('span', { class: 'icon-tile' }, icon(cat.icon)),
      h('div', { class: 'step-text' }, h('span', { class: 'step-cat' }, cat.label), h('span', { class: 'step-title' }, step.title)),
      h('span', { class: 'step-no' }, String(i + 1).padStart(2, '0')),
    ),
    step.subtitle && h('code', { class: 'step-sub' }, step.subtitle),
    step.description && h('p', { class: 'step-desc' }, step.description),
    (step.critical || step.mitreId) &&
      h(
        'div',
        { class: 'step-tags' },
        step.critical && h('span', { class: 'tag critical' }, 'Critical'),
        step.mitreId &&
          (mitre
            ? h('a', { class: 'tag', href: mitre, target: '_blank', rel: 'noopener noreferrer', title: step.mitreName || 'MITRE ATT&CK' }, `ATT&CK ${step.mitreId}`)
            : h('span', { class: 'tag', title: step.mitreName }, `ATT&CK ${step.mitreId}`)),
      ),
    h(
      'div',
      { class: 'step-links' },
      step.anchor && h('span', { class: 'link-chip read' }, icon('article'), h('span', null, 'Read section')),
      ...links.slice(0, 3).map((l) => {
        const href = safeHttpUrl(l.href);
        return href
          ? h('a', { class: 'link-chip', href, target: '_blank', rel: 'noopener noreferrer', title: href }, icon('arrow-square-out'), h('span', null, l.text))
          : null;
      }),
    ),
  );

  return h(
    'li',
    { class: 'chain-item step', 'data-step': String(i), 'data-anchor-num': String(step.anchor ? blockNum(step.anchor) : -1), style: stepColorVars(step) },
    h('div', { class: 'rail-col' }, h('span', { class: 'rail' }), h('span', { class: 'dot s', 'data-color': color })),
    cardEl,
  );
}

// ---------------------------------------------------------------- table of contents

function tocCard(page: PageExtract): HTMLElement {
  const stepAnchors = new Map<number, number>();
  const steps = state.record?.path.steps ?? [];
  // Count steps per section: a step belongs to the last heading at or before its anchor.
  const headingNums = page.headings.map((hd) => blockNum(hd.id));
  for (const s of steps) {
    if (!s.anchor) continue;
    const n = blockNum(s.anchor);
    let owner = -1;
    for (const hn of headingNums) if (hn <= n) owner = hn;
    if (owner >= 0) stepAnchors.set(owner, (stepAnchors.get(owner) ?? 0) + 1);
  }

  const minLevel = Math.min(...page.headings.map((x) => x.level));
  const list = h('ol', { class: 'toc' });
  for (const hd of page.headings) {
    const level = Math.min(4, 2 + (hd.level - minLevel));
    const count = stepAnchors.get(blockNum(hd.id)) ?? 0;
    list.append(
      h(
        'li',
        { class: 'toc-li', 'data-level': String(level), 'data-num': String(blockNum(hd.id)) },
        h('span', { class: 'rail' }),
        h(
          'button',
          { class: 'toc-item', onclick: () => void scrollTo(hd.id) },
          h('span', { class: 'toc-dot-col' }, h('span', { class: 'dot', 'data-color': 'blue' })),
          h(
            'span',
            { class: 'toc-label' },
            hd.text,
            count > 0 &&
              h('span', { class: 'toc-step-marks', title: `${count} attack step${count > 1 ? 's' : ''} in this section` }, ...Array.from({ length: Math.min(count, 4) }, () => h('i'))),
          ),
        ),
      ),
    );
  }

  return h(
    'section',
    { class: 'card', 'aria-label': 'Table of contents' },
    h('div', { class: 'dots-bg' }),
    h('div', { class: 'card-head' }, h('span', { class: 'eyebrow' }, 'Contents'), h('span', { class: 'count' }, `${page.headings.length} sections`)),
    list,
  );
}

// ---------------------------------------------------------------- reading progress

function updateProgress(): void {
  const pos = state.readingNum;

  // TOC: the active section is the last heading at or above the reading line.
  const tocItems = Array.from(app.querySelectorAll<HTMLElement>('.toc-li'));
  let activeIdx = -1;
  tocItems.forEach((li, i) => {
    if (Number(li.dataset.num) <= pos) activeIdx = i;
  });
  tocItems.forEach((li, i) => {
    li.dataset.state = i < activeIdx ? 'done' : i === activeIdx ? 'active' : 'upcoming';
  });

  // Steps: reached when the reader has scrolled past the step's anchor.
  const stepItems = Array.from(app.querySelectorAll<HTMLElement>('.chain-item.step'));
  let activeStep: HTMLElement | null = null;
  let activeNum = -1;
  for (const li of stepItems) {
    const n = Number(li.dataset.anchorNum);
    if (n >= 0 && n <= pos && n >= activeNum) {
      activeNum = n;
      activeStep = li;
    }
  }
  for (const li of app.querySelectorAll<HTMLElement>('.chain-item')) {
    const n = Number(li.dataset.anchorNum);
    if (li === activeStep) li.dataset.state = 'active';
    else if (n >= 0 && n <= pos) li.dataset.state = 'done';
    else li.dataset.state = 'upcoming';
  }
}

// ================================================================ settings view

function claudeCodePanel(): HTMLElement {
  const cmd = `./tools/claude-code-bridge/install.sh ${chrome.runtime.id}`;
  const status = h('span', { class: 'help', role: 'status' });
  const test = async () => {
    status.textContent = 'Testing…';
    const granted = await chrome.permissions.request({ permissions: ['nativeMessaging'] });
    if (!granted) {
      status.textContent = 'Permission not granted.';
      return;
    }
    if (typeof chrome.runtime.connectNative !== 'function') {
      status.textContent = 'Permission granted. Reloading the panel, then click Test connection again…';
      setTimeout(() => location.reload(), 600);
      return;
    }
    try {
      const reply = await callClaudeCodeHost({ type: 'ping' });
      status.textContent = reply.ok ? `✓ Connected: bridge ${reply.host}, ${reply.claude}` : `✗ ${reply.error}`;
    } catch (err) {
      const e = err as AnalysisError;
      status.textContent = `✗ ${e.message}${e.hint ? ` ${e.hint}` : ''}`;
    }
  };
  return h(
    'div',
    { class: 'field' },
    h('span', { class: 'label' }, 'Setup (once per computer)'),
    h('span', { class: 'help' }, 'Install Claude Code and log in by running claude once. Then run this from the AttackTrail folder and restart Chrome:'),
    h(
      'div',
      { class: 'input-row' },
      h('input', { class: 'input mono', readonly: true, value: cmd, 'aria-label': 'Install command', style: { 'font-size': '12px' } }),
      h(
        'button',
        {
          class: 'btn small',
          type: 'button',
          onclick: () => void navigator.clipboard.writeText(cmd).then(() => toast('Command copied')),
        },
        icon('copy'),
      ),
    ),
    h('div', { class: 'row', style: { display: 'flex', gap: '8px', 'align-items': 'center' } }, h('button', { class: 'btn small', type: 'button', onclick: () => void test() }, 'Test connection')),
    status,
  );
}

/** The shortcut Chrome actually bound (users can change it; conflicts leave it empty). */
let actionShortcut = '';

let settingsEl: HTMLElement | null = null;

function settingsView(): HTMLElement {
  // Keep the same form (and unsaved edits) across re-renders while it is open.
  if (settingsEl) return settingsEl;
  settingsEl = buildSettingsView();
  return settingsEl;
}

function buildSettingsView(): HTMLElement {
  const draft: Settings = structuredClone(state.settings);
  const root = h('main', { class: 'main' });

  const renderForm = () => {
    const info = PROVIDERS[draft.provider];
    const keyInput = h('input', {
      class: 'input',
      type: 'password',
      id: 'key',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: info.keyPlaceholder,
      value: draft.keys[draft.provider] ?? '',
      oninput: (e: Event) => {
        draft.keys[draft.provider] = (e.target as HTMLInputElement).value.trim();
      },
    });
    const listId = `models-${draft.provider}`;
    const form = h(
      'section',
      { class: 'card settings' },
      h('div', { class: 'dots-bg' }),
      h('span', { class: 'eyebrow' }, 'Model provider'),
      h(
        'div',
        { class: 'providers', role: 'group', 'aria-label': 'Provider' },
        ...(Object.keys(PROVIDERS) as ProviderId[]).map((id) =>
          h(
            'button',
            {
              class: 'provider-opt',
              'aria-pressed': String(draft.provider === id),
              onclick: () => {
                draft.provider = id;
                renderForm();
              },
            },
            PROVIDERS[id].label,
          ),
        ),
      ),
      draft.provider === 'custom' &&
        h(
          'div',
          { class: 'field' },
          h('label', { for: 'base' }, 'Base URL'),
          h('input', {
            class: 'input',
            id: 'base',
            placeholder: 'http://localhost:11434/v1',
            value: draft.customBaseUrl,
            oninput: (e: Event) => {
              draft.customBaseUrl = (e.target as HTMLInputElement).value.trim();
            },
          }),
          h('span', { class: 'help' }, 'Any server with an OpenAI-compatible /chat/completions endpoint: Ollama, LM Studio, vLLM, LiteLLM, or your own backend.'),
        ),
      draft.provider === 'claudecode' && claudeCodePanel(),
      !info.noKey &&
      h(
        'div',
        { class: 'field' },
        h('label', { for: 'key' }, info.keyRequired ? 'API key' : 'API key (optional)'),
        h(
          'div',
          { class: 'input-row' },
          keyInput,
          h(
            'button',
            {
              class: 'btn small',
              type: 'button',
              onclick: (e: Event) => {
                keyInput.type = keyInput.type === 'password' ? 'text' : 'password';
                (e.currentTarget as HTMLElement).textContent = keyInput.type === 'password' ? 'Show' : 'Hide';
              },
            },
            'Show',
          ),
        ),
        info.keyUrl &&
          h('span', { class: 'help' }, 'Get a key at ', h('a', { href: info.keyUrl, target: '_blank', rel: 'noopener noreferrer' }, new URL(info.keyUrl).host), '.'),
      ),
      h(
        'div',
        { class: 'field' },
        h('label', { for: 'model' }, 'Model'),
        h('input', {
          class: 'input',
          id: 'model',
          list: listId,
          spellcheck: 'false',
          placeholder: info.defaultModel,
          value: draft.models[draft.provider] ?? '',
          oninput: (e: Event) => {
            draft.models[draft.provider] = (e.target as HTMLInputElement).value.trim();
          },
        }),
        h('datalist', { id: listId }, ...info.models.map((m) => h('option', { value: m }))),
        h('span', { class: 'help' }, `Leave empty to use ${info.defaultModel}.`),
      ),
      h(
        'p',
        { class: 'privacy' },
        draft.provider === 'claudecode'
          ? 'Claude Code runs on this computer with your own login, so requests count toward your Claude plan’s usage limits. Chrome starts the bridge only while an analysis runs, and the bridge runs Claude Code with all tools disabled.'
          : 'API keys are stored only in this browser profile and are sent only to the provider you pick. When you click Analyze, the article text is sent to that provider. To use a Claude subscription, pick Claude Code (local).',
      ),
    );

    const prefs = h(
      'section',
      { class: 'card settings' },
      h('span', { class: 'eyebrow' }, 'Reading'),
      h(
        'div',
        { class: 'field' },
        h('label', { for: 'max' }, 'Article limit (characters)'),
        h('input', {
          class: 'input',
          id: 'max',
          type: 'number',
          min: '5000',
          step: '5000',
          value: String(draft.maxChars),
          oninput: (e: Event) => {
            const v = Number((e.target as HTMLInputElement).value);
            if (Number.isFinite(v) && v >= 5000) draft.maxChars = Math.round(v);
          },
        }),
        h('span', { class: 'help' }, 'Longer articles are cut at this length and you get a warning. About 4 characters make 1 token.'),
      ),
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: draft.autoAnalyze,
          onchange: (e: Event) => {
            draft.autoAnalyze = (e.target as HTMLInputElement).checked;
          },
        }),
        h('span', null, 'Analyze automatically when I open AttackTrail on a page that hasn’t been analyzed yet'),
      ),
      h('div', { class: 'divider' }),
      h(
        'div',
        { class: 'row', style: { display: 'flex', gap: '8px', 'flex-wrap': 'wrap' } },
        h(
          'button',
          {
            class: 'btn small',
            onclick: async () => {
              const n = await clearCache();
              toast(`Cleared ${n} saved ${n === 1 ? 'analysis' : 'analyses'}`);
            },
          },
          'Clear saved analyses',
        ),
        h('button', { class: 'btn small', onclick: requestAllSites }, 'Allow on all sites'),
      ),
    );

    const actions = h(
      'div',
      { class: 'row', style: { display: 'flex', gap: '8px' } },
      h('button', { class: 'btn primary', onclick: () => save() }, icon('check'), 'Save'),
      h(
        'button',
        {
          class: 'btn',
          onclick: () => {
            state.view = 'main';
            render();
          },
        },
        'Cancel',
      ),
    );

    root.replaceChildren(form, prefs, actions);
  };

  const save = () => {
    // Custom endpoints need host permission; request it inside the click gesture.
    let permission: Promise<boolean> = Promise.resolve(true);
    if (draft.provider === 'claudecode') {
      permission = chrome.permissions.request({ permissions: ['nativeMessaging'] });
    } else if (draft.provider === 'custom') {
      let origin: string;
      try {
        const u = new URL(draft.customBaseUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
        origin = `${u.protocol}//${u.host}/*`;
      } catch {
        toast('Enter a valid http(s) base URL.');
        return;
      }
      permission = chrome.permissions.request({ origins: [origin] });
    }
    void permission.then(async (granted) => {
      if (!granted) {
        toast(draft.provider === 'claudecode' ? 'AttackTrail needs permission to talk to Claude Code.' : 'AttackTrail needs permission to reach that endpoint.');
        return;
      }
      const limitChanged = draft.maxChars !== state.settings.maxChars;
      state.settings = draft;
      await saveSettings(draft);
      if (draft.provider === 'claudecode' && typeof chrome.runtime.connectNative !== 'function') {
        // The permission was just granted; reload so Chrome exposes connectNative to this page.
        location.reload();
        return;
      }
      state.view = 'main';
      toast('Settings saved');
      if (limitChanged && state.tabId && state.status !== 'analyzing') void loadTab(state.tabId);
      else render();
    });
  };

  renderForm();
  return root;
}
