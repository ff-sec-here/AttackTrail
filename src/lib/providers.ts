import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { ATTACK_PATH_JSON_SCHEMA, AttackPathSchema, type AttackPath } from './schema';
import { JSON_SHAPE_HINT, SYSTEM_PROMPT, buildUserPrompt } from './prompt';
import { normalizeParents } from './graph';
import { keyFor, modelFor, type Settings } from './settings';
import type { PageExtract } from './types';

export class AnalysisError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
    /** The panel must reload before this can work. */
    readonly needsReload = false,
  ) {
    super(message);
    this.name = 'AnalysisError';
  }
}

export async function analyzePage(settings: Settings, page: PageExtract, signal: AbortSignal): Promise<AttackPath> {
  if (page.blocks.length === 0) {
    throw new AnalysisError('No article text found on this page.', 'Open the post itself rather than a listing page, then try again.');
  }
  const raw = await callProvider(settings, page, signal);
  return sanitize(raw, page);
}

async function callProvider(settings: Settings, page: PageExtract, signal: AbortSignal): Promise<AttackPath> {
  switch (settings.provider) {
    case 'anthropic':
      return callAnthropic(settings, page, signal);
    case 'claudecode':
      return callClaudeCode(settings, page, signal);
    case 'gemini':
      return callGemini(settings, page, signal);
    case 'openai':
      return callOpenAIResponses(settings, page, signal);
    case 'openrouter':
      return callOpenAICompatible('https://openrouter.ai/api/v1', settings, page, signal, true);
    case 'custom':
      return callOpenAICompatible(settings.customBaseUrl.replace(/\/+$/, ''), settings, page, signal, false);
  }
}

// ---------------------------------------------------------------- Anthropic

/** Current models that accept output_config.effort and the server-side refusal fallback. */
const CLAUDE_FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1', 'claude-opus-5']);
const CLAUDE_EFFORT_MODELS = new Set([...CLAUDE_FALLBACK_MODELS, 'claude-haiku-5-5']);

async function callAnthropic(settings: Settings, page: PageExtract, signal: AbortSignal): Promise<AttackPath> {
  const model = modelFor(settings);
  const client = new Anthropic({
    apiKey: keyFor(settings),
    // The key belongs to the user and lives only in their browser profile.
    dangerouslyAllowBrowser: true,
    maxRetries: 2,
  });

  const useFallback = CLAUDE_FALLBACK_MODELS.has(model);
  const useEffort = CLAUDE_EFFORT_MODELS.has(model);

  try {
    // create() rather than parse(): parse() throws on a truncated or refused
    // reply before we can read stop_reason, which hides the real cause.
    const message = await client.beta.messages.create(
      {
        model,
        max_tokens: 16000,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: buildUserPrompt(page) }],
        output_config: {
          format: betaZodOutputFormat(AttackPathSchema),
          ...(useEffort ? { effort: 'medium' as const } : {}),
        },
        // Security write-ups can trip safety classifiers; let the API route a
        // declined request to a suitable fallback model instead of failing.
        ...(useFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      },
      { signal },
    );

    if (message.stop_reason === 'refusal') {
      throw new AnalysisError(
        'Claude declined to analyze this article.',
        message.stop_details?.explanation ?? 'Try a different model in Settings.',
      );
    }
    if (message.stop_reason === 'max_tokens') {
      throw new AnalysisError('The response was cut off before it finished.', 'Try again, or lower the article limit in Settings.');
    }
    const text = message.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('');
    return parseModelJson(text);
  } catch (err) {
    if (err instanceof AnalysisError) throw err;
    if (err instanceof Anthropic.APIUserAbortError) throw new AnalysisError('Analysis cancelled.');
    if (err instanceof Anthropic.AuthenticationError) {
      throw new AnalysisError('Anthropic rejected the API key.', 'Check the key in Settings.');
    }
    if (err instanceof Anthropic.PermissionDeniedError) {
      throw new AnalysisError('This API key does not have access to that model.', `Model: ${model}`);
    }
    if (err instanceof Anthropic.NotFoundError) {
      throw new AnalysisError(`Model "${model}" was not found.`, 'Pick another model in Settings.');
    }
    if (err instanceof Anthropic.RateLimitError) {
      throw new AnalysisError('Rate limited by Anthropic.', 'Wait a minute and try again.');
    }
    if (err instanceof Anthropic.BadRequestError) {
      throw new AnalysisError(`Anthropic rejected the request: ${err.message}`);
    }
    if (err instanceof Anthropic.APIConnectionError) {
      throw new AnalysisError('Could not reach the Anthropic API.', 'Check your connection.');
    }
    if (err instanceof Anthropic.APIError) {
      throw new AnalysisError(`Anthropic API error ${err.status ?? ''}: ${err.message}`);
    }
    throw err;
  }
}

// ---------------------------------------------------------------- Claude Code (native host)

export const CLAUDE_CODE_HOST = 'com.attacktrail.claude_code';

interface HostReply {
  ok: boolean;
  error?: string;
  text?: string;
  model?: string;
  host?: string;
  claude?: string;
}

/**
 * Send one message to the local Claude Code bridge. Chrome starts the host
 * process for this port and it exits when the port disconnects, so nothing
 * runs unless this provider is in use. Aborting disconnects the port, which
 * stops the running `claude` process.
 */
export async function callClaudeCodeHost(message: Record<string, unknown>, signal?: AbortSignal): Promise<HostReply> {
  const allowed = await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
  if (!allowed) {
    throw new AnalysisError('AttackTrail needs permission to talk to Claude Code.', 'Open Settings, select Claude Code (local) and click Save.');
  }
  if (typeof chrome.runtime.connectNative !== 'function') {
    // Permission was granted after this page loaded; Chrome only exposes the
    // API to pages loaded afterwards.
    throw new AnalysisError('Permission granted. AttackTrail needs to reload to use it.', 'Close and reopen the side panel, or use the Reload panel button.', true);
  }
  return new Promise<HostReply>((resolve, reject) => {
    let settled = false;
    const port = chrome.runtime.connectNative(CLAUDE_CODE_HOST);
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      fn();
      try {
        port.disconnect();
      } catch {
        /* already closed */
      }
    };
    const onAbort = () => finish(() => reject(new AnalysisError('Analysis cancelled.')));
    signal?.addEventListener('abort', onAbort);
    port.onMessage.addListener((reply: HostReply) => finish(() => resolve(reply)));
    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message ?? 'The Claude Code bridge closed unexpectedly.';
      finish(() => reject(hostError(err)));
    });
    port.postMessage(message);
  });
}

function hostError(message: string): AnalysisError {
  if (/not found/i.test(message)) {
    return new AnalysisError('The Claude Code bridge is not installed.', 'Run tools/claude-code-bridge/install.sh <extension-id> on this computer, then restart Chrome.');
  }
  if (/forbidden/i.test(message)) {
    return new AnalysisError('The Claude Code bridge was installed for a different extension id.', 'Re-run install.sh with the id shown at chrome://extensions.');
  }
  return new AnalysisError('Could not reach the Claude Code bridge.', message);
}

async function callClaudeCode(settings: Settings, page: PageExtract, signal: AbortSignal): Promise<AttackPath> {
  const reply = await callClaudeCodeHost(
    {
      type: 'analyze',
      system: `${SYSTEM_PROMPT}\n\n${JSON_SHAPE_HINT}\n\nReply with the JSON object only, no prose and no code fences.`,
      prompt: buildUserPrompt(page),
      model: modelFor(settings),
    },
    signal,
  );
  if (!reply.ok) throw new AnalysisError('Claude Code returned an error.', reply.error);
  return parseModelJson(reply.text ?? '');
}

// ---------------------------------------------------------------- OpenAI-compatible

async function callOpenAICompatible(
  baseUrl: string,
  settings: Settings,
  page: PageExtract,
  signal: AbortSignal,
  strictSchema: boolean,
): Promise<AttackPath> {
  const key = keyFor(settings);
  const model = modelFor(settings);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (settings.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/attacktrail/attacktrail';
    headers['X-Title'] = 'AttackTrail';
  }

  const messages = [
    { role: 'system', content: `${SYSTEM_PROMPT}\n\n${JSON_SHAPE_HINT}` },
    { role: 'user', content: buildUserPrompt(page) },
  ];
  const schemaFormat = {
    type: 'json_schema',
    json_schema: { name: 'attack_path', strict: true, schema: ATTACK_PATH_JSON_SCHEMA },
  };

  const attempt = async (responseFormat: unknown) => {
    const body: Record<string, unknown> = { model, messages };
    if (responseFormat) body.response_format = responseFormat;
    return fetchJson(`${baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal });
  };

  let res = await attempt(strictSchema ? schemaFormat : { type: 'json_object' });
  // Some compatible servers reject response_format; retry once without it.
  if (res.status === 400 && !strictSchema) res = await attempt(null);
  if (!res.ok) throw providerHttpError(settings.provider, res.status, res.data, model);

  const choice = (res.data as { choices?: Array<{ message?: { content?: string; refusal?: string }; finish_reason?: string }> })
    .choices?.[0];
  if (choice?.message?.refusal) throw new AnalysisError('The model declined to analyze this article.', choice.message.refusal);
  if (choice?.finish_reason === 'length') {
    throw new AnalysisError('The response was cut off before it finished.', 'Lower the article limit in Settings or use a model with a larger output.');
  }
  return parseModelJson(choice?.message?.content ?? '');
}

// ---------------------------------------------------------------- OpenAI (Responses API)

interface ResponsesBody {
  status?: string;
  incomplete_details?: { reason?: string } | null;
  error?: { message?: string } | null;
  output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string; refusal?: string }> }>;
}

/** OpenAI's current models are documented on the Responses API, so use it rather than Chat Completions. */
async function callOpenAIResponses(settings: Settings, page: PageExtract, signal: AbortSignal): Promise<AttackPath> {
  const model = modelFor(settings);
  const res = await fetchJson('https://api.openai.com/v1/responses', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keyFor(settings)}` },
    body: JSON.stringify({
      model,
      instructions: SYSTEM_PROMPT,
      input: buildUserPrompt(page),
      text: { format: { type: 'json_schema', name: 'attack_path', strict: true, schema: ATTACK_PATH_JSON_SCHEMA } },
    }),
  });
  if (!res.ok) throw providerHttpError('openai', res.status, res.data, model);

  const data = res.data as ResponsesBody;
  if (data.status === 'incomplete') {
    throw new AnalysisError(
      'The response was cut off before it finished.',
      data.incomplete_details?.reason ? `Reason: ${data.incomplete_details.reason}` : 'Lower the article limit in Settings.',
    );
  }
  if (data.status === 'failed') throw new AnalysisError('OpenAI could not complete the request.', data.error?.message);
  const parts = (data.output ?? []).filter((o) => o.type === 'message').flatMap((o) => o.content ?? []);
  const refusal = parts.find((c) => c.type === 'refusal');
  if (refusal) throw new AnalysisError('The model declined to analyze this article.', refusal.refusal);
  return parseModelJson(parts.filter((c) => c.type === 'output_text').map((c) => c.text ?? '').join(''));
}

// ---------------------------------------------------------------- Gemini

async function callGemini(settings: Settings, page: PageExtract, signal: AbortSignal): Promise<AttackPath> {
  const model = modelFor(settings);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': keyFor(settings) },
    signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: `${SYSTEM_PROMPT}\n\n${JSON_SHAPE_HINT}` }] },
      contents: [{ role: 'user', parts: [{ text: buildUserPrompt(page) }] }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) throw providerHttpError('gemini', res.status, res.data, model);

  const data = res.data as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
    promptFeedback?: { blockReason?: string };
  };
  if (data.promptFeedback?.blockReason) {
    throw new AnalysisError('Gemini blocked this request.', `Reason: ${data.promptFeedback.blockReason}`);
  }
  const cand = data.candidates?.[0];
  if (cand?.finishReason === 'MAX_TOKENS') throw new AnalysisError('The response was cut off before it finished.');
  if (cand?.finishReason === 'SAFETY') throw new AnalysisError('Gemini declined to analyze this article (safety filter).');
  const text = cand?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  return parseModelJson(text);
}

// ---------------------------------------------------------------- helpers

async function fetchJson(url: string, init: RequestInit): Promise<{ ok: boolean; status: number; data: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new AnalysisError('Analysis cancelled.');
    throw new AnalysisError(`Could not reach ${new URL(url).host}.`, 'Check your connection or the endpoint URL in Settings.');
  }
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* keep raw text */
  }
  return { ok: res.ok, status: res.status, data };
}

function providerHttpError(provider: string, status: number, data: unknown, model: string): AnalysisError {
  const detail =
    (data as { error?: { message?: string } })?.error?.message ??
    (typeof data === 'string' ? data.slice(0, 200) : '');
  // Google answers a bad key with HTTP 400 + reason API_KEY_INVALID rather than 401.
  const reasons = ((data as { error?: { details?: Array<{ reason?: string }> } })?.error?.details ?? []).map((d) => d.reason);
  if (status === 401 || status === 403 || reasons.includes('API_KEY_INVALID')) {
    return new AnalysisError(`${provider} rejected the API key.`, detail || 'Check the key in Settings.');
  }
  if (status === 404) return new AnalysisError(`Model "${model}" or endpoint not found.`, detail);
  if (status === 429) return new AnalysisError(`Rate limited by ${provider}.`, detail || 'Wait a minute and try again.');
  return new AnalysisError(`${provider} returned HTTP ${status}.`, detail);
}

/** Parse JSON from a model reply, tolerating code fences or surrounding prose. */
export function parseModelJson(text: string): AttackPath {
  const trimmed = text.trim();
  const candidates = [trimmed];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) candidates.push(fenced[1]);
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));

  for (const c of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(c);
    } catch {
      continue;
    }
    const result = AttackPathSchema.safeParse(parsed);
    if (result.success) return result.data;
    const lenient = lenientParse(parsed);
    if (lenient) return lenient;
  }
  throw new AnalysisError('The model returned a response that did not match the expected format.', 'Try again or pick a stronger model.');
}

/** Accept slightly off-spec output from smaller models by filling defaults. */
function lenientParse(value: unknown): AttackPath | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.steps)) return null;
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  const fixed = {
    isAttackWriteup: v.isAttackWriteup !== false,
    title: str(v.title),
    target: str(v.target),
    summary: str(v.summary),
    severity: str(v.severity).toLowerCase(),
    steps: v.steps.map((s: Record<string, unknown>) => ({
      title: str(s?.title),
      subtitle: str(s?.subtitle),
      description: str(s?.description),
      category: str(s?.category).toLowerCase(),
      edgeLabel: str(s?.edgeLabel),
      critical: s?.critical === true,
      mitreId: str(s?.mitreId),
      mitreName: str(s?.mitreName),
      anchor: str(s?.anchor),
      parentIndex: Number.isInteger(s?.parentIndex) ? (s.parentIndex as number) : -2, // -2: unknown, normalised later
    })),
  };
  if (!['critical', 'high', 'medium', 'low', 'info'].includes(fixed.severity)) fixed.severity = 'medium';
  for (const s of fixed.steps) {
    if (!AttackPathSchema.shape.steps.element.shape.category.safeParse(s.category).success) s.category = 'vector';
  }
  const result = AttackPathSchema.safeParse(fixed);
  return result.success ? result.data : null;
}

/** Drop empty steps and anchors that do not exist on the page. */
function sanitize(path: AttackPath, page: PageExtract): AttackPath {
  const ids = new Set(page.blocks.map((b) => b.id));
  // Parents in the model's own numbering (invalid refs fall back to the previous step).
  const rawParents = normalizeParents(path.steps);
  const kept: number[] = [];
  path.steps.forEach((s, i) => {
    if (s.title.trim() && kept.length < 16) kept.push(i);
  });
  const newIndex = new Map(kept.map((orig, k) => [orig, k]));
  // A step whose parent was dropped hangs off its nearest kept ancestor.
  const keptParent = (orig: number): number => {
    let p = rawParents[orig];
    while (p !== -1 && !newIndex.has(p)) p = rawParents[p];
    return p === -1 ? -1 : (newIndex.get(p) as number);
  };
  const steps = kept.map((orig, i) => {
    const s = path.steps[orig];
    const parentIndex = i === 0 ? -1 : keptParent(orig);
    return {
      ...s,
      title: s.title.trim(),
      subtitle: s.subtitle.trim(),
      description: s.description.trim(),
      edgeLabel: parentIndex === -1 ? '' : s.edgeLabel.trim(),
      mitreId: s.mitreId.trim().toUpperCase(),
      mitreName: s.mitreId.trim() ? s.mitreName.trim() : '',
      anchor: ids.has(s.anchor.trim()) ? s.anchor.trim() : '',
      parentIndex,
    };
  });
  return { ...path, steps };
}
