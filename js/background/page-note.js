// ==========================================
// Page Note Module (Background)
// ==========================================

import {
  getNoteStorageKeys,
  isSupportedNoteUrl,
} from '../lib/pagenote-url.js';
import { openSidePanelTab, toggleSidePanelTab } from './sidepanel-bridge.js';

const NOTE_BADGE_TEXT = 'N';
const NOTE_BADGE_BG = '#10b981';
const NOTE_BADGE_TEXT_COLOR = '#ffffff';
const DEFAULT_ACTION_TITLE = 'Farbe';
const NOTE_ACTION_TITLE = 'Farbe (このページにメモあり)';

const tabBadgeSeq = new Map();

function upsertContextMenu(id, properties) {
  chrome.contextMenus.update(id, properties, () => {
    if (chrome.runtime.lastError) {
      chrome.contextMenus.create({ id, ...properties }, () => {
        void chrome.runtime.lastError;
      });
    }
  });
}

async function applyTabBadge(tabId, hasNote) {
  try {
    await chrome.action.setBadgeText({
      tabId,
      text: hasNote ? NOTE_BADGE_TEXT : '',
    });
    if (hasNote) {
      await chrome.action.setBadgeBackgroundColor({
        tabId,
        color: NOTE_BADGE_BG,
      });
      if (typeof chrome.action.setBadgeTextColor === 'function') {
        await chrome.action.setBadgeTextColor({
          tabId,
          color: NOTE_BADGE_TEXT_COLOR,
        });
      }
    }
    await chrome.action.setTitle({
      tabId,
      title: hasNote ? NOTE_ACTION_TITLE : DEFAULT_ACTION_TITLE,
    });
  } catch {
    // タブが既に閉じられている場合は無視
  }
}

async function updateBadgeForTab(tab) {
  if (!tab || tab.id == null) return;
  const tabId = tab.id;
  const seq = (tabBadgeSeq.get(tabId) || 0) + 1;
  tabBadgeSeq.set(tabId, seq);

  if (!isSupportedNoteUrl(tab.url)) {
    await applyTabBadge(tabId, false);
    return;
  }

  try {
    const { keysToFetch } = getNoteStorageKeys(tab.url);
    const stored = await chrome.storage.local.get(keysToFetch);
    if (tabBadgeSeq.get(tabId) !== seq) return;

    const hasNote = keysToFetch.some(
      (key) => typeof stored[key] === 'string' && stored[key].trim() !== '',
    );
    await applyTabBadge(tabId, hasNote);
  } catch {
    // storage 取得失敗時は無視
  }
}

async function syncAllTabBadges() {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.map((tab) => updateBadgeForTab(tab)));
  } catch {
    // タブ取得失敗時は無視
  }
}

// タブの状態変化・切替に応じてメモ存在バッジを更新
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    void updateBadgeForTab(tab);
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    void updateBadgeForTab(tab);
  } catch {
    // タブが既に閉じられている場合は無視
  }
});

chrome.tabs.onCreated.addListener((tab) => {
  if (tab?.url) {
    void updateBadgeForTab(tab);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabBadgeSeq.delete(tabId);
});

// メモの保存・削除を検知して全タブのバッジを即時反映
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (Object.keys(changes).some((key) => key.startsWith('note_'))) {
    void syncAllTabBadges();
  }
});

// インストール・更新時に右クリックメニューを追加＆バッジ同期
chrome.runtime.onInstalled.addListener(() => {
  upsertContextMenu('open-page-note', {
    title: '📝 メモを書く',
    contexts: ['action'], // 拡張機能アイコンの右クリックメニューに表示
  });
  void syncAllTabBadges();
});

chrome.runtime.onStartup.addListener(() => {
  void syncAllTabBadges();
});

// Service Worker 起動時にもバッジを同期
void syncAllTabBadges();

// メニューがクリックされた時の処理
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'open-page-note' && tab?.windowId != null) {
    openSidePanelTab(tab.windowId, 'pane-pagenote');
  }
});

// ショートカットキーが押された時の処理（ウィンドウ別トグル・タブ切替対応）
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'open_page_note' && tab?.windowId != null) {
    toggleSidePanelTab(tab.windowId, 'pane-pagenote');
  }
});
