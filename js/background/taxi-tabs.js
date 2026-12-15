// ==========================================
// Taxi Tabs Module
// ==========================================

import {
  TAB_GROUP_COLORS,
  appendPatternToUrls,
  getPatterns,
  matchPattern,
  normalizeUrlForDedupe,
} from '../lib/taxitabs-utils.js';
import { openSidePanelTab } from './sidepanel-bridge.js';
import { isDiverseCsvManagedTab } from './diverse-observer.js';

function upsertContextMenu(id, properties) {
  chrome.contextMenus.update(id, properties, () => {
    if (chrome.runtime.lastError) {
      chrome.contextMenus.create({ id, ...properties }, () => {
        void chrome.runtime.lastError;
      });
    }
  });
}

function findMatchingGroup(groups, rule, usedGroupIds = new Set()) {
  const exactMatch = groups.find(
    (g) =>
      !usedGroupIds.has(g.id) &&
      g.title === rule.title &&
      g.color === rule.color,
  );
  if (exactMatch) return exactMatch;

  if (rule.title) {
    return (
      groups.find((g) => !usedGroupIds.has(g.id) && g.title === rule.title) ||
      null
    );
  }
  return null;
}

const sortingWindows = new Set();
const pendingSortWindows = new Set();
const dedupingTabIds = new Set();

async function isManagedGroup(groupId, windowId, tabRules) {
  if (groupId === chrome.tabGroups.TAB_GROUP_ID_NONE || groupId == null) {
    return false;
  }
  try {
    const group = await chrome.tabGroups.get(groupId);
    if (!group || group.windowId !== windowId) return false;
    return tabRules.some(
      (rule) =>
        (rule.title && group.title === rule.title) ||
        (group.title === rule.title && group.color === rule.color),
    );
  } catch {
    return false;
  }
}

function isExcludedFromDedupe(url, excludePatterns) {
  return excludePatterns.some((pattern) => matchPattern(url, pattern));
}

async function tryDeduplicateTab(tab, { dedupeAllWindows, dedupeExcludeUrls }) {
  if (!tab || tab.id == null || !tab.url) return false;
  if (dedupingTabIds.has(tab.id) || isDiverseCsvManagedTab(tab.id)) {
    return true;
  }

  const normalizedTarget = normalizeUrlForDedupe(tab.url);
  if (!normalizedTarget) return false;

  const excludePatterns = getPatterns(dedupeExcludeUrls);
  if (isExcludedFromDedupe(tab.url, excludePatterns)) return false;

  const queryOptions = dedupeAllWindows ? {} : { windowId: tab.windowId };
  const candidateTabs = await chrome.tabs.query(queryOptions);

  const duplicates = candidateTabs.filter((other) => {
    if (other.id === tab.id || other.id == null) return false;
    if (dedupingTabIds.has(other.id) || isDiverseCsvManagedTab(other.id)) {
      return false;
    }
    // ピン留めされたタブを非ピン留めタブのために閉じない
    if (tab.pinned && !other.pinned) return false;
    if (!other.url || isExcludedFromDedupe(other.url, excludePatterns)) {
      return false;
    }
    return normalizeUrlForDedupe(other.url) === normalizedTarget;
  });

  if (duplicates.length === 0) return false;

  // ピン留め優先、次に同一ウィンドウ優先、最後に古い（IDが小さい）タブを優先
  duplicates.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aSameWin = a.windowId === tab.windowId;
    const bSameWin = b.windowId === tab.windowId;
    if (aSameWin !== bSameWin) return aSameWin ? -1 : 1;
    return a.id - b.id;
  });

  const existingTab = duplicates[0];
  dedupingTabIds.add(tab.id);
  try {
    if (tab.active) {
      await chrome.tabs.update(existingTab.id, { active: true });
      if (existingTab.windowId !== tab.windowId) {
        await chrome.windows.update(existingTab.windowId, { focused: true });
      }
    }
    await chrome.tabs.remove(tab.id);
    return true;
  } catch {
    return false;
  } finally {
    setTimeout(() => dedupingTabIds.delete(tab.id), 1000);
  }
}

async function dedupeOpenTabs(targetWindowId = null) {
  const { dedupeAllWindows, dedupeExcludeUrls } =
    await chrome.storage.local.get(['dedupeAllWindows', 'dedupeExcludeUrls']);

  let windowId = targetWindowId;
  if (!dedupeAllWindows && windowId == null) {
    const win = await chrome.windows.getLastFocused();
    windowId = win?.id ?? null;
  }

  const queryOptions = dedupeAllWindows
    ? {}
    : windowId != null
      ? { windowId }
      : { currentWindow: true };
  const tabs = await chrome.tabs.query(queryOptions);
  const excludePatterns = getPatterns(dedupeExcludeUrls);

  const seenByUrl = new Map();
  const tabsToClose = [];

  // ピン留め -> アクティブ -> ウィンドウ/インデックス順で残す優先度を決定
  const prioritized = [...tabs].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.windowId !== b.windowId) return a.windowId - b.windowId;
    return a.index - b.index;
  });

  for (const tab of prioritized) {
    if (tab.id == null || !tab.url) continue;
    if (isDiverseCsvManagedTab(tab.id)) continue;
    if (isExcludedFromDedupe(tab.url, excludePatterns)) continue;

    const normalized = normalizeUrlForDedupe(tab.url);
    if (!normalized) continue;

    if (seenByUrl.has(normalized)) {
      if (!tab.pinned) {
        tabsToClose.push(tab.id);
      }
    } else {
      seenByUrl.set(normalized, tab);
    }
  }

  if (tabsToClose.length > 0) {
    tabsToClose.forEach((id) => dedupingTabIds.add(id));
    try {
      await chrome.tabs.remove(tabsToClose);
    } finally {
      setTimeout(() => {
        tabsToClose.forEach((id) => dedupingTabIds.delete(id));
      }, 1000);
    }
  }

  return { success: true, closedCount: tabsToClose.length };
}

async function addTaxiRule(payload) {
  const { type, pattern, tabId, windowId } = payload || {};
  const trimmedPattern = String(pattern || '').trim();
  if (!trimmedPattern) {
    return { success: false, error: 'URLパターンを入力してください' };
  }

  const stored = await chrome.storage.local.get([
    'tabRules',
    'pinRules',
    'blockRules',
    'autoSort',
  ]);

  if (type === 'group') {
    const tabRules = Array.isArray(stored.tabRules) ? [...stored.tabRules] : [];
    const ruleIndex =
      typeof payload.ruleIndex === 'number' ? payload.ruleIndex : -1;

    let targetRule;
    let message;
    if (ruleIndex >= 0 && ruleIndex < tabRules.length) {
      const current = tabRules[ruleIndex];
      const { urls, added } = appendPatternToUrls(current.urls, trimmedPattern);
      targetRule = { ...current, urls };
      tabRules[ruleIndex] = targetRule;
      message = added
        ? `「${current.title || 'グループ'}」にルールを追加しました`
        : `このパターンは既に「${current.title || 'グループ'}」に登録されています`;
    } else {
      const title = String(payload.title || '').trim() || '新規グループ';
      const color = TAB_GROUP_COLORS.includes(payload.color)
        ? payload.color
        : 'blue';
      targetRule = { title, color, urls: trimmedPattern };
      tabRules.push(targetRule);
      message = `新規グループ「${title}」を作成しました`;
    }

    await chrome.storage.local.set({ tabRules });

    if (windowId != null) {
      if (stored.autoSort) {
        await sortAndGroupTabs(windowId);
      } else if (tabId != null) {
        try {
          const tab = await chrome.tabs.get(tabId);
          if (tab && !tab.pinned && matchPattern(tab.url, trimmedPattern)) {
            const allGroups = await chrome.tabGroups.query({ windowId });
            const existingGroup = findMatchingGroup(allGroups, targetRule);
            if (existingGroup) {
              if (tab.groupId !== existingGroup.id) {
                await chrome.tabs.group({
                  tabIds: tabId,
                  groupId: existingGroup.id,
                });
              }
            } else {
              const newGroupId = await chrome.tabs.group({ tabIds: tabId });
              await chrome.tabGroups.update(newGroupId, {
                color: targetRule.color,
                title: targetRule.title,
              });
            }
          }
        } catch {
          // 既にタブが閉じられた等の場合は無視
        }
      }
    }

    return { success: true, message };
  }

  if (type === 'pin') {
    const pinRules = Array.isArray(stored.pinRules) ? [...stored.pinRules] : [];
    const ruleIndex =
      typeof payload.ruleIndex === 'number' ? payload.ruleIndex : -1;

    let message;
    if (ruleIndex >= 0 && ruleIndex < pinRules.length) {
      const current = pinRules[ruleIndex];
      const { urls, added } = appendPatternToUrls(current.urls, trimmedPattern);
      pinRules[ruleIndex] = { ...current, urls };
      message = added
        ? `Auto Pin「${current.memo || `ルール ${ruleIndex + 1}`}」に追加しました`
        : 'このパターンは既に Auto Pin に登録されています';
    } else {
      const memo = String(payload.memo || '').trim();
      pinRules.push({ memo, urls: trimmedPattern });
      message = 'Auto Pin ルールを追加しました';
    }

    await chrome.storage.local.set({ pinRules });

    if (tabId != null) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab && !tab.pinned && matchPattern(tab.url, trimmedPattern)) {
          await chrome.tabs.update(tabId, { pinned: true });
        }
      } catch {
        // タブが存在しない場合は無視
      }
    }

    return { success: true, message };
  }

  if (type === 'kill') {
    const blockRules = Array.isArray(stored.blockRules)
      ? [...stored.blockRules]
      : [];
    const openerUrl = String(payload.openerUrl || '').trim();
    const alreadyExists = blockRules.some(
      (rule) =>
        (rule.openerUrl || '').trim() === openerUrl &&
        (rule.targetUrl || '').trim() === trimmedPattern,
    );

    if (!alreadyExists) {
      blockRules.push({ openerUrl, targetUrl: trimmedPattern });
      await chrome.storage.local.set({ blockRules });
    }

    if (payload.closeNow && tabId != null) {
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        // 既に閉じられている場合は無視
      }
    }

    return {
      success: true,
      message: alreadyExists
        ? 'この Tab Kill ルールは既に登録されています'
        : 'Tab Kill ルールを追加しました',
    };
  }

  return { success: false, error: '未対応のルール種別です' };
}

// タブの更新検知（クローズ・重複統合・ピン留め・ソート処理）
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (isDiverseCsvManagedTab(tabId)) return;
  if (!changeInfo.url && !(changeInfo.status === 'complete' && tab.url)) {
    return;
  }
  if (!tab.url) return;

  const result = await chrome.storage.local.get([
    'tabRules',
    'blockRules',
    'pinRules',
    'autoSort',
    'preventDuplicateTabs',
    'dedupeAllWindows',
    'dedupeExcludeUrls',
  ]);
  const tabRules = result.tabRules || [];
  const blockRules = result.blockRules || [];
  const pinRules = result.pinRules || [];
  const autoSort = result.autoSort || false;
  const preventDuplicateTabs = result.preventDuplicateTabs || false;

  // 1. 自動クローズ処理
  for (const rule of blockRules) {
    if (!rule.targetUrl) continue;
    if (matchPattern(tab.url, rule.targetUrl)) {
      if (rule.openerUrl) {
        if (!tab.openerTabId) continue;
        try {
          const openerTab = await chrome.tabs.get(tab.openerTabId);
          if (!matchPattern(openerTab.url, rule.openerUrl)) continue;
        } catch {
          continue;
        }
      }
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        // タブが既に閉じられている場合は無視
      }
      return;
    }
  }

  // 2. 重複タブ自動統合
  if (preventDuplicateTabs) {
    const deduplicated = await tryDeduplicateTab(tab, {
      dedupeAllWindows: Boolean(result.dedupeAllWindows),
      dedupeExcludeUrls: result.dedupeExcludeUrls || '',
    });
    if (deduplicated) return;
  }

  // 3. Auto Pin処理
  let shouldPin = false;
  for (const rule of pinRules) {
    if (
      getPatterns(rule.urls).some((pattern) => matchPattern(tab.url, pattern))
    ) {
      shouldPin = true;
      break;
    }
  }

  if (shouldPin && !tab.pinned) {
    try {
      await chrome.tabs.update(tabId, { pinned: true });
    } catch {
      return;
    }
  }

  // 4. 共通のルールマッチ判定（重複を排除）
  let matchedRule = null;
  for (const rule of tabRules) {
    if (
      getPatterns(rule.urls).some((pattern) => matchPattern(tab.url, pattern))
    ) {
      matchedRule = rule;
      break;
    }
  }

  // 5. グループ化・ソート処理
  const windowId = tab.windowId;
  if (autoSort) {
    if (sortingWindows.has(windowId)) {
      pendingSortWindows.add(windowId);
      return;
    }
    // autoSortが有効な場合（ルール管理グループに属する非該当タブのみ解除）
    if (
      !matchedRule &&
      tab.openerTabId &&
      (await isManagedGroup(tab.groupId, windowId, tabRules))
    ) {
      try {
        await chrome.tabs.ungroup(tabId);
      } catch {}
    }
    await sortAndGroupTabs(windowId);
  } else {
    // autoSortが無効で、かつピン留め対象のタブはここで終了
    if (shouldPin || tab.pinned) return;
    if (sortingWindows.has(windowId)) return;

    sortingWindows.add(windowId);
    try {
      if (matchedRule) {
        const allGroups = await chrome.tabGroups.query({ windowId });
        const existingGroup = findMatchingGroup(allGroups, matchedRule);
        let groupId;
        if (existingGroup) {
          groupId = existingGroup.id;
          if (tab.groupId !== groupId) {
            await chrome.tabs.group({ tabIds: tabId, groupId });
          }
        } else {
          groupId = await chrome.tabs.group({ tabIds: tabId });
          await chrome.tabGroups.update(groupId, {
            color: matchedRule.color,
            title: matchedRule.title,
          });
        }
      } else if (
        tab.openerTabId &&
        (await isManagedGroup(tab.groupId, windowId, tabRules))
      ) {
        // TaxiTabs管理グループから開かれた非該当タブのみグループ解除＆末尾へ移動
        try {
          await chrome.tabs.ungroup(tabId);
        } catch {}
        try {
          await chrome.tabs.move(tabId, { index: -1 });
        } catch {}
      }
    } catch (error) {
      console.error('TaxiTabs update error:', error);
    } finally {
      sortingWindows.delete(windowId);
    }
  }
});

// 設定画面・サイドパネルからのメッセージ受取
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'sortTabs') {
    sortAndGroupTabs(request.windowId ?? null)
      .then(() => sendResponse({ success: true }))
      .catch((err) => {
        console.error('Sort Error:', err);
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }

  if (request.action === 'dedupeTabs') {
    dedupeOpenTabs(request.windowId ?? null)
      .then((res) => sendResponse(res))
      .catch((err) => {
        console.error('Dedupe Error:', err);
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }

  if (request.action === 'addTaxiRule') {
    addTaxiRule(request.payload)
      .then((res) => sendResponse(res))
      .catch((err) => {
        console.error('Add Taxi Rule Error:', err);
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }

  return false;
});

// メインのソートロジック
async function sortAndGroupTabs(targetWindowId = null) {
  let windowId = targetWindowId;
  if (windowId == null) {
    const win = await chrome.windows.getLastFocused();
    if (!win) return;
    windowId = win.id;
  }

  if (sortingWindows.has(windowId)) {
    pendingSortWindows.add(windowId);
    return;
  }
  sortingWindows.add(windowId);

  try {
    const tabs = await chrome.tabs.query({ windowId });
    const result = await chrome.storage.local.get(['tabRules']);
    const tabRules = result.tabRules || [];

    const unpinnedTabs = tabs.filter((t) => !t.pinned);
    if (unpinnedTabs.length === 0) return;

    // 各ルールのURL文字列をループ外で一度だけ配列化（パース）しておく
    const parsedRules = tabRules.map((rule) => ({
      ...rule,
      patterns: getPatterns(rule.urls),
    }));

    const getRank = (tab) => {
      for (let g = 0; g < parsedRules.length; g++) {
        const rule = parsedRules[g];
        for (let p = 0; p < rule.patterns.length; p++) {
          if (matchPattern(tab.url, rule.patterns[p])) {
            return {
              groupIdx: g,
              patternIdx: p,
              originalIdx: tab.index,
              rule,
            };
          }
        }
      }
      return {
        groupIdx: 9999,
        patternIdx: 9999,
        originalIdx: tab.index,
        rule: null,
      };
    };

    const rankedTabs = unpinnedTabs.map((tab) => ({
      id: tab.id,
      groupId: tab.groupId,
      rank: getRank(tab),
    }));

    rankedTabs.sort((a, b) => {
      if (a.rank.groupIdx !== b.rank.groupIdx)
        return a.rank.groupIdx - b.rank.groupIdx;
      if (a.rank.patternIdx !== b.rank.patternIdx)
        return a.rank.patternIdx - b.rank.patternIdx;
      return a.rank.originalIdx - b.rank.originalIdx;
    });

    const allGroupsBefore = await chrome.tabGroups.query({ windowId });
    const managedGroupIds = new Set(
      allGroupsBefore
        .filter((g) =>
          tabRules.some(
            (r) =>
              (r.title && g.title === r.title) ||
              (g.title === r.title && g.color === r.color),
          ),
        )
        .map((g) => g.id),
    );

    const ruleGroupIds = new Map();
    const usedGroupIds = new Set();

    for (let g = 0; g < tabRules.length; g++) {
      const rule = tabRules[g];
      const ruleTabs = rankedTabs.filter((t) => t.rank.groupIdx === g);

      if (ruleTabs.length > 0) {
        const currentGroups = await chrome.tabGroups.query({ windowId });
        const existingGroup = findMatchingGroup(
          currentGroups,
          rule,
          usedGroupIds,
        );
        let targetGroupId;
        let firstTabAlreadyGrouped = false;

        if (existingGroup) {
          targetGroupId = existingGroup.id;
        } else {
          targetGroupId = await chrome.tabs.group({ tabIds: ruleTabs[0].id });
          firstTabAlreadyGrouped = true;
          await chrome.tabGroups.update(targetGroupId, {
            color: rule.color,
            title: rule.title,
          });
        }

        usedGroupIds.add(targetGroupId);
        managedGroupIds.add(targetGroupId);
        ruleGroupIds.set(g, targetGroupId);

        const tabsToGroup = ruleTabs
          .filter(
            (t, idx) =>
              !(firstTabAlreadyGrouped && idx === 0) &&
              t.groupId !== targetGroupId,
          )
          .map((t) => t.id);

        if (tabsToGroup.length > 0) {
          await chrome.tabs.group({
            tabIds: tabsToGroup,
            groupId: targetGroupId,
          });
        }
      }
    }

    const unmatchedTabs = rankedTabs.filter((t) => t.rank.groupIdx === 9999);
    // ルール管理下のグループに誤って属している非該当タブのみ解除（手動グループは保護）
    const tabsToUngroup = unmatchedTabs
      .filter((t) => managedGroupIds.has(t.groupId))
      .map((t) => t.id);
    if (tabsToUngroup.length > 0) {
      try {
        await chrome.tabs.ungroup(tabsToUngroup);
      } catch {}
    }

    const freshTabs = await chrome.tabs.query({ windowId });
    const freshUnpinned = freshTabs.filter((t) => !t.pinned);

    let isPerfectOrder = true;
    if (freshUnpinned.length === rankedTabs.length) {
      for (let i = 0; i < freshUnpinned.length; i++) {
        if (freshUnpinned[i].id !== rankedTabs[i].id) {
          isPerfectOrder = false;
          break;
        }
      }
    } else {
      isPerfectOrder = false;
    }

    if (!isPerfectOrder) {
      let currentIndex = freshTabs.length - freshUnpinned.length;

      for (let g = 0; g < tabRules.length; g++) {
        const ruleTabs = rankedTabs.filter((t) => t.rank.groupIdx === g);
        const groupId = ruleGroupIds.get(g);
        if (ruleTabs.length > 0 && groupId != null) {
          try {
            await chrome.tabGroups.move(groupId, { index: currentIndex });
          } catch {}
          for (let i = 0; i < ruleTabs.length; i++) {
            try {
              await chrome.tabs.move(ruleTabs[i].id, {
                index: currentIndex + i,
              });
            } catch {}
          }
          currentIndex += ruleTabs.length;
        }
      }

      const freshTabMap = new Map(freshTabs.map((t) => [t.id, t]));
      const ungroupedUnmatchedIds = unmatchedTabs
        .filter((t) => {
          const current = freshTabMap.get(t.id);
          return (
            current && current.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE
          );
        })
        .map((t) => t.id);

      if (ungroupedUnmatchedIds.length > 0) {
        try {
          await chrome.tabs.move(ungroupedUnmatchedIds, { index: -1 });
        } catch {}
      }
    }
  } finally {
    sortingWindows.delete(windowId);
    if (pendingSortWindows.has(windowId)) {
      pendingSortWindows.delete(windowId);
      void sortAndGroupTabs(windowId);
    }
  }
}

// コンテキストメニュー（右クリック）の設定を安全に登録
chrome.runtime.onInstalled.addListener(() => {
  upsertContextMenu('closeAllAndNewTab', {
    title: '🗑️ タブをすべて閉じる',
    contexts: ['action'],
  });
  upsertContextMenu('sort-tabs', {
    title: '🗃️ タブを整理・並び替え',
    contexts: ['action'],
  });
  upsertContextMenu('dedupe-tabs', {
    title: '🧹 重複タブを整理',
    contexts: ['action'],
  });
  upsertContextMenu('add-taxi-rule', {
    title: '➕ 現在のタブをルールに追加',
    contexts: ['action'],
  });
});

// クリック処理
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'closeAllAndNewTab') {
    handleCloseAllAndNewTab(tab?.windowId ?? null);
  }
  if (info.menuItemId === 'sort-tabs') {
    sortAndGroupTabs(tab?.windowId ?? null);
  }
  if (info.menuItemId === 'dedupe-tabs') {
    void dedupeOpenTabs(tab?.windowId ?? null);
  }
  if (info.menuItemId === 'add-taxi-rule' && tab?.windowId != null) {
    openSidePanelTab(tab.windowId, 'pane-taxitabs');
  }
});

async function handleCloseAllAndNewTab(targetWindowId = null) {
  const { closeAllIncludePinned } = await chrome.storage.local.get(
    'closeAllIncludePinned',
  );

  let windowId = targetWindowId;
  if (windowId == null) {
    const win = await chrome.windows.getLastFocused();
    windowId = win?.id ?? null;
  }

  const queryOptions = windowId != null ? { windowId } : { currentWindow: true };
  const existingTabs = await chrome.tabs.query(queryOptions);
  const createOptions = windowId != null ? { windowId } : {};
  const newTab = await chrome.tabs.create(createOptions);

  const tabsToClose = existingTabs
    .filter(
      (t) =>
        t.id !== newTab.id && (closeAllIncludePinned ? true : !t.pinned),
    )
    .map((t) => t.id);

  if (tabsToClose.length > 0) {
    await chrome.tabs.remove(tabsToClose);
  }
}
