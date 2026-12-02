import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { analyzePage, AnalysisError } from '../../src/lib/providers';
import { DEFAULT_SETTINGS, type Settings } from '../../src/lib/settings';
import type { PageExtract } from '../../src/lib/types';

const page: PageExtract = {
  url: 'https://blog.example/post',
  title: 'A post',
  siteName: 'Example',
  blocks: [
    { id: 'b0', tag: 'h2', text: 'Entry', links: [] },
    { id: 'b1', tag: 'p', text: 'Attacker sends payload.', links: [] },
    { id: 'b2', tag: 'h2', text: 'Impact', links: [] },
  ],
  headings: [],
  totalChars: 40,
  fullChars: 40,
  truncated: false,
};

const step = (o: Record<string, unknown> = {}) => ({
  title: 'Step',
  subtitle: '',
  description: 'd',
  category: 'vector',
  edgeLabel: 'leads to',
  critical: false,
  mitreId: '',
  mitreName: '',
  anchor: 'b1',
  ...o,
});
const path = (steps = [step()]) => ({ isAttackWriteup: true, title: 'T', target: 'X', summary: 'S', severity: 'high', steps });

const settings = (o: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, keys: {}, models: {}, ...o });

interface Call {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}
let calls: Call[] = [];
let responder: (call: Call) => Response | Promise<Response>;
const realFetch = globalThis.fetch;

beforeEach(() => {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((v, k) => (headers[k] = v));
    const raw = init.body ?? (input instanceof Request ? await input.text() : undefined);
    const call = { url, init, headers, body: raw ? JSON.parse(String(raw)) : {} };
    calls.push(call);
    return responder(call);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const anthropicMessage = (text: string, extra: Record<string, unknown> = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
  ...extra,
});

const never = new AbortController().signal;

async function rejects(p: Promise<unknown>, re: RegExp): Promise<AnalysisError> {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof AnalysisError, `expected AnalysisError, got ${err}`);
    assert.match(err.message, re);
    return err;
  }
  assert.fail('expected rejection');
}

// ------------------------------------------------------------------ general

test('refuses to call a model when the page has no text', async () => {
  responder = () => assert.fail('should not fetch');
  await rejects(analyzePage(settings({ provider: 'openai', keys: { openai: 'k' } }), { ...page, blocks: [] }, never), /No article text/);
});

// ------------------------------------------------------------------ anthropic

test('anthropic: sends structured-output request with fallback and effort on Opus 5.5', async () => {
  responder = () => json(200, anthropicMessage(JSON.stringify(path())));
  const res = await analyzePage(settings({ provider: 'anthropic', keys: { anthropic: 'sk-ant-x' } }), page, never);
  assert.equal(res.steps.length, 1);
  const c = calls[0];
  assert.match(c.url, /api\.anthropic\.com\/v1\/messages/);
  assert.equal(c.body.model, 'claude-opus-5-5');
  assert.equal(c.body.fallbacks, 'default');
  assert.match(c.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  assert.equal(c.headers.authorization ?? c.headers['x-api-key'], c.headers.authorization ? 'Bearer sk-ant-x' : 'sk-ant-x');
  assert.equal(c.headers['anthropic-dangerous-direct-browser-access'], 'true');
  const oc = c.body.output_config as { effort?: string; format?: { type: string } };
  assert.equal(oc.effort, 'medium');
  assert.equal(oc.format?.type, 'json_schema');
  assert.match(String(c.body.system), /untrusted data/);
  assert.match(JSON.stringify(c.body.messages), /\[b1 p\] Attacker sends payload/);
});

test('anthropic: haiku gets effort but no fallback; unknown model ids get neither', async () => {
  responder = () => json(200, anthropicMessage(JSON.stringify(path())));
  await analyzePage(settings({ provider: 'anthropic', keys: { anthropic: 'k' }, models: { anthropic: 'claude-haiku-5-5' } }), page, never);
  assert.equal(calls[0].body.fallbacks, undefined);
  assert.equal((calls[0].body.output_config as { effort?: string }).effort, 'medium');
  await analyzePage(settings({ provider: 'anthropic', keys: { anthropic: 'k' }, models: { anthropic: 'claude-sonnet-4-6' } }), page, never);
  assert.equal(calls[1].body.fallbacks, undefined);
  assert.equal((calls[1].body.output_config as { effort?: string }).effort, undefined);
});

test('anthropic: invalid JSON in an end_turn reply is a format error, not a crash', async () => {
  responder = () => json(200, anthropicMessage('not json'));
  await rejects(analyzePage(settings({ provider: 'anthropic', keys: { anthropic: 'k' } }), page, never), /did not match/);
});

test('anthropic: maps refusal, max_tokens and auth/model errors to friendly messages', async () => {
  const s = settings({ provider: 'anthropic', keys: { anthropic: 'k' } });
  responder = () => json(200, anthropicMessage('', { stop_reason: 'refusal', content: [], stop_details: { type: 'refusal', category: 'cyber', explanation: 'nope' } }));
  const refusal = await rejects(analyzePage(s, page, never), /declined/);
  assert.equal(refusal.hint, 'nope');

  responder = () => json(200, anthropicMessage('{"isAttack', { stop_reason: 'max_tokens' }));
  await rejects(analyzePage(s, page, never), /cut off/);

  responder = () => json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
  await rejects(analyzePage(s, page, never), /rejected the API key/);

  responder = () => json(404, { type: 'error', error: { type: 'not_found_error', message: 'model' } });
  await rejects(analyzePage(s, page, never), /was not found/);

  responder = () => json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'bad thing' } });
  await rejects(analyzePage(s, page, never), /rejected the request/);
});

test('anthropic: cancelling aborts the request', async () => {
  const ac = new AbortController();
  responder = (c) =>
    new Promise((_, reject) => {
      const sig = c.init.signal as AbortSignal | undefined;
      sig?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      setTimeout(() => ac.abort(), 10);
    });
  await rejects(analyzePage(settings({ provider: 'anthropic', keys: { anthropic: 'k' } }), page, ac.signal), /cancelled/);
});

// ------------------------------------------------------------------ OpenAI-compatible

const responsesOk = (text: string) => ({ status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text }] }] });

test('openai: Responses API request with strict JSON schema, bearer auth, parses output_text', async () => {
  responder = () => json(200, responsesOk(JSON.stringify(path())));
  const res = await analyzePage(settings({ provider: 'openai', keys: { openai: 'sk-o' } }), page, never);
  assert.equal(res.title, 'T');
  const c = calls[0];
  assert.equal(c.url, 'https://api.openai.com/v1/responses');
  assert.equal(c.headers.authorization, 'Bearer sk-o');
  assert.equal(c.body.model, 'gpt-6.2-astra');
  assert.match(String(c.body.instructions), /untrusted data/);
  assert.match(String(c.body.input), /\[b1 p\] Attacker sends payload/);
  const fmt = (c.body.text as { format: { type: string; name: string; strict: boolean; schema: { additionalProperties: boolean } } }).format;
  assert.equal(fmt.type, 'json_schema');
  assert.equal(fmt.name, 'attack_path');
  assert.equal(fmt.strict, true);
  assert.equal(fmt.schema.additionalProperties, false);
});

test('openai: refusal, incomplete, failed and HTTP errors', async () => {
  const s = settings({ provider: 'openai', keys: { openai: 'k' } });
  responder = () => json(200, { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot' }] }] });
  const r = await rejects(analyzePage(s, page, never), /declined/);
  assert.equal(r.hint, 'I cannot');
  responder = () => json(200, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] });
  await rejects(analyzePage(s, page, never), /cut off/);
  responder = () => json(200, { status: 'failed', error: { message: 'server_error' }, output: [] });
  await rejects(analyzePage(s, page, never), /could not complete/);
  responder = () => json(200, responsesOk('not json'));
  await rejects(analyzePage(s, page, never), /did not match/);
  responder = () => json(401, { error: { message: 'Incorrect API key' } });
  const e = await rejects(analyzePage(s, page, never), /rejected the API key/);
  assert.equal(e.hint, 'Incorrect API key');
  responder = () => json(429, { error: { message: 'slow down' } });
  await rejects(analyzePage(s, page, never), /Rate limited/);
  responder = () => json(500, 'boom');
  await rejects(analyzePage(s, page, never), /HTTP 500/);
});

test('openrouter: chat completions with strict schema; refusal and truncation', async () => {
  const s = settings({ provider: 'openrouter', keys: { openrouter: 'k' } });
  responder = () => json(200, { choices: [{ message: { content: null, refusal: 'I cannot' } }] });
  await rejects(analyzePage(s, page, never), /declined/);
  responder = () => json(200, { choices: [{ message: { content: '{' }, finish_reason: 'length' }] });
  await rejects(analyzePage(s, page, never), /cut off/);
  responder = () => json(200, { choices: [{ message: { content: JSON.stringify(path()) } }] });
  await analyzePage(s, page, never);
  const rf = calls.at(-1)!.body.response_format as { type: string; json_schema: { strict: boolean } };
  assert.equal(rf.type, 'json_schema');
  assert.equal(rf.json_schema.strict, true);
  assert.equal(calls.at(-1)!.body.model, 'anthropic/claude-sonnet-5.5');
});

test('openrouter: uses its endpoint and attribution headers', async () => {
  responder = () => json(200, { choices: [{ message: { content: JSON.stringify(path()) } }] });
  await analyzePage(settings({ provider: 'openrouter', keys: { openrouter: 'sk-or' } }), page, never);
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(calls[0].headers['x-title'], 'AttackTrail');
});

test('custom: no key means no Authorization header; retries without response_format on 400', async () => {
  responder = (c) =>
    c.body.response_format ? json(400, { error: { message: 'response_format unsupported' } }) : json(200, { choices: [{ message: { content: '```json\n' + JSON.stringify(path()) + '\n```' } }] });
  const res = await analyzePage(settings({ provider: 'custom', customBaseUrl: 'http://localhost:11434/v1/' }), page, never);
  assert.equal(res.steps.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(calls[1].body.response_format, undefined);
});

test('custom: unreachable endpoint gives a clear error', async () => {
  responder = () => {
    throw new TypeError('Failed to fetch');
  };
  await rejects(analyzePage(settings({ provider: 'custom', customBaseUrl: 'http://localhost:9/v1' }), page, never), /Could not reach localhost:9/);
});

// ------------------------------------------------------------------ gemini

test('gemini: key in header (not URL), JSON mime type, parses parts', async () => {
  responder = () => json(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(path()) }] }, finishReason: 'STOP' }] });
  const res = await analyzePage(settings({ provider: 'gemini', keys: { gemini: 'AIza' } }), page, never);
  assert.equal(res.steps.length, 1);
  assert.match(calls[0].url, /models\/gemini-3\.8-flash:generateContent$/);
  assert.equal(calls[0].headers['x-goog-api-key'], 'AIza');
  assert.ok(!calls[0].url.includes('AIza'), 'key must not be in the URL');
  assert.equal((calls[0].body.generationConfig as { responseMimeType: string }).responseMimeType, 'application/json');
});

test('gemini: invalid key (HTTP 400 + API_KEY_INVALID, as the live API returns) reads as a rejected key', async () => {
  responder = () =>
    json(400, {
      error: {
        code: 400,
        message: 'API key not valid. Please pass a valid API key.',
        status: 'INVALID_ARGUMENT',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }],
      },
    });
  const e = await rejects(analyzePage(settings({ provider: 'gemini', keys: { gemini: 'bad' } }), page, never), /rejected the API key/);
  assert.match(e.hint ?? '', /API key not valid/);
  responder = () => json(400, { error: { code: 400, message: 'Invalid JSON payload', status: 'INVALID_ARGUMENT' } });
  await rejects(analyzePage(settings({ provider: 'gemini', keys: { gemini: 'k' } }), page, never), /HTTP 400/);
});

test('gemini: blocked prompt and safety stop', async () => {
  const s = settings({ provider: 'gemini', keys: { gemini: 'k' } });
  responder = () => json(200, { promptFeedback: { blockReason: 'SAFETY' } });
  await rejects(analyzePage(s, page, never), /blocked/);
  responder = () => json(200, { candidates: [{ finishReason: 'SAFETY' }] });
  await rejects(analyzePage(s, page, never), /safety/);
});

// ------------------------------------------------------------------ sanitize

test('sanitize: drops unknown anchors and empty steps, clears first edge, normalises MITRE', async () => {
  const steps = [
    step({ edgeLabel: 'should be cleared', anchor: 'b0', mitreId: ' t1059.004 ', mitreName: 'Unix Shell' }),
    step({ title: '   ' }),
    step({ anchor: 'b999', mitreId: '', mitreName: 'orphan name' }),
    step({ anchor: ' b2 ', title: '  Impact  ' }),
  ];
  responder = () => json(200, responsesOk(JSON.stringify(path(steps))));
  const res = await analyzePage(settings({ provider: 'openai', keys: { openai: 'k' } }), page, never);
  assert.equal(res.steps.length, 3);
  assert.equal(res.steps[0].edgeLabel, '');
  assert.equal(res.steps[0].mitreId, 'T1059.004');
  assert.equal(res.steps[1].anchor, '');
  assert.equal(res.steps[1].mitreName, '');
  assert.equal(res.steps[2].anchor, 'b2');
  assert.equal(res.steps[2].title, 'Impact');
});

test('sanitize: keeps branches and re-points children of dropped steps to the nearest kept ancestor', async () => {
  const steps = [
    step({ title: 'root', parentIndex: -1, edgeLabel: 'x' }),
    step({ title: 'injection', parentIndex: 0 }),
    step({ title: '   ', parentIndex: 1 }), // dropped (empty title)
    step({ title: 'guardrails', parentIndex: 1, edgeLabel: 'slips past' }),
    step({ title: 'sandbox', parentIndex: 2, edgeLabel: 'runs in' }), // parent was dropped → injection
    step({ title: 'forward ref', parentIndex: 99 }), // invalid → previous step
  ];
  responder = () => json(200, responsesOk(JSON.stringify(path(steps))));
  const res = await analyzePage(settings({ provider: 'openai', keys: { openai: 'k' } }), page, never);
  assert.deepEqual(res.steps.map((s) => s.title), ['root', 'injection', 'guardrails', 'sandbox', 'forward ref']);
  assert.deepEqual(res.steps.map((s) => s.parentIndex), [-1, 0, 1, 1, 3]);
  assert.equal(res.steps[0].edgeLabel, '', 'root has no incoming edge label');
});

test('sanitize: missing parentIndex from sloppy models becomes a chain', async () => {
  responder = () => json(200, responsesOk(JSON.stringify({ severity: 'high', steps: [{ title: 'a' }, { title: 'b' }, { title: 'c' }] })));
  const res = await analyzePage(settings({ provider: 'openai', keys: { openai: 'k' } }), page, never);
  assert.deepEqual(res.steps.map((s) => s.parentIndex), [-1, 0, 1]);
});

test('sanitize: caps the chain at 16 steps', async () => {
  responder = () => json(200, responsesOk(JSON.stringify(path(Array.from({ length: 30 }, () => step())))));
  const res = await analyzePage(settings({ provider: 'openai', keys: { openai: 'k' } }), page, never);
  assert.equal(res.steps.length, 16);
});

// ------------------------------------------------------------------ claude code

test('claude code: asks for permission when nativeMessaging is not granted', async () => {
  await rejects(analyzePage(settings({ provider: 'claudecode' }), page, never), /needs permission/);
});

test('claude code: asks for a panel reload when the API appeared after load', async () => {
  const c = (globalThis as unknown as { chrome: { __test: { permissions: Set<string> } } }).chrome;
  c.__test.permissions.add('nativeMessaging');
  try {
    const err = await rejects(analyzePage(settings({ provider: 'claudecode' }), page, never), /reload/);
    assert.equal(err.needsReload, true);
  } finally {
    c.__test.permissions.delete('nativeMessaging');
  }
});
