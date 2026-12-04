// js/lib/taxitabs-utils.js
// Taxi Tabs のパターン判定・URL正規化・パターン生成の共通ヘルパー

import { TRACKING_PARAMS } from './pagenote-url.js';

export const TAB_GROUP_COLORS = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
];

export function matchPattern(url, pattern) {
  if (!url || !pattern) return false;
  const regexString = pattern
    .split('*')
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  const regex = new RegExp('^' + regexString + '$');
  return regex.test(url);
}

export function getPatterns(urlsStr) {
  return String(urlsStr || '')
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function appendPatternToUrls(urlsStr, pattern) {
  const trimmed = String(pattern || '').trim();
  if (!trimmed) return { urls: String(urlsStr || ''), added: false };
  const existing = getPatterns(urlsStr);
  if (existing.includes(trimmed)) {
    return { urls: existing.join('\n'), added: false };
  }
  return { urls: [...existing, trimmed].join('\n'), added: true };
}

export function isHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeUrlForDedupe(rawUrl) {
  if (!isHttpUrl(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const filteredParams = new URLSearchParams();
    for (const [key, value] of parsed.searchParams.entries()) {
      const lowerKey = key.toLowerCase();
      if (lowerKey.startsWith('utm_') || TRACKING_PARAMS.has(lowerKey)) {
        continue;
      }
      filteredParams.append(key, value);
    }
    const query = filteredParams.toString();
    const hash = parsed.hash === '#' ? '' : parsed.hash;
    return `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ''}${hash}`;
  } catch {
    return null;
  }
}

export function buildUrlPatternCandidates(rawUrl) {
  if (!isHttpUrl(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.host;
    const domainPattern = `*://${host}/*`;

    // パス前方一致（先頭セグメント単位: 例 /coach/A002007 -> *://host/coach/*）
    const segments = parsed.pathname.split('/').filter(Boolean);
    let pathPattern = null;
    if (segments.length >= 2) {
      pathPattern = `*://${host}/${segments.slice(0, -1).join('/')}/*`;
    } else if (segments.length === 1) {
      pathPattern = `*://${host}/${segments[0]}*`;
    }

    // このURLのみ（トラッキングパラメータを除去したクリーンURL）
    const cleanExact = normalizeUrlForDedupe(rawUrl) || parsed.href;

    return {
      host: parsed.hostname,
      domain: domainPattern,
      path: pathPattern,
      exact: cleanExact,
    };
  } catch {
    return null;
  }
}
