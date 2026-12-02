import { CATEGORIES, PALETTE, stepColor } from './categories';
import { normalizeParents } from './graph';
import { ICON_SVG } from './icons.generated';
import type { AnalysisRecord, Step } from './schema';

const C = {
  bg: '#16171e',
  panel: '#1c1e2c',
  panel2: '#252737',
  line: '#383c5c',
  text: '#e5e4de',
  text2: '#cccbc6',
  muted: '#989dbf',
  muted2: '#727799',
  blue: '#0d808e',
  purple: '#4e4c9f',
  red: '#dc3c38',
};
const SANS = '"Titillium Web", ui-sans-serif, system-ui, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, Menlo, monospace';

// ------------------------------------------------------------------ files

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'attack-path'
  );
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function toJson(record: AnalysisRecord): string {
  return JSON.stringify(
    {
      generator: 'AttackTrail',
      schemaVersion: 1,
      source: { url: record.url, title: record.pageTitle, site: record.siteName },
      generatedAt: record.createdAt,
      provider: record.provider,
      model: record.model,
      attackPath: record.path,
    },
    null,
    2,
  );
}

function mermaidText(text: string): string {
  return text.replace(/"/g, '#quot;').replace(/[<>]/g, (c) => (c === '<' ? '#lt;' : '#gt;')).replace(/\n/g, ' ');
}

export function toMermaid(record: AnalysisRecord): string {
  const { path } = record;
  const lines = ['flowchart TD'];
  lines.push(`  %% ${mermaidText(path.title)} (${record.url})`);
  path.steps.forEach((s, i) => {
    const cat = CATEGORIES[s.category].label.toUpperCase();
    const sub = s.subtitle ? `<br/><code>${mermaidText(s.subtitle)}</code>` : '';
    lines.push(`  s${i + 1}["<small>${cat}</small><br/><b>${mermaidText(s.title)}</b>${sub}"]:::${stepColor(s.category, s.critical)}`);
  });
  const parents = normalizeParents(path.steps);
  path.steps.forEach((s, i) => {
    if (parents[i] === -1) return;
    const label = s.edgeLabel ? `|${mermaidText(s.edgeLabel)}|` : '';
    lines.push(`  s${parents[i] + 1} -->${label} s${i + 1}`);
  });
  for (const [name, { fill }] of Object.entries(PALETTE)) {
    lines.push(`  classDef ${name} fill:#1c1e2c,stroke:${fill},color:#e5e4de,stroke-width:2px;`);
  }
  return lines.join('\n');
}

// ------------------------------------------------------------------ PNG

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, hgt: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, hgt, r);
}

function gradientStroke(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, hgt: number): CanvasGradient {
  const g = ctx.createLinearGradient(x, y, x + w, y + hgt);
  g.addColorStop(0, C.blue);
  g.addColorStop(1, C.purple);
  return g;
}

async function loadIcon(name: keyof typeof ICON_SVG, color: string): Promise<HTMLImageElement> {
  const svg = ICON_SVG[name].replace('fill="currentColor"', `fill="${color}"`);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  return img;
}

function drawDot(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, fill: string, dark: string): void {
  // Glossy "marble" dot: light ring, fill, inner dark crescent.
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r + 2.5, 0, Math.PI * 2);
  ctx.fillStyle = C.text;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = C.bg;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 2, 0, Math.PI * 2);
  ctx.fillStyle = dark;
  ctx.fill();
  ctx.clip();
  ctx.beginPath();
  ctx.arc(cx - r * 0.2, cy + r * 0.3, r - 2, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function drawDotGrid(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, hgt: number): void {
  ctx.save();
  ctx.fillStyle = C.panel2;
  for (let yy = y; yy < y + hgt; yy += 14) {
    for (let xx = x; xx < x + w; xx += 14) {
      const fade = 1 - (xx - x) / w;
      ctx.globalAlpha = Math.max(0, fade) * Math.max(0, 1 - (yy - y) / hgt);
      ctx.fillRect(xx, yy, 2.5, 2.5);
    }
  }
  ctx.restore();
}

interface StepLayout {
  step: Step;
  titleLines: string[];
  descLines: string[];
  height: number;
}

export async function toPng(record: AnalysisRecord): Promise<Blob> {
  await Promise.all([
    document.fonts.load(`700 20px "Titillium Web"`),
    document.fonts.load(`600 20px "Titillium Web"`),
    document.fonts.load(`400 20px "Titillium Web"`),
    document.fonts.load(`400 14px "JetBrains Mono"`),
  ]).catch(() => {});

  const { path } = record;
  const W = 1080;
  const PAD = 56;
  const RAIL_X = PAD + 22;
  const CARD_X = PAD + 64;
  const CARD_W = W - PAD - CARD_X;
  const INNER = CARD_W - 48;
  const GAP = 52;
  const scale = 2;

  const measure = document.createElement('canvas').getContext('2d')!;

  // Header layout.
  measure.font = `700 38px ${SANS}`;
  const titleLines = wrap(measure, path.title || record.pageTitle, W - PAD * 2);
  measure.font = `400 18px ${SANS}`;
  const summaryLines = wrap(measure, path.summary, W - PAD * 2);
  let y = PAD + 26 + titleLines.length * 46 + 14 + 26 + summaryLines.length * 27 + 40;
  const headerEnd = y;

  // Step layout.
  const layouts: StepLayout[] = path.steps.map((step) => {
    measure.font = `700 24px ${SANS}`;
    const tl = wrap(measure, step.title, INNER - 64);
    measure.font = `400 17px ${SANS}`;
    const dl = wrap(measure, step.description, INNER);
    let hgt = 24 + Math.max(48, 20 + tl.length * 30) + 12;
    if (step.subtitle) hgt += 38;
    hgt += dl.length * 26 + 8;
    if (step.critical || step.mitreId) hgt += 40;
    hgt += 16;
    return { step, titleLines: tl, descLines: dl, height: hgt };
  });
  const totalSteps = layouts.reduce((a, l) => a + l.height, 0) + Math.max(0, layouts.length - 1) * GAP;
  const H = headerEnd + totalSteps + 96;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.textBaseline = 'alphabetic';

  // Background + frame.
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);
  drawDotGrid(ctx, W - 380, 0, 380, 260);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = gradientStroke(ctx, 0, 0, W, H);
  ctx.strokeRect(16, 16, W - 32, H - 32);

  // Header.
  y = PAD + 22;
  ctx.font = `700 14px ${SANS}`;
  ctx.fillStyle = C.blue;
  ctx.letterSpacing = '3px';
  ctx.fillText('ATTACK PATH', PAD, y);
  ctx.letterSpacing = '0px';
  ctx.font = `600 14px ${SANS}`;
  ctx.fillStyle = C.muted2;
  ctx.fillText(`${path.steps.length} STEPS`, PAD + 132, y);
  y += 46;
  ctx.font = `700 38px ${SANS}`;
  ctx.fillStyle = C.text;
  for (const line of titleLines) {
    ctx.fillText(line, PAD, y);
    y += 46;
  }
  y -= 6;
  // Severity + target row.
  const sevColor = { critical: PALETTE.red, high: PALETTE.pink, medium: PALETTE.yellow, low: PALETTE.purple, info: PALETTE.grey }[path.severity];
  ctx.font = `700 13px ${SANS}`;
  const sevText = path.severity.toUpperCase();
  const sevW = ctx.measureText(sevText).width + 22;
  roundRect(ctx, PAD, y - 4, sevW, 26, 3);
  ctx.fillStyle = sevColor.dark;
  ctx.fill();
  ctx.fillStyle = C.text;
  ctx.fillText(sevText, PAD + 11, y + 14);
  if (path.target) {
    ctx.font = `400 15px ${MONO}`;
    ctx.fillStyle = C.muted;
    ctx.fillText(path.target, PAD + sevW + 14, y + 14);
  }
  y += 50;
  ctx.font = `400 18px ${SANS}`;
  ctx.fillStyle = C.text2;
  for (const line of summaryLines) {
    ctx.fillText(line, PAD, y);
    y += 27;
  }
  y = headerEnd;

  // Rail behind the dots.
  if (layouts.length > 1) {
    const firstDot = headerEnd + 44;
    const lastDot = headerEnd + totalSteps - layouts[layouts.length - 1].height + 44;
    ctx.save();
    ctx.strokeStyle = C.line;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.moveTo(RAIL_X, firstDot);
    ctx.lineTo(RAIL_X, lastDot);
    ctx.stroke();
    ctx.restore();
  }

  const icons = await Promise.all(layouts.map((l) => loadIcon(CATEGORIES[l.step.category].icon, '#ffffff')));
  const mono14 = `400 14px ${MONO}`;

  const parents = normalizeParents(path.steps);
  layouts.forEach((l, i) => {
    const { step } = l;
    const color = PALETTE[stepColor(step.category, step.critical)];
    const top = y;

    // Edge label in the gap above this card ("from NN · …" when it branches off an earlier step).
    const edgeText = [parents[i] !== i - 1 && parents[i] >= 0 ? `from ${String(parents[i] + 1).padStart(2, '0')}` : '', step.edgeLabel]
      .filter(Boolean)
      .join(' · ');
    if (i > 0 && edgeText) {
      ctx.font = `400 13px ${MONO}`;
      const tw = ctx.measureText(edgeText).width;
      const ly = top - GAP / 2 + 5;
      roundRect(ctx, RAIL_X + 16, ly - 15, tw + 18, 22, 3);
      ctx.fillStyle = C.bg;
      ctx.fill();
      ctx.strokeStyle = C.line;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = C.muted;
      ctx.fillText(edgeText, RAIL_X + 25, ly + 1);
    }

    drawDot(ctx, RAIL_X, top + 44, 12, color.fill, color.dark);

    // Card.
    roundRect(ctx, CARD_X, top, CARD_W, l.height, 4);
    ctx.fillStyle = C.panel;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = step.critical ? color.fill : gradientStroke(ctx, CARD_X, top, CARD_W, l.height);
    ctx.stroke();

    let cy = top + 24;
    const ix = CARD_X + 24;
    // Icon tile.
    roundRect(ctx, ix, cy, 48, 48, 4);
    ctx.fillStyle = color.dark;
    ctx.fill();
    roundRect(ctx, ix + 2, cy + 2, 44, 40, 3);
    ctx.fillStyle = color.fill;
    ctx.fill();
    ctx.drawImage(icons[i], ix + 12, cy + 10, 24, 24);

    // Step number + category.
    ctx.font = `700 12px ${SANS}`;
    ctx.letterSpacing = '2px';
    ctx.fillStyle = color.fill === PALETTE.grey.fill ? C.muted : color.fill;
    ctx.fillText(CATEGORIES[step.category].label.toUpperCase(), ix + 64, cy + 14);
    ctx.fillStyle = C.muted2;
    ctx.textAlign = 'right';
    ctx.fillText(String(i + 1).padStart(2, '0'), CARD_X + CARD_W - 24, cy + 14);
    ctx.textAlign = 'left';
    ctx.letterSpacing = '0px';
    ctx.font = `700 24px ${SANS}`;
    ctx.fillStyle = C.text;
    let ty = cy + 42;
    for (const line of l.titleLines) {
      ctx.fillText(line, ix + 64, ty);
      ty += 30;
    }
    cy += Math.max(48, 20 + l.titleLines.length * 30) + 12;

    if (step.subtitle) {
      ctx.font = mono14;
      const sw = Math.min(ctx.measureText(step.subtitle).width + 20, INNER);
      roundRect(ctx, ix, cy, sw, 28, 3);
      ctx.fillStyle = C.panel2;
      ctx.fill();
      ctx.fillStyle = C.text2;
      ctx.fillText(step.subtitle, ix + 10, cy + 19, INNER - 20);
      cy += 38;
    }

    ctx.font = `400 17px ${SANS}`;
    ctx.fillStyle = C.text2;
    cy += 18;
    for (const line of l.descLines) {
      ctx.fillText(line, ix, cy);
      cy += 26;
    }

    if (step.critical || step.mitreId) {
      cy += 4;
      let tx = ix;
      const pill = (text: string, bg: string, fg: string) => {
        ctx.font = `700 12px ${SANS}`;
        const pw = ctx.measureText(text).width + 20;
        roundRect(ctx, tx, cy, pw, 24, 3);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.fillStyle = fg;
        ctx.fillText(text, tx + 10, cy + 16);
        tx += pw + 8;
      };
      if (step.critical) pill('CRITICAL', PALETTE.red.dark, C.text);
      if (step.mitreId) pill(`ATT&CK ${step.mitreId}`, C.panel2, C.muted);
    }

    y += l.height + GAP;
  });

  // Footer.
  ctx.font = `400 13px ${SANS}`;
  ctx.fillStyle = C.muted2;
  const footer = `Generated with AttackTrail · ${record.url}`;
  ctx.fillText(footer.length > 140 ? `${footer.slice(0, 137)}…` : footer, PAD, H - 40);

  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'),
  );
}
