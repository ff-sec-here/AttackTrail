export type ProviderId = 'anthropic' | 'claudecode' | 'openai' | 'gemini' | 'openrouter' | 'custom';

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  defaultModel: string;
  models: string[];
  keyUrl?: string;
  keyPlaceholder: string;
  keyRequired: boolean;
  /** No API key field: authentication happens outside the extension. */
  noKey?: boolean;
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    defaultModel: 'claude-opus-5-5',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    keyUrl: 'https://platform.claude.com/settings/keys',
    keyPlaceholder: 'sk-ant-…',
    keyRequired: true,
  },
  claudecode: {
    id: 'claudecode',
    label: 'Claude Code (local)',
    defaultModel: 'sonnet',
    models: ['sonnet', 'opus', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    keyPlaceholder: '',
    keyRequired: false,
    noKey: true,
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    // Verified 2026-11-30: gpt-5 / gpt-5-mini shut down 2026-12-11.
    defaultModel: 'gpt-6.2-astra',
    models: ['gpt-6.2-astra', 'gpt-6-luna', 'gpt-6.1-sol'],
    keyUrl: 'https://platform.openai.com/api-keys',
    keyPlaceholder: 'sk-…',
    keyRequired: true,
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    // Verified 2026-11-30: gemini-2.5-* are deprecated and reroute from 2026-12-01.
    defaultModel: 'gemini-3.8-flash',
    models: ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'],
    keyUrl: 'https://aistudio.google.com/app/apikey',
    keyPlaceholder: 'AIza…',
    keyRequired: true,
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultModel: 'anthropic/claude-sonnet-5.5',
    models: ['anthropic/claude-sonnet-5.5', 'anthropic/claude-opus-5.5', 'openai/gpt-6.2-astra', 'google/gemini-3.8-flash'],
    keyUrl: 'https://openrouter.ai/keys',
    keyPlaceholder: 'sk-or-…',
    keyRequired: true,
  },
  custom: {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    defaultModel: 'llama3.1',
    models: [],
    keyPlaceholder: 'optional',
    keyRequired: false,
  },
};

export interface Settings {
  provider: ProviderId;
  keys: Partial<Record<ProviderId, string>>;
  models: Partial<Record<ProviderId, string>>;
  customBaseUrl: string;
  /** Max characters of article text sent to the model. */
  maxChars: number;
  autoAnalyze: boolean;
  compact: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  provider: 'anthropic',
  keys: {},
  models: {},
  customBaseUrl: 'http://localhost:11434/v1',
  maxChars: 150_000,
  autoAnalyze: false,
  compact: false,
};

export async function loadSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings ?? {}) };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ settings });
}

export function modelFor(settings: Settings): string {
  return settings.models[settings.provider]?.trim() || PROVIDERS[settings.provider].defaultModel;
}

export function keyFor(settings: Settings): string {
  return settings.keys[settings.provider]?.trim() ?? '';
}

export function isConfigured(settings: Settings): boolean {
  const info = PROVIDERS[settings.provider];
  if (info.keyRequired && !keyFor(settings)) return false;
  if (settings.provider === 'custom' && !settings.customBaseUrl.trim()) return false;
  return true;
}
