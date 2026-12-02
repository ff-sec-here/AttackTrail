import type { AnalysisRecord } from './schema';

// Shared types for messages between the side panel and the content script.

export interface PageLink {
  text: string;
  href: string;
}

export interface PageBlock {
  /** Stable id assigned in document order, e.g. "b12". Also set as data-attacktrail-id on the element. */
  id: string;
  tag: string;
  text: string;
  links: PageLink[];
}

export interface PageHeading {
  id: string;
  level: number;
  text: string;
}

export interface PageExtract {
  url: string;
  title: string;
  siteName: string;
  blocks: PageBlock[];
  headings: PageHeading[];
  /** Characters of article text sent to the model. */
  totalChars: number;
  /** True when the article was longer than the configured limit and the tail was cut. */
  truncated: boolean;
  /** Characters in the full article before any limit. */
  fullChars: number;
}

export type ContentRequest =
  | { type: 'AT_PING' }
  | { type: 'AT_EXTRACT'; maxChars: number }
  | { type: 'AT_SCROLL'; id: string }
  | { type: 'AT_SET_PATH'; record: AnalysisRecord | null }
  | { type: 'AT_SHOW_OVERLAY' };

/** Sent by the content script when a single-page app changes URL without a reload. */
export interface UrlChangedMessage {
  type: 'AT_URL_CHANGED';
  url: string;
}

export interface SpyMessage {
  type: 'AT_SPY';
  url: string;
  /** Numeric part of the block id at the reading line (-1 above the article). */
  num: number;
}

export interface ActivatedMessage {
  type: 'AT_ACTIVATED';
  tabId: number;
}

export function blockNum(id: string): number {
  const n = Number.parseInt(id.slice(1), 10);
  return Number.isFinite(n) ? n : -1;
}
