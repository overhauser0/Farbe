// js/lib/pagenote-url.js
// Page Note とバックグラウンドバッジで共通利用する URL 正規化ヘルパー

export const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'si',
  'mc_cid',
  'mc_eid',
]);

export const UNSUPPORTED_PROTOCOLS = new Set([
  'chrome:',
  'chrome-extension:',
  'edge:',
  'about:',
  'devtools:',
  'view-source:',
]);

export function isSupportedNoteUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return !UNSUPPORTED_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function getNoteUrlVariants(url) {
  try {
    const urlObj = new URL(url);
    const legacyUrl = urlObj.origin + urlObj.pathname;

    const filteredParams = new URLSearchParams();
    for (const [key, value] of urlObj.searchParams.entries()) {
      const lowerKey = key.toLowerCase();
      if (lowerKey.startsWith('utm_') || TRACKING_PARAMS.has(lowerKey)) {
        continue;
      }
      filteredParams.append(key, value);
    }

    const queryString = filteredParams.toString();
    const canonicalUrl = queryString
      ? `${legacyUrl}?${queryString}`
      : legacyUrl;

    return { canonicalUrl, legacyUrl };
  } catch {
    return { canonicalUrl: url, legacyUrl: url };
  }
}

export function getNoteStorageKeys(url) {
  const { canonicalUrl, legacyUrl } = getNoteUrlVariants(url);
  const canonicalKey = `note_${canonicalUrl}`;
  const legacyKey = `note_${legacyUrl}`;
  const keysToFetch =
    canonicalKey === legacyKey ? [canonicalKey] : [canonicalKey, legacyKey];
  return {
    canonicalUrl,
    legacyUrl,
    canonicalKey,
    legacyKey,
    keysToFetch,
  };
}
