import { z } from 'zod';

export const CATEGORY_IDS = [
  'asset',
  'entry',
  'vulnerability',
  'vector',
  'defense',
  'execution',
  'escalation',
  'credential',
  'lateral',
  'persistence',
  'exfiltration',
  'supplychain',
  'impact',
  'blast',
] as const;

export type CategoryId = (typeof CATEGORY_IDS)[number];

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const StepSchema = z.object({
  title: z.string().describe('Short node title, 2-5 words, e.g. "Prompt injection" or "/tmp debug pipes".'),
  subtitle: z
    .string()
    .describe('Very short technical detail shown in monospace, max ~4 words (e.g. "allow-users: *", "CVE-2024-3094"). Empty string if none.'),
  description: z.string().describe('1-2 plain sentences (max ~45 words) explaining what happens in this step and why it works.'),
  category: z.enum(CATEGORY_IDS),
  edgeLabel: z
    .string()
    .describe('1-3 word verb phrase linking the parent step (parentIndex) to this one, e.g. "escapes via", "reads", "publishes". Empty string for a root step.'),
  critical: z.boolean().describe('True only for the key vulnerabilities or turning points of the chain.'),
  mitreId: z.string().describe('MITRE ATT&CK technique id like "T1059" or "T1059.004" if one clearly applies, otherwise empty string.'),
  mitreName: z.string().describe('Name of the MITRE ATT&CK technique, or empty string.'),
  anchor: z.string().describe('Id of the article block (e.g. "b42") where this step is best explained.'),
  parentIndex: z
    .number()
    .int()
    .describe('0-based index of the earlier step that leads to this one (the edge parent→this is labelled edgeLabel). -1 for the first step / a root.'),
});

export const AttackPathSchema = z.object({
  isAttackWriteup: z.boolean().describe('False if the article does not describe an attack, exploit or vulnerability chain.'),
  title: z.string().describe('Short name for the attack, max ~10 words.'),
  target: z.string().describe('Affected product, system or organisation. Empty string if unknown.'),
  summary: z.string().describe('One or two sentence TL;DR of the whole chain.'),
  severity: z.enum(SEVERITIES),
  steps: z.array(StepSchema),
});

export type Step = z.infer<typeof StepSchema>;
export type AttackPath = z.infer<typeof AttackPathSchema>;

/**
 * Hand-written JSON Schema mirroring AttackPathSchema, for providers that take
 * JSON Schema directly (OpenAI-style strict structured outputs need every
 * property required and additionalProperties: false).
 */
export const ATTACK_PATH_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['isAttackWriteup', 'title', 'target', 'summary', 'severity', 'steps'],
  properties: {
    isAttackWriteup: { type: 'boolean' },
    title: { type: 'string' },
    target: { type: 'string' },
    summary: { type: 'string' },
    severity: { type: 'string', enum: [...SEVERITIES] },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'subtitle', 'description', 'category', 'edgeLabel', 'critical', 'mitreId', 'mitreName', 'anchor', 'parentIndex'],
        properties: {
          title: { type: 'string' },
          subtitle: { type: 'string' },
          description: { type: 'string' },
          category: { type: 'string', enum: [...CATEGORY_IDS] },
          edgeLabel: { type: 'string' },
          critical: { type: 'boolean' },
          mitreId: { type: 'string' },
          mitreName: { type: 'string' },
          anchor: { type: 'string' },
          parentIndex: { type: 'integer' },
        },
      },
    },
  },
} as const;

/** Result stored in the cache and exported. */
export interface AnalysisRecord {
  url: string;
  pageTitle: string;
  siteName: string;
  provider: string;
  model: string;
  createdAt: string;
  path: AttackPath;
}
