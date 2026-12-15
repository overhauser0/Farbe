// js/lib/diverse-csv-utils.js
// Diverse Observer の学習達成度 CSV 一括ダウンロード共通ヘルパー

export const DIVERSE_CSV_BASE_URL =
  'https://coaching.s-diverse.com/learning-achievements';

export const DIVERSE_CSV_HOST = 'coaching.s-diverse.com';

export const DEFAULT_DIVERSE_CSV_ORGS = [
  { name: '', code: 'A002007' },
  { name: '', code: 'A002001' },
  { name: '', code: 'A002011' },
  { name: '', code: 'A002101' },
];

export function cloneDefaultDiverseCsvOrgs() {
  return DEFAULT_DIVERSE_CSV_ORGS.map((org) => ({ ...org }));
}

/**
 * ストレージから取得した diverseCsvOrgs を正規化する。
 * 未設定（undefined）の場合はデフォルト4地区を返す。
 * 空配列が保存されている場合はそのまま空配列を返す。
 */
export function resolveDiverseCsvOrgs(rawOrgs) {
  if (!Array.isArray(rawOrgs)) {
    return cloneDefaultDiverseCsvOrgs();
  }

  const seenCodes = new Set();
  const normalized = [];

  for (const item of rawOrgs) {
    if (!item || typeof item !== 'object') continue;
    const code = typeof item.code === 'string' ? item.code.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!code || seenCodes.has(code)) continue;
    seenCodes.add(code);
    normalized.push({ name, code });
  }

  return normalized;
}

export function buildDiverseCsvUrl(orgCode) {
  const params = new URLSearchParams({
    organizationCode: String(orgCode || '').trim(),
    page: '1',
    sort: 'studentNumber',
    order: 'asc',
  });
  return `${DIVERSE_CSV_BASE_URL}?${params.toString()}`;
}

export function isDiverseCoachingUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.hostname === DIVERSE_CSV_HOST
    );
  } catch {
    return false;
  }
}

export function formatDiverseOrgLabel(org) {
  const code = String(org?.code || '').trim();
  const name = String(org?.name || '').trim();
  return name ? `${name} (${code})` : code;
}
