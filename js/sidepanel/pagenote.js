// js/sidepanel/pagenote.js
import {
  getNoteStorageKeys,
  isSupportedNoteUrl,
} from '../lib/pagenote-url.js';

export function initPageNote(initialWindowId = null) {
  const urlDisplay = document.getElementById('current-url');
  const noteArea = document.getElementById('note-area');
  const clearBtn = document.getElementById('note-clear-btn');
  const saveStatus = document.getElementById('save-status');
  const saveStatusText = document.getElementById('save-status-text');
  const noteIndicator = document.getElementById('indicator-pagenote');

  let currentWindowId = initialWindowId;
  let currentUrlKey = '';
  let saveTimeout = null;
  let statusTimeout = null;
  let pendingSave = null;
  let loadSequence = 0;

  function setNoteIndicator(hasNote) {
    if (!noteIndicator) return;
    noteIndicator.classList.toggle('is-visible', Boolean(hasNote));
  }

  function showSaveStatus(label) {
    clearTimeout(statusTimeout);
    if (saveStatusText) {
      saveStatusText.textContent = label;
    } else {
      saveStatus.textContent = label;
    }
    saveStatus.classList.add('show');
    statusTimeout = setTimeout(() => {
      saveStatus.classList.remove('show');
    }, 2000);
  }

  async function persistNote(key, value, notify = true) {
    if (!key) return;
    const isEmpty = value.trim() === '';
    try {
      if (isEmpty) {
        await chrome.storage.local.remove(key);
      } else {
        await chrome.storage.local.set({ [key]: value });
      }
      if (key === currentUrlKey) {
        setNoteIndicator(!isEmpty);
        if (notify) {
          showSaveStatus('Saved');
        }
      }
    } catch (error) {
      console.error('PageNote save error:', error);
    }
  }

  async function flushPendingSave(notify = false) {
    if (saveTimeout) {
      clearTimeout(saveTimeout);
      saveTimeout = null;
    }
    if (!pendingSave) return;

    const { key, value } = pendingSave;
    pendingSave = null;
    await persistNote(key, value, notify);
  }

  async function loadNoteForTab(tab) {
    // タブ切替前に未保存のメモを元のURLキーへ確実に保存する
    await flushPendingSave(false);

    const requestId = ++loadSequence;

    if (!tab || !isSupportedNoteUrl(tab.url)) {
      urlDisplay.textContent = 'メモ不可のページです';
      noteArea.value = '';
      noteArea.disabled = true;
      clearBtn.disabled = true;
      currentUrlKey = '';
      setNoteIndicator(false);
      return;
    }

    const { canonicalUrl, legacyUrl, canonicalKey, legacyKey, keysToFetch } =
      getNoteStorageKeys(tab.url);

    const result = await chrome.storage.local.get(keysToFetch);
    // 非同期取得中に別のタブへ切り替わっていたら破棄
    if (requestId !== loadSequence) return;

    let resolvedKey = canonicalKey;
    let resolvedUrl = canonicalUrl;
    let resolvedValue = '';

    if (typeof result[canonicalKey] === 'string' && result[canonicalKey] !== '') {
      resolvedKey = canonicalKey;
      resolvedUrl = canonicalUrl;
      resolvedValue = result[canonicalKey];
    } else if (
      legacyKey !== canonicalKey &&
      typeof result[legacyKey] === 'string' &&
      result[legacyKey] !== ''
    ) {
      // 既存のクエリなしキーで保存されたメモがあれば互換読み込みする
      resolvedKey = legacyKey;
      resolvedUrl = legacyUrl;
      resolvedValue = result[legacyKey];
    }

    currentUrlKey = resolvedKey;
    urlDisplay.textContent = resolvedUrl;
    noteArea.disabled = false;
    clearBtn.disabled = false;
    noteArea.value = resolvedValue;
    setNoteIndicator(resolvedValue.trim() !== '');
  }

  // 自動保存
  noteArea.addEventListener('input', () => {
    if (!currentUrlKey) return;
    const keySnapshot = currentUrlKey;
    const valueSnapshot = noteArea.value;
    pendingSave = { key: keySnapshot, value: valueSnapshot };
    setNoteIndicator(valueSnapshot.trim() !== '');

    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
      saveTimeout = null;
      if (
        pendingSave &&
        pendingSave.key === keySnapshot &&
        pendingSave.value === valueSnapshot
      ) {
        pendingSave = null;
      }
      persistNote(keySnapshot, valueSnapshot, true);
    }, 500);
  });

  // パネル終了・非表示時に未保存分をフラッシュ
  window.addEventListener('pagehide', () => {
    void flushPendingSave(false);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void flushPendingSave(false);
    }
  });

  // クリアボタン
  clearBtn.addEventListener('click', async () => {
    if (!currentUrlKey) return;
    clearTimeout(saveTimeout);
    saveTimeout = null;
    pendingSave = null;

    const keyToRemove = currentUrlKey;
    noteArea.value = '';
    setNoteIndicator(false);
    await chrome.storage.local.remove(keyToRemove);
    showSaveStatus('Cleared');
  });

  // 設定画面等での外部削除・更新を同期
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !currentUrlKey) return;
    if (currentUrlKey in changes) {
      const nextValue =
        typeof changes[currentUrlKey].newValue === 'string'
          ? changes[currentUrlKey].newValue
          : '';
      if (noteArea.value !== nextValue && !pendingSave) {
        noteArea.value = nextValue;
      }
      setNoteIndicator(nextValue.trim() !== '');
    }
  });

  // タブ遷移イベントの監視（同一ウィンドウのみ対象）
  chrome.tabs.onActivated.addListener(async (activeInfo) => {
    if (
      currentWindowId != null &&
      activeInfo.windowId !== currentWindowId
    ) {
      return;
    }
    try {
      const tab = await chrome.tabs.get(activeInfo.tabId);
      loadNoteForTab(tab);
    } catch {
      // タブが既に閉じられた場合は無視
    }
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (currentWindowId != null && tab.windowId !== currentWindowId) {
      return;
    }
    if (changeInfo.url && tab.active) {
      loadNoteForTab(tab);
    }
  });

  // 初回読み込み
  async function init() {
    if (currentWindowId == null) {
      try {
        const win = await chrome.windows.getCurrent();
        currentWindowId = win?.id ?? null;
      } catch {
        // ignore
      }
    }

    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (currentWindowId == null && tab?.windowId != null) {
      currentWindowId = tab.windowId;
    }
    loadNoteForTab(tab);
  }
  init();
}
