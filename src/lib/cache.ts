import type { AnalysisRecord } from './schema';

const KEY = 'analysisCache';
const MAX_ENTRIES = 50;

type Cache = Record<string, AnalysisRecord>;

export function cacheKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
}

async function readAll(): Promise<Cache> {
  const data = await chrome.storage.local.get(KEY);
  return (data[KEY] as Cache | undefined) ?? {};
}

export async function getCached(url: string): Promise<AnalysisRecord | null> {
  const all = await readAll();
  return all[cacheKey(url)] ?? null;
}

export async function putCached(record: AnalysisRecord): Promise<void> {
  const all = await readAll();
  all[cacheKey(record.url)] = record;
  const entries = Object.entries(all).sort((a, b) => b[1].createdAt.localeCompare(a[1].createdAt));
  await chrome.storage.local.set({ [KEY]: Object.fromEntries(entries.slice(0, MAX_ENTRIES)) });
}

export async function clearCache(): Promise<number> {
  const n = Object.keys(await readAll()).length;
  await chrome.storage.local.remove(KEY);
  return n;
}
