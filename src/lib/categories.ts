import type { CategoryId } from './schema';
import type { IconName } from './icons.generated';

export type ColorName = 'red' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink' | 'grey';

/** Illustration palette (fill + dark shade), matching the reference blog's dark theme. */
export const PALETTE: Record<ColorName, { fill: string; dark: string }> = {
  red: { fill: '#dc3c38', dark: '#a52323' },
  yellow: { fill: '#eaab3b', dark: '#c17f16' },
  green: { fill: '#38a87f', dark: '#10754e' },
  blue: { fill: '#0d808e', dark: '#0e616b' },
  purple: { fill: '#4e4c9f', dark: '#2d2c69' },
  pink: { fill: '#f07f71', dark: '#ae5b51' },
  grey: { fill: '#4b5079', dark: '#303248' },
};

export interface CategoryMeta {
  label: string;
  icon: IconName;
  color: ColorName;
  /** One-line definition given to the model. */
  hint: string;
}

export const CATEGORIES: Record<CategoryId, CategoryMeta> = {
  asset: { label: 'System / Component', icon: 'gear', color: 'pink', hint: 'the vulnerable system, service, workflow or component where the chain starts' },
  entry: { label: 'Entry Point', icon: 'door-open', color: 'yellow', hint: 'attacker-controlled input or initial access (issue, request, file, email)' },
  vulnerability: { label: 'Vulnerability', icon: 'bug', color: 'red', hint: 'a specific bug or misconfiguration being exploited' },
  vector: { label: 'Attack Vector', icon: 'seal-warning', color: 'red', hint: 'the exploitation technique itself (injection, deserialization, SSRF…)' },
  defense: { label: 'Bypassed Defense', icon: 'shield-slash', color: 'grey', hint: 'a security control, sandbox or guardrail that is bypassed' },
  execution: { label: 'Code Execution', icon: 'terminal-window', color: 'blue', hint: 'running code or commands on a system' },
  escalation: { label: 'Privilege Escalation', icon: 'arrow-fat-lines-up', color: 'purple', hint: 'gaining higher privileges or escaping isolation' },
  credential: { label: 'Secret', icon: 'key', color: 'yellow', hint: 'tokens, keys, passwords or session material obtained' },
  lateral: { label: 'Lateral Movement', icon: 'arrows-left-right', color: 'blue', hint: 'pivoting to another host, account, process or environment' },
  persistence: { label: 'Persistence', icon: 'anchor', color: 'purple', hint: 'keeping access (backdoor, cache poisoning, implant)' },
  exfiltration: { label: 'Data Access', icon: 'database', color: 'pink', hint: 'reading or exfiltrating sensitive data' },
  supplychain: { label: 'Supply Chain', icon: 'package', color: 'green', hint: 'compromising a package, build, release or dependency' },
  impact: { label: 'Impact', icon: 'crosshair', color: 'red', hint: 'the final objective achieved (takeover, RCE on users, fraud)' },
  blast: { label: 'Blast Radius', icon: 'users-three', color: 'grey', hint: 'who is ultimately affected and how widely' },
};

export function stepColor(category: CategoryId, critical: boolean): ColorName {
  return critical ? 'red' : CATEGORIES[category].color;
}

const MITRE_RE = /^T\d{4}(?:\.\d{3})?$/;

export function mitreUrl(id: string): string | null {
  const clean = id.trim().toUpperCase();
  if (!MITRE_RE.test(clean)) return null;
  return `https://attack.mitre.org/techniques/${clean.replace('.', '/')}/`;
}
