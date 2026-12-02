// On-page attack path: a floating launcher plus a full-screen expanded view
// (step cards linked left→right with edge labels, like the reference blog's
// expanded attack path). Rendered in a Shadow DOM so the blog's CSS can't
// affect it and ours can't leak into the blog. (Open mode: everything in it is
// already on the page, and it keeps the overlay reachable for tests and
// accessibility tools.)
import { CATEGORIES, PALETTE, mitreUrl, stepColor } from './lib/categories';
import { ICON_SVG, type IconName } from './lib/icons.generated';
import { DEFAULT_LAYOUT, edgePath, layoutGraph, normalizeParents } from './lib/graph';
import type { AnalysisRecord, Step } from './lib/schema';
import { blockNum } from './lib/types';

type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'style' && typeof v === 'object') for (const [p, val] of Object.entries(v as Record<string, string>)) el.style.setProperty(p, val);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(c));
  return el;
}

function icon(name: IconName, cls = 'ic'): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = cls;
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICON_SVG[name]; // trusted, bundled at build time
  return s;
}

function safeUrl(href: string): string | null {
  try {
    const u = new URL(href);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

export interface OverlayHooks {
  scrollTo(anchor: string): void;
  linksFor(anchor: string): { text: string; href: string }[];
}

const FONT_FAMILY = 'AttackTrail Titillium';

export class AttackPathOverlay {
  private host: HTMLDivElement | null = null;
  private root: ShadowRoot | null = null;
  private record: AnalysisRecord | null = null;
  private open = false;
  private dismissed = false;
  private readingNum = -1;
  private lastFocus: Element | null = null;
  private view: 'graph' | 'cards' = 'graph';
  // Graph pan/zoom state (world → screen: screen = world * scale + t).
  private scale = 1;
  private tx = 0;
  private ty = 0;
  private popHideTimer = 0;

  constructor(private hooks: OverlayHooks) {}

  setRecord(record: AnalysisRecord | null): void {
    this.record = record && record.path.isAttackWriteup && record.path.steps.length > 0 ? record : null;
    if (!this.record) {
      this.destroy();
      return;
    }
    this.ensureHost();
    this.render();
  }

  show(): void {
    if (!this.record) return;
    this.dismissed = false;
    this.open = true;
    this.lastFocus = document.activeElement;
    this.ensureHost();
    this.render();
    this.focusActive();
  }

  close(): void {
    this.open = false;
    this.render();
    if (this.lastFocus instanceof HTMLElement) this.lastFocus.focus({ preventScroll: true });
  }

  setReading(num: number): void {
    if (num === this.readingNum) return;
    this.readingNum = num;
    this.updateProgress();
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onKey, true);
    this.host?.remove();
    this.host = null;
    this.root = null;
    this.open = false;
  }

  // -------------------------------------------------------------- internals

  private ensureHost(): void {
    if (this.host && this.host.isConnected) return;
    injectFonts();
    this.host = document.createElement('div');
    this.host.id = 'attacktrail-overlay-host';
    // Reset everything the page might apply to our host element.
    this.host.style.cssText = 'all: initial; position: fixed; z-index: 2147483600; inset: auto 0 0 auto; width: 0; height: 0;';
    this.root = this.host.attachShadow({ mode: 'open' });
    document.documentElement.append(this.host);
    document.addEventListener('keydown', this.onKey, true);
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.open) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      this.close();
    } else if (this.view === 'graph') {
      const pan: Record<string, [number, number]> = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] };
      if (pan[e.key]) {
        e.preventDefault();
        this.panBy(...pan[e.key]);
      } else if (e.key === '+' || e.key === '=') this.zoomAtCenter(1.2);
      else if (e.key === '-' || e.key === '_') this.zoomAtCenter(1 / 1.2);
      else if (e.key === '0') this.fit();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const track = this.root?.querySelector<HTMLElement>('.track');
      if (track) {
        e.preventDefault();
        track.scrollBy({ left: e.key === 'ArrowRight' ? 340 : -340, behavior: 'smooth' });
      }
    }
  };

  private render(): void {
    if (!this.root || !this.record) return;
    const { path } = this.record;
    const style = h('style', null, CSS);
    const nodes: Node[] = [style];

    if (!this.open && !this.dismissed) {
      nodes.push(
        h(
          'div',
          { class: 'launcher' },
          h(
            'button',
            { class: 'launch', title: 'Show the attack path (AttackTrail)', onclick: () => this.show() },
            brandDots(),
            h('span', { class: 'launch-text' }, h('span', { class: 'eyebrow' }, 'Attack Path'), h('span', { class: 'launch-count' }, `${path.steps.length} steps`)),
            icon('corners-out'),
          ),
          h(
            'button',
            {
              class: 'launch-x',
              title: 'Hide',
              'aria-label': 'Hide the AttackTrail button on this page',
              onclick: () => {
                this.dismissed = true;
                this.render();
              },
            },
            icon('x'),
          ),
        ),
      );
    }

    if (this.open) nodes.push(this.modal());
    this.root.replaceChildren(...nodes);
    this.updateProgress();
  }

  private modal(): HTMLElement {
    const { path } = this.record!;
    const parents = normalizeParents(path.steps);
    let body: HTMLElement;
    if (this.view === 'graph') {
      body = this.graphView();
    } else {
      body = h('div', { class: 'track', tabindex: '0', 'aria-label': 'Attack path steps' });
      path.steps.forEach((step, i) => {
        if (i > 0) body.append(connector(step, parents[i] === i - 1 ? null : parents[i]));
        body.append(this.card(step, i));
      });
    }
    const viewToggle = h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': 'View' },
      ...(['graph', 'cards'] as const).map((v) =>
        h(
          'button',
          {
            class: 'seg-btn',
            'aria-pressed': String(this.view === v),
            onclick: () => {
              if (this.view === v) return;
              this.view = v;
              this.render();
              this.focusActive();
            },
          },
          icon(v === 'graph' ? 'tree-structure' : 'path'),
          v === 'graph' ? 'Graph' : 'Steps',
        ),
      ),
    );

    const rail = h(
      'div',
      { class: 'rail-nav', role: 'tablist', 'aria-label': 'Jump to step' },
      ...path.steps.map((step, i) =>
        h(
          'button',
          {
            class: 'rail-dot',
            'data-step': String(i),
            'data-anchor-num': String(step.anchor ? blockNum(step.anchor) : -1),
            title: `${String(i + 1).padStart(2, '0')} · ${step.title}`,
            onclick: () => {
              if (this.view === 'graph') this.centerNode(i, true);
              else this.root?.querySelector(`.card[data-step="${i}"]`)?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            },
          },
          h('span', { class: 'dot', 'data-color': stepColor(step.category, step.critical) }),
        ),
      ),
    );

    return h(
      'div',
      {
        class: 'backdrop',
        onclick: (e: Event) => {
          if (e.target === e.currentTarget) this.close();
        },
      },
      h(
        'section',
        { class: `sheet${this.view === 'graph' ? ' is-graph' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': `Attack path: ${path.title}` },
        h('div', { class: 'dots-bg' }),
        h(
          'header',
          { class: 'sheet-head' },
          h(
            'div',
            { class: 'head-text' },
            h('div', { class: 'eyebrow-row' }, brandDots(), h('span', { class: 'eyebrow' }, 'Attack Path'), h('span', { class: 'count' }, `${path.steps.length} steps`)),
            h('h2', { class: 'title' }, path.title),
            h(
              'div',
              { class: 'meta' },
              h('span', { class: `tag sev-${path.severity}` }, path.severity),
              path.target && h('span', { class: 'target' }, path.target),
            ),
            path.summary && h('p', { class: 'summary' }, path.summary),
          ),
          h('div', { class: 'head-actions' }, viewToggle, h('button', { class: 'close', title: 'Close (Esc)', 'aria-label': 'Close attack path', onclick: () => this.close() }, icon('x'))),
        ),
        body,
        h(
          'footer',
          { class: 'sheet-foot' },
          rail,
          h(
            'span',
            { class: 'hint' },
            this.view === 'graph'
              ? 'Hover a node for details · click it to read that section · drag to pan · Ctrl+scroll to zoom · Esc to close'
              : 'Click a step to read it · ← → to scroll · Esc to close',
          ),
        ),
      ),
    );
  }

  private card(step: Step, i: number): HTMLElement {
    const cat = CATEGORIES[step.category];
    const color = stepColor(step.category, step.critical);
    const pal = PALETTE[color];
    const mitre = step.mitreId ? mitreUrl(step.mitreId) : null;
    const links = step.anchor ? this.hooks.linksFor(step.anchor).slice(0, 2) : [];
    const go = () => {
      if (!step.anchor) return;
      this.close();
      this.hooks.scrollTo(step.anchor);
    };
    return h(
      'article',
      {
        class: `card${step.critical ? ' critical' : ''}${step.anchor ? '' : ' no-anchor'}`,
        'data-step': String(i),
        'data-anchor-num': String(step.anchor ? blockNum(step.anchor) : -1),
        tabindex: step.anchor ? '0' : undefined,
        role: step.anchor ? 'button' : undefined,
        style: { '--fill': pal.fill, '--dark': pal.dark, '--cat': color === 'grey' ? '#989dbf' : pal.fill },
        onclick: (e: Event) => {
          if (!(e.target as Element).closest('a')) go();
        },
        onkeydown: (e: KeyboardEvent) => {
          if ((e.key === 'Enter' || e.key === ' ') && !(e.target as Element).closest('a')) {
            e.preventDefault();
            go();
          }
        },
      },
      h(
        'div',
        { class: 'card-top' },
        h('span', { class: 'tile' }, icon(cat.icon)),
        h('div', { class: 'card-heading' }, h('span', { class: 'cat' }, cat.label), h('h3', { class: 'card-title' }, step.title)),
        h('span', { class: 'num' }, String(i + 1).padStart(2, '0')),
      ),
      step.subtitle && h('code', { class: 'sub' }, step.subtitle),
      step.description && h('p', { class: 'desc' }, step.description),
      (step.critical || step.mitreId) &&
        h(
          'div',
          { class: 'tags' },
          step.critical && h('span', { class: 'tag critical' }, 'Critical'),
          step.mitreId &&
            (mitre
              ? h('a', { class: 'tag', href: mitre, target: '_blank', rel: 'noopener noreferrer', title: step.mitreName }, `ATT&CK ${step.mitreId}`)
              : h('span', { class: 'tag' }, `ATT&CK ${step.mitreId}`)),
        ),
      h(
        'div',
        { class: 'links' },
        step.anchor && h('span', { class: 'chip read' }, icon('article'), 'Read section'),
        ...links.map((l) => {
          const href = safeUrl(l.href);
          return href ? h('a', { class: 'chip', href, target: '_blank', rel: 'noopener noreferrer', title: href }, icon('arrow-square-out'), h('span', { class: 'chip-text' }, l.text)) : null;
        }),
      ),
    );
  }

  // -------------------------------------------------------------- graph view

  private graphView(): HTMLElement {
    const { path } = this.record!;
    const L = DEFAULT_LAYOUT;
    const layout = layoutGraph(path.steps, L);
    const PAD = 48;
    const W = layout.width + PAD * 2;
    const H = layout.height + PAD * 2;

    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'gedges');
    svg.setAttribute('width', String(W));
    svg.setAttribute('height', String(H));
    svg.setAttribute('aria-hidden', 'true');
    const defs = document.createElementNS(NS, 'defs');
    for (const [id, color] of [['at-arrow', '#383c5c'], ['at-arrow-done', '#0d808e']]) {
      const m = document.createElementNS(NS, 'marker');
      m.setAttribute('id', id);
      m.setAttribute('viewBox', '0 0 10 10');
      m.setAttribute('refX', '8');
      m.setAttribute('refY', '5');
      m.setAttribute('markerWidth', '7');
      m.setAttribute('markerHeight', '7');
      m.setAttribute('orient', 'auto-start-reverse');
      const tri = document.createElementNS(NS, 'path');
      tri.setAttribute('d', 'M0,0 L10,5 L0,10 z');
      tri.setAttribute('fill', color);
      m.append(tri);
      defs.append(m);
    }
    svg.append(defs);

    const world = h('div', { class: 'world', style: { width: `${W}px`, height: `${H}px` } }, svg as unknown as Node);
    for (const e of layout.edges) {
      const pth = document.createElementNS(NS, 'path');
      pth.setAttribute('class', 'gedge');
      pth.setAttribute('d', edgePath(e.points.map(([x, y]) => [x + PAD, y + PAD])));
      pth.dataset.to = String(e.to);
      svg.append(pth);
      if (e.label) {
        world.append(
          h('span', { class: 'glabel', style: { left: `${e.labelAt[0] + PAD}px`, top: `${e.labelAt[1] + PAD}px` } }, e.label),
        );
      }
    }
    for (const n of layout.nodes) world.append(this.graphNode(path.steps[n.index], n.index, n.x + PAD, n.y + PAD));

    // Display-only: the pointer passes through, so a popover covering a
    // neighbouring node never blocks hovering or clicking it.
    const pop = h('div', { class: 'pop', role: 'tooltip', hidden: true });

    const controls = h(
      'div',
      { class: 'gctrl' },
      h('button', { class: 'gbtn', title: 'Zoom in (+)', 'aria-label': 'Zoom in', onclick: () => this.zoomAtCenter(1.2) }, '+'),
      h('button', { class: 'gbtn', title: 'Zoom out (−)', 'aria-label': 'Zoom out', onclick: () => this.zoomAtCenter(1 / 1.2) }, '−'),
      h('button', { class: 'gbtn', title: 'Fit to screen (0)', 'aria-label': 'Fit to screen', onclick: () => this.fit() }, icon('corners-in')),
    );

    const graph = h('div', { class: 'graph', 'aria-label': 'Attack graph' }, world, pop, controls);
    this.attachPanZoom(graph);
    return graph;
  }

  private graphNode(step: Step, i: number, x: number, y: number): HTMLElement {
    const cat = CATEGORIES[step.category];
    const color = stepColor(step.category, step.critical);
    const pal = PALETTE[color];
    const L = DEFAULT_LAYOUT;
    const node = h(
      'button',
      {
        class: `gnode${step.critical ? ' critical' : ''}${step.anchor ? '' : ' no-anchor'}`,
        'data-step': String(i),
        'data-anchor-num': String(step.anchor ? blockNum(step.anchor) : -1),
        'aria-label': `${String(i + 1).padStart(2, '0')} ${cat.label}: ${step.title}${step.anchor ? '. Press Enter to read this section.' : ''}`,
        style: { left: `${x}px`, top: `${y}px`, width: `${L.nodeWidth}px`, height: `${L.nodeHeight}px`, '--fill': pal.fill, '--dark': pal.dark, '--cat': color === 'grey' ? '#989dbf' : pal.fill },
      },
      h(
        'span',
        { class: 'gnode-top' },
        h('span', { class: 'gtile' }, icon(cat.icon)),
        h('span', { class: 'cat' }, cat.label),
        step.critical && h('span', { class: 'gcrit', title: 'Critical' }),
        h('span', { class: 'num' }, String(i + 1).padStart(2, '0')),
      ),
      h('span', { class: 'gtitle' }, step.title),
      step.subtitle && h('code', { class: 'gsub' }, step.subtitle),
    );
    node.addEventListener('pointerenter', () => this.showPopover(i, node));
    node.addEventListener('pointerleave', () => this.hidePopover());
    node.addEventListener('focus', () => {
      this.ensureVisible(node);
      this.showPopover(i, node);
    });
    node.addEventListener('blur', () => this.hidePopover());
    node.addEventListener('click', () => {
      if (this.dragMoved) return; // that was a pan, not a click
      if (!step.anchor) return;
      this.close();
      this.hooks.scrollTo(step.anchor);
    });
    return node;
  }

  private showPopover(i: number, node: HTMLElement): void {
    const graph = this.root?.querySelector<HTMLElement>('.graph');
    const pop = this.root?.querySelector<HTMLElement>('.pop');
    if (!graph || !pop || this.dragging) return;
    window.clearTimeout(this.popHideTimer);
    const step = this.record!.path.steps[i];
    const cat = CATEGORIES[step.category];
    const mitre = step.mitreId ? mitreUrl(step.mitreId) : null;
    const color = stepColor(step.category, step.critical);
    const pal = PALETTE[color];
    pop.style.setProperty('--fill', pal.fill);
    pop.style.setProperty('--dark', pal.dark);
    pop.style.setProperty('--cat', color === 'grey' ? '#989dbf' : pal.fill);
    pop.dataset.step = String(i);
    const parts: Child[] = [
      h(
        'div',
        { class: 'card-top' },
        h('span', { class: 'tile' }, icon(cat.icon)),
        h('div', { class: 'card-heading' }, h('span', { class: 'cat' }, cat.label), h('h3', { class: 'card-title' }, step.title)),
        h('span', { class: 'num' }, String(i + 1).padStart(2, '0')),
      ),
      step.subtitle && h('code', { class: 'sub' }, step.subtitle),
      step.description && h('p', { class: 'pdesc' }, step.description),
      (step.critical || step.mitreId) &&
        h(
          'div',
          { class: 'tags' },
          step.critical && h('span', { class: 'tag critical' }, 'Critical'),
          step.mitreId && h('span', { class: 'tag' }, `ATT&CK ${step.mitreId}${mitre && step.mitreName ? ` · ${step.mitreName}` : ''}`),
        ),
      h('p', { class: 'phint' }, step.anchor ? 'Click the node to read this section · links are in the Steps view' : 'This step has no matching section in the article'),
    ];
    pop.replaceChildren(...parts.filter((c): c is Node => c instanceof Node));
    pop.hidden = false;

    // Place beside the node (right, else left), clamped inside the graph area.
    const g = graph.getBoundingClientRect();
    const n = node.getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    // Open outward, away from the graph's centre line where the main path and
    // sibling branches sit; use the other side when there isn't room.
    const spaceRight = g.right - n.right - 20;
    const spaceLeft = n.left - g.left - 20;
    const world = this.root?.querySelector<HTMLElement>('.world')?.getBoundingClientRect();
    const spine = world ? world.left + world.width / 2 : g.left + g.width / 2;
    const preferLeft = n.left + n.width / 2 < spine;
    const goLeft = preferLeft ? spaceLeft >= pw || spaceLeft > spaceRight : !(spaceRight >= pw || spaceRight >= spaceLeft);
    let left = goLeft ? n.left - g.left - pw - 12 : n.right - g.left + 12;
    if (left + pw > g.width - 8 || left < 8) left = Math.max(8, Math.min(g.width - pw - 8, n.left - g.left));
    let top = n.top - g.top;
    top = Math.max(8, Math.min(g.height - ph - 8, top));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  private hidePopover(): void {
    window.clearTimeout(this.popHideTimer);
    this.popHideTimer = window.setTimeout(() => {
      const pop = this.root?.querySelector<HTMLElement>('.pop');
      if (pop) pop.hidden = true;
    }, 160);
  }

  // ---- pan / zoom

  private dragging = false;
  private dragMoved = false;

  private attachPanZoom(graph: HTMLElement): void {
    let startX = 0;
    let startY = 0;
    let baseX = 0;
    let baseY = 0;
    graph.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target as Element).closest('.gctrl, a')) return;
      this.dragging = true;
      this.dragMoved = false;
      startX = e.clientX;
      startY = e.clientY;
      baseX = this.tx;
      baseY = this.ty;
    });
    graph.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!this.dragMoved && Math.hypot(dx, dy) > 4) {
        this.dragMoved = true;
        graph.setPointerCapture(e.pointerId);
        graph.classList.add('panning');
        const pop = this.root?.querySelector<HTMLElement>('.pop');
        if (pop) pop.hidden = true;
      }
      if (this.dragMoved) {
        this.tx = baseX + dx;
        this.ty = baseY + dy;
        this.applyTransform();
      }
    });
    const end = () => {
      this.dragging = false;
      graph.classList.remove('panning');
      // Let the click handler see dragMoved, then reset.
      window.setTimeout(() => (this.dragMoved = false), 0);
    };
    graph.addEventListener('pointerup', end);
    graph.addEventListener('pointercancel', end);
    graph.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          const r = graph.getBoundingClientRect();
          this.zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
        } else {
          this.panBy(-e.deltaX, -e.deltaY);
        }
      },
      { passive: false },
    );
  }

  private applyTransform(): void {
    const world = this.root?.querySelector<HTMLElement>('.world');
    if (world) world.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
    const pop = this.root?.querySelector<HTMLElement>('.pop');
    if (pop && !pop.hidden) {
      const node = this.root?.querySelector<HTMLElement>(`.gnode[data-step="${pop.dataset.step}"]`);
      if (node) this.showPopover(Number(pop.dataset.step), node);
    }
  }

  private panBy(dx: number, dy: number): void {
    this.tx += dx;
    this.ty += dy;
    this.applyTransform();
  }

  private zoomAt(factor: number, cx: number, cy: number): void {
    const next = Math.min(2, Math.max(0.25, this.scale * factor));
    const k = next / this.scale;
    this.tx = cx - (cx - this.tx) * k;
    this.ty = cy - (cy - this.ty) * k;
    this.scale = next;
    this.applyTransform();
  }

  private zoomAtCenter(factor: number): void {
    const graph = this.root?.querySelector<HTMLElement>('.graph');
    if (graph) this.zoomAt(factor, graph.clientWidth / 2, graph.clientHeight / 2);
  }

  /** Scale and center the whole graph inside the view (never above 100%). */
  private fit(): void {
    const graph = this.root?.querySelector<HTMLElement>('.graph');
    const world = this.root?.querySelector<HTMLElement>('.world');
    if (!graph || !world) return;
    const gw = graph.clientWidth;
    const gh = graph.clientHeight;
    const ww = world.offsetWidth;
    const wh = world.offsetHeight;
    this.scale = Math.max(0.25, Math.min(1, gw / ww, gh / wh));
    this.tx = (gw - ww * this.scale) / 2;
    this.ty = Math.max(0, (gh - wh * this.scale) / 2);
    this.applyTransform();
  }

  /**
   * Opening view: readable zoom (75–100%), centred on the step being read,
   * otherwise the top of the graph. "Fit" shows everything.
   */
  private initialView(): void {
    const graph = this.root?.querySelector<HTMLElement>('.graph');
    const world = this.root?.querySelector<HTMLElement>('.world');
    if (!graph || !world) return;
    const gw = graph.clientWidth;
    const gh = graph.clientHeight;
    const ww = world.offsetWidth;
    const wh = world.offsetHeight;
    this.scale = Math.min(1, Math.max(0.75, Math.min(gw / ww, gh / wh)));
    const active = this.root?.querySelector<HTMLElement>('.gnode[data-state="active"]');
    if (active) {
      this.centerNode(Number(active.dataset.step));
      return;
    }
    this.tx = ww * this.scale <= gw ? (gw - ww * this.scale) / 2 : 0;
    this.ty = wh * this.scale <= gh ? (gh - wh * this.scale) / 2 : 0;
    this.applyTransform();
  }

  private centerNode(i: number, showPop = false): void {
    const graph = this.root?.querySelector<HTMLElement>('.graph');
    const node = this.root?.querySelector<HTMLElement>(`.gnode[data-step="${i}"]`);
    if (!graph || !node) return;
    const cx = (node.offsetLeft + node.offsetWidth / 2) * this.scale;
    const cy = (node.offsetTop + node.offsetHeight / 2) * this.scale;
    this.tx = this.clampAxis(graph.clientWidth / 2 - cx, graph.clientWidth, (this.root?.querySelector<HTMLElement>('.world')?.offsetWidth ?? 0) * this.scale);
    this.ty = this.clampAxis(graph.clientHeight / 2 - cy, graph.clientHeight, (this.root?.querySelector<HTMLElement>('.world')?.offsetHeight ?? 0) * this.scale);
    this.applyTransform();
    if (showPop) {
      node.focus({ preventScroll: true });
      this.showPopover(i, node);
    }
  }

  /** Keep the graph covering the view: no empty band beyond its edges (centre it when it fits). */
  private clampAxis(t: number, view: number, size: number): number {
    if (size <= view) return (view - size) / 2;
    return Math.min(0, Math.max(view - size, t));
  }

  /** Keyboard focus on an off-screen node pans it into view. */
  private ensureVisible(node: HTMLElement): void {
    const graph = this.root?.querySelector<HTMLElement>('.graph');
    if (!graph) return;
    const g = graph.getBoundingClientRect();
    const n = node.getBoundingClientRect();
    if (n.left < g.left || n.right > g.right || n.top < g.top || n.bottom > g.bottom) {
      this.centerNode(Number(node.dataset.step));
    }
  }

  private updateProgress(): void {
    if (!this.root) return;
    const pos = this.readingNum;
    const items = Array.from(this.root.querySelectorAll<HTMLElement>('.card, .rail-dot, .gnode'));
    let activeNum = -1;
    for (const el of items) {
      const n = Number(el.dataset.anchorNum);
      if (n >= 0 && n <= pos && n > activeNum) activeNum = n;
    }
    for (const el of items) {
      const n = Number(el.dataset.anchorNum);
      el.dataset.state = n >= 0 && n === activeNum ? 'active' : n >= 0 && n <= pos ? 'done' : 'upcoming';
    }
    for (const edge of Array.from(this.root.querySelectorAll<SVGElement>('.gedge'))) {
      const to = this.root.querySelector<HTMLElement>(`.gnode[data-step="${edge.dataset.to}"]`);
      edge.dataset.state = to?.dataset.state === 'done' || to?.dataset.state === 'active' ? 'done' : 'upcoming';
    }
    for (const c of Array.from(this.root.querySelectorAll<HTMLElement>('.connector'))) {
      const next = c.nextElementSibling as HTMLElement | null;
      c.dataset.state = next?.dataset.state === 'done' || next?.dataset.state === 'active' ? 'done' : 'upcoming';
    }
  }

  private focusActive(): void {
    if (this.view === 'graph') {
      requestAnimationFrame(() => {
        this.initialView();
        this.root?.querySelector<HTMLElement>('.close')?.focus({ preventScroll: true });
      });
      return;
    }
    requestAnimationFrame(() => {
      const target =
        this.root?.querySelector<HTMLElement>('.card[data-state="active"]') ?? this.root?.querySelector<HTMLElement>('.card');
      target?.scrollIntoView({ inline: 'center', block: 'nearest' });
      this.root?.querySelector<HTMLElement>('.close')?.focus({ preventScroll: true });
    });
  }
}

function connector(step: Step, fromIndex: number | null): HTMLElement {
  const label = [fromIndex !== null && fromIndex >= 0 ? `from ${String(fromIndex + 1).padStart(2, '0')}` : '', step.edgeLabel].filter(Boolean).join(' · ');
  return h(
    'div',
    { class: 'connector', 'aria-hidden': 'true' },
    h('span', { class: 'line' }),
    label && h('span', { class: 'edge' }, label),
    h('span', { class: 'arrow' }),
  );
}

function brandDots(): HTMLElement {
  const s = document.createElement('span');
  s.className = 'brand';
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML =
    '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M5 5 L12 12 L19 19" stroke="#4b5079" stroke-width="2" stroke-dasharray="2 3" fill="none"/><circle cx="5" cy="5" r="3.2" fill="#0d808e" stroke="#e5e4de" stroke-width="1.4"/><circle cx="12" cy="12" r="3.2" fill="#4e4c9f" stroke="#e5e4de" stroke-width="1.4"/><circle cx="19" cy="19" r="3.2" fill="#dc3c38" stroke="#e5e4de" stroke-width="1.4"/></svg>';
  return s;
}

function injectFonts(): void {
  if (document.getElementById('attacktrail-fonts')) return;
  const url = (f: string) => chrome.runtime.getURL(`fonts/${f}`);
  const style = document.createElement('style');
  style.id = 'attacktrail-fonts';
  style.textContent = [400, 600, 700]
    .map((w) => `@font-face{font-family:'${FONT_FAMILY}';font-weight:${w};font-display:swap;src:url('${url(`titillium-web-latin-${w}-normal.woff2`)}') format('woff2');}`)
    .concat(`@font-face{font-family:'AttackTrail Mono';font-weight:400;font-display:swap;src:url('${url('jetbrains-mono-latin-400-normal.woff2')}') format('woff2');}`)
    .join('\n');
  (document.head ?? document.documentElement).append(style);
}

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
button { font: inherit; color: inherit; }
.ic { display: inline-grid; place-items: center; width: 16px; height: 16px; flex-shrink: 0; }
.ic svg { width: 100%; height: 100%; }
.brand { display: inline-grid; width: 20px; height: 20px; flex-shrink: 0; }
:host, .launcher, .backdrop {
  --black: #16171e; --gray-5: #1c1e2c; --gray-4: #252737; --gray-35: #303248; --gray-3: #383c5c; --gray-2: #4b5079;
  --gray-1: #727799; --gray-05: #989dbf; --content: #e5e4de; --white-100: #cccbc6;
  --blue: #0d808e; --purple: #4e4c9f; --red: #dc3c38;
  --grad: linear-gradient(135deg, #0d808e, #4e4c9f); --grad-rev: linear-gradient(135deg, #4e4c9f, #0d808e);
  --sans: '${FONT_FAMILY}', 'Titillium Web', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
  --mono: 'AttackTrail Mono', 'JetBrains Mono', ui-monospace, Menlo, monospace;
  font-family: var(--sans); color: var(--content); font-size: 14px; line-height: 1.5; -webkit-font-smoothing: antialiased;
}
.eyebrow { font-size: 11px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; color: var(--blue); }
.count { font-size: 11px; font-weight: 600; letter-spacing: .12em; text-transform: uppercase; color: var(--gray-1); }

/* launcher */
.launcher { position: fixed; right: 20px; bottom: 20px; display: flex; align-items: stretch; filter: drop-shadow(0 10px 24px rgba(0,0,0,.45)); animation: rise .25s ease-out; }
.launch {
  display: flex; align-items: center; gap: 10px; height: 46px; padding: 0 14px; cursor: pointer;
  background: var(--gray-5); border: 1px solid; border-image: var(--grad) 1;
}
.launch:hover { background: var(--gray-4); }
.launch-text { display: flex; flex-direction: column; line-height: 1.15; text-align: left; }
.launch-count { font-size: 12px; font-weight: 600; color: var(--content); }
.launch-x { width: 26px; cursor: pointer; background: var(--gray-5); border: 1px solid var(--gray-3); border-left: 0; color: var(--gray-1); display: grid; place-items: center; }
.launch-x:hover { color: var(--content); background: var(--gray-4); }
.launch-x .ic { width: 12px; height: 12px; }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }

/* modal */
.backdrop {
  position: fixed; inset: 0; display: grid; place-items: center; padding: 24px;
  background: rgba(10, 11, 16, .78); backdrop-filter: blur(4px); animation: fade .18s ease-out;
}
@keyframes fade { from { opacity: 0; } to { opacity: 1; } }
.sheet {
  position: relative; display: flex; flex-direction: column; width: min(1280px, 100%); max-height: min(860px, calc(100vh - 48px));
  background: var(--black); border: 1px solid; border-image: var(--grad) 1; overflow: hidden;
  box-shadow: 0 30px 80px rgba(0,0,0,.6);
}
.dots-bg {
  position: absolute; top: 0; right: 0; width: 360px; height: 220px; pointer-events: none;
  background-image: radial-gradient(var(--gray-4) 1.3px, transparent 1.5px); background-size: 12px 12px;
  -webkit-mask-image: linear-gradient(225deg, #000 10%, transparent 70%); mask-image: linear-gradient(225deg, #000 10%, transparent 70%);
}
.sheet-head { position: relative; display: flex; gap: 16px; padding: 24px 28px 18px; border-bottom: 1px solid var(--gray-4); }
.head-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.eyebrow-row { display: flex; align-items: center; gap: 10px; }
.title { margin: 0; font-size: 26px; line-height: 1.2; font-weight: 700; color: var(--content); }
.meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.target { font-family: var(--mono); font-size: 12.5px; color: var(--gray-05); }
.summary { margin: 2px 0 0; max-width: 980px; color: var(--white-100); font-size: 14.5px; }
.close {
  align-self: flex-start; display: grid; place-items: center; width: 36px; height: 36px; cursor: pointer;
  background: var(--gray-5); border: 1px solid; border-image: var(--grad-rev) 1;
}
.close:hover { background: var(--gray-4); }
.close:focus-visible, .card:focus-visible, .launch:focus-visible, .rail-dot:focus-visible, .track:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }

.track {
  position: relative; display: flex; align-items: stretch; gap: 0; overflow-x: auto; overflow-y: hidden;
  padding: 26px 28px 22px; scroll-snap-type: x proximity; scrollbar-width: thin; scrollbar-color: var(--gray-3) transparent;
  flex: 1; min-height: 0;
}
.card {
  position: relative; flex: 0 0 290px; display: flex; flex-direction: column; gap: 10px; padding: 16px; cursor: pointer;
  background: var(--gray-5); border: 1px solid; border-image: var(--grad) 1; scroll-snap-align: center;
  transition: background .15s, transform .15s, opacity .2s; overflow: hidden;
}
.card:hover { background: var(--gray-4); transform: translateY(-2px); }
.card.critical { border-image: none; border-color: var(--red); }
.card.no-anchor { cursor: default; }
.card[data-state="upcoming"] { opacity: .86; }
.card[data-state="active"] { background: var(--gray-4); box-shadow: 0 0 0 1px var(--blue), 0 0 28px rgba(13,128,142,.25); }
.card-top { display: flex; align-items: flex-start; gap: 12px; }
.tile { display: grid; place-items: center; width: 40px; height: 40px; flex-shrink: 0; color: #fff; background: var(--fill); border-radius: 3px; box-shadow: inset 0 -4px 0 var(--dark); }
.tile .ic { width: 22px; height: 22px; margin-top: -3px; }
.card-heading { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.cat { font-size: 10.5px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: var(--cat); }
.card-title { margin: 0; font-size: 17px; line-height: 1.25; font-weight: 700; color: var(--content); }
.num { font-family: var(--mono); font-size: 11px; color: var(--gray-2); }
.sub { align-self: flex-start; max-width: 100%; overflow-wrap: anywhere; font-family: var(--mono); font-size: 12px; color: var(--white-100); padding: 3px 8px; background: var(--black); }
.desc { margin: 0; color: var(--white-100); font-size: 13.5px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 7; -webkit-box-orient: vertical; overflow: hidden; }
.tags, .links { display: flex; gap: 6px; flex-wrap: wrap; }
.links { margin-top: auto; padding-top: 4px; }
.tag {
  display: inline-flex; align-items: center; height: 20px; padding: 0 7px; font-size: 11px; font-weight: 700; letter-spacing: .06em;
  text-transform: uppercase; background: var(--gray-35); color: var(--gray-05); border-radius: 2px; text-decoration: none;
}
a.tag:hover { color: var(--content); background: var(--gray-3); }
.tag.critical, .tag.sev-critical { background: #a52323; color: var(--content); }
.tag.sev-high { background: #ae5b51; color: var(--content); }
.tag.sev-medium { background: #c17f16; color: var(--black); }
.tag.sev-low { background: #2d2c69; color: var(--content); }
.tag.sev-info { background: var(--gray-3); color: var(--content); }
.chip {
  display: inline-flex; align-items: center; gap: 5px; max-width: 100%; height: 26px; padding: 0 9px; font-size: 12px; font-weight: 600;
  color: var(--gray-05); background: var(--black); border: 1px solid var(--gray-3); text-decoration: none;
}
.chip:hover { color: var(--content); border-color: var(--gray-2); }
.chip.read { color: var(--content); border: 1px solid; border-image: var(--grad-rev) 1; }
.chip-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 150px; }

.connector { position: relative; flex: 0 0 96px; display: flex; align-items: center; justify-content: center; }
.connector .line {
  position: absolute; left: 0; right: 8px; top: 50%; height: 2px; transform: translateY(-1px);
  background-image: linear-gradient(90deg, var(--gray-3) 55%, transparent 0); background-size: 7px 2px;
}
.connector[data-state="done"] .line { background-image: linear-gradient(90deg, var(--blue) 55%, transparent 0); }
.connector .arrow { position: absolute; right: 2px; top: 50%; width: 9px; height: 9px; border-top: 2px solid var(--gray-3); border-right: 2px solid var(--gray-3); transform: translateY(-50%) rotate(45deg); }
.connector[data-state="done"] .arrow { border-color: var(--blue); }
.edge {
  position: relative; z-index: 1; max-width: 88px; text-align: center; font-family: var(--mono); font-size: 11px; line-height: 1.3;
  color: var(--gray-05); padding: 2px 6px; background: var(--black); border: 1px solid var(--gray-4);
}

.sheet-foot { display: flex; align-items: center; gap: 16px; padding: 12px 28px 18px; border-top: 1px solid var(--gray-4); }
.rail-nav { position: relative; display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
.rail-dot { position: relative; padding: 4px; background: none; border: 0; cursor: pointer; }
.rail-dot + .rail-dot::before {
  content: ''; position: absolute; right: calc(100% - 2px); top: 50%; width: 18px; height: 2px; transform: translateY(-1px);
  background-image: linear-gradient(90deg, var(--gray-3) 55%, transparent 0); background-size: 5px 2px;
}
.rail-dot[data-state="done"]::before, .rail-dot[data-state="active"]::before { background-image: linear-gradient(90deg, var(--blue) 55%, transparent 0); }
.hint { margin-left: auto; font-size: 12px; color: var(--gray-1); }

.dot {
  --fill: #0d808e; --dark: #0e616b; --ring: var(--content); --size: 16px;
  position: relative; display: block; overflow: hidden; border-radius: 50%; width: var(--size); height: var(--size);
  background: var(--fill); box-shadow: 0 0 0 2px var(--ring); transition: background .2s, box-shadow .2s;
}
.dot::after { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 2px var(--black), inset 2px -4px 0 0 var(--dark); }
.dot[data-color="red"] { --fill: #dc3c38; --dark: #a52323; }
.dot[data-color="yellow"] { --fill: #eaab3b; --dark: #c17f16; }
.dot[data-color="green"] { --fill: #38a87f; --dark: #10754e; }
.dot[data-color="blue"] { --fill: #0d808e; --dark: #0e616b; }
.dot[data-color="purple"] { --fill: #4e4c9f; --dark: #2d2c69; }
.dot[data-color="pink"] { --fill: #f07f71; --dark: #ae5b51; }
.dot[data-color="grey"] { --fill: #4b5079; --dark: #303248; }
.rail-dot[data-state="upcoming"] .dot { --fill: var(--gray-4); --dark: var(--gray-35); --ring: var(--gray-3); }
.rail-dot[data-state="active"] .dot { --size: 20px; }

/* graph view uses the full height; keep the header compact */
.sheet.is-graph { height: calc(100vh - 48px); max-height: calc(100vh - 48px); }
.sheet.is-graph .sheet-head { padding: 18px 24px 14px; }
.sheet.is-graph .title { font-size: 22px; }
.sheet.is-graph .summary { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sheet.is-graph .sheet-foot { padding: 10px 24px 14px; }

/* header actions + view toggle */
.head-actions { display: flex; align-items: flex-start; gap: 10px; }
.seg { display: inline-flex; border: 1px solid var(--gray-3); }
.seg-btn { display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 12px; cursor: pointer; font-size: 13px; font-weight: 600; color: var(--gray-05); background: var(--black); border: 0; }
.seg-btn + .seg-btn { border-left: 1px solid var(--gray-3); }
.seg-btn[aria-pressed="true"] { color: var(--content); background: var(--gray-4); box-shadow: inset 0 -2px 0 var(--blue); }
.seg-btn:focus-visible, .gnode:focus-visible, .gbtn:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }

/* graph canvas */
.graph {
  position: relative; flex: 1; min-height: 360px; overflow: hidden; cursor: grab; touch-action: none;
  background-color: var(--black);
  background-image: radial-gradient(var(--gray-4) 1px, transparent 1.2px); background-size: 22px 22px;
}
.graph.panning { cursor: grabbing; }
.world { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.gedges { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.gedge { fill: none; stroke: var(--gray-3); stroke-width: 2; stroke-dasharray: 5 5; marker-end: url(#at-arrow); }
.gedge[data-state="done"] { stroke: var(--blue); marker-end: url(#at-arrow-done); }
.glabel {
  position: absolute; transform: translate(-50%, -50%); white-space: nowrap; pointer-events: none;
  font-family: var(--mono); font-size: 11px; color: var(--gray-05); padding: 2px 7px; background: var(--black); border: 1px solid var(--gray-4);
}
.gnode {
  position: absolute; display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; text-align: left; cursor: pointer;
  background: var(--gray-5); color: var(--content); border: 1px solid; border-image: var(--grad) 1;
  transition: background .15s, box-shadow .15s, opacity .2s;
}
.gnode:hover { background: var(--gray-4); }
.gnode.critical { border-image: none; border-color: var(--red); }
.gnode.no-anchor { cursor: default; }
.gnode[data-state="upcoming"] { opacity: .88; }
.gnode[data-state="active"] { background: var(--gray-4); box-shadow: 0 0 0 1px var(--blue), 0 0 24px rgba(13,128,142,.3); }
.gnode-top { flex-shrink: 0; display: flex; align-items: center; gap: 7px; min-width: 0; }
.gtile { display: grid; place-items: center; width: 24px; height: 24px; flex-shrink: 0; color: #fff; background: var(--fill); border-radius: 2px; box-shadow: inset 0 -3px 0 var(--dark); }
.gtile .ic { width: 14px; height: 14px; margin-top: -2px; }
.gnode .cat { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gcrit { width: 8px; height: 8px; border-radius: 50%; background: var(--red); box-shadow: 0 0 0 2px rgba(220,60,56,.25); flex-shrink: 0; }
.gtitle { flex-shrink: 0; max-height: 2.4em; font-size: 14.5px; font-weight: 700; line-height: 1.2; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.gsub { flex-shrink: 0; margin-top: auto; font-family: var(--mono); font-size: 11px; color: var(--gray-05); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gctrl { position: absolute; right: 14px; bottom: 14px; display: flex; flex-direction: column; gap: 6px; }
.gbtn { display: grid; place-items: center; width: 34px; height: 34px; cursor: pointer; font-size: 18px; font-weight: 700; color: var(--content); background: var(--gray-5); border: 1px solid; border-image: var(--grad-rev) 1; }
.gbtn:hover { background: var(--gray-4); }

/* node popover */
.pop {
  position: absolute; z-index: 5; width: 320px; max-height: calc(100% - 16px); overflow: auto;
  display: flex; flex-direction: column; gap: 10px; padding: 14px;
  background: var(--gray-5); border: 1px solid; border-image: var(--grad) 1; box-shadow: 0 18px 50px rgba(0,0,0,.55);
  pointer-events: none; animation: fade .12s ease-out;
}
.pop[hidden] { display: none; }
.pdesc { margin: 0; color: var(--white-100); font-size: 13.5px; line-height: 1.5; }
.phint { margin: 0; font-size: 12px; color: var(--gray-1); border-top: 1px dashed var(--gray-3); padding-top: 8px; }

@media (max-width: 720px) {
  .head-actions { flex-direction: column-reverse; align-items: flex-end; }
  .pop { width: min(320px, calc(100% - 16px)); }
  .backdrop { padding: 0; }
  .sheet { max-height: 100vh; height: 100vh; }
  .track { flex-direction: column; overflow-x: hidden; overflow-y: auto; }
  .card { flex: 0 0 auto; }
  .connector { flex: 0 0 56px; }
  .connector .line { left: 50%; right: auto; top: 0; bottom: 8px; width: 2px; height: auto; transform: translateX(-1px); background-image: linear-gradient(var(--gray-3) 55%, transparent 0); background-size: 2px 7px; }
  .connector .arrow { right: auto; left: 50%; top: auto; bottom: 2px; transform: translateX(-50%) rotate(135deg); }
  .hint { display: none; }
}
@media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
`;
