// ==========================================
// Diverse Observer Module
// ==========================================

import {
  DIVERSE_CSV_HOST,
  buildDiverseCsvUrl,
  formatDiverseOrgLabel,
  isDiverseCoachingUrl,
  resolveDiverseCsvOrgs,
} from '../lib/diverse-csv-utils.js';

const NOTIFICATION_URL_PREFIX = 'notif_url_';
const CSV_EXPORTER_SCRIPT = 'js/content/diverse-csv-exporter.js';
const CSV_EXPORT_MENU_ID = 'diverse-csv-export';

// CSV一括出力のために自動操作中のタブID（Taxi Tabs の自動整理・重複統合対象から除外する）
const managedCsvTabIds = new Set();

export function isDiverseCsvManagedTab(tabId) {
  return tabId != null && managedCsvTabIds.has(tabId);
}

function upsertContextMenu(id, properties) {
  chrome.contextMenus.update(id, properties, () => {
    if (chrome.runtime.lastError) {
      chrome.contextMenus.create({ id, ...properties }, () => {
        void chrome.runtime.lastError;
      });
    }
  });
}

function isSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

// MV3 Service Worker の休眠・再起動に対応するためトップレベルで1回だけ登録
chrome.notifications.onClicked.addListener(async (clickedNotificationId) => {
  const storageKey = `${NOTIFICATION_URL_PREFIX}${clickedNotificationId}`;
  try {
    const stored = await chrome.storage.session.get(storageKey);
    const targetUrl = stored[storageKey];
    await chrome.storage.session.remove(storageKey);

    if (isSafeHttpUrl(targetUrl)) {
      const tabs = await chrome.tabs.query({ url: targetUrl });
      if (tabs.length > 0) {
        await chrome.tabs.update(tabs[0].id, { active: true });
        await chrome.windows.update(tabs[0].windowId, { focused: true });
      } else {
        await chrome.tabs.create({ url: targetUrl });
      }
    }
  } catch (error) {
    console.error('通知クリック処理エラー:', error);
  } finally {
    chrome.notifications.clear(clickedNotificationId);
  }
});

chrome.notifications.onClosed.addListener((closedNotificationId) => {
  chrome.storage.session
    .remove(`${NOTIFICATION_URL_PREFIX}${closedNotificationId}`)
    .catch(() => {});
});

class NotificationManager {
  async handleNotification(data, settingsOverride = null) {
    const savedSettings = await this.getSettings();
    const settings = settingsOverride
      ? { ...savedSettings, ...settingsOverride }
      : savedSettings;

    await this.sendBrowserNotification(data);

    let lineSent = false;
    let lineError = null;

    if (settings.lineEnabled) {
      if (!settings.lineAccessToken || !settings.lineUserId) {
        lineError = 'LINE アクセストークンとユーザーIDを入力してください';
      } else {
        try {
          await this.sendLineNotification(data, settings);
          lineSent = true;
        } catch (error) {
          lineError = error?.message || 'LINE通知の送信に失敗しました';
          console.error('LINE通知送信エラー:', error);
        }
      }
    }

    return {
      success: lineError === null,
      lineSent,
      error: lineError,
    };
  }

  async sendBrowserNotification(data) {
    const notificationId = `lms_evaluation_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    if (isSafeHttpUrl(data.url)) {
      await chrome.storage.session
        .set({ [`${NOTIFICATION_URL_PREFIX}${notificationId}`]: data.url })
        .catch(() => {});
    }

    await chrome.notifications.create(notificationId, {
      type: 'basic',
      iconUrl: '/icon.png',
      title: data.title || 'Farbe 通知',
      message: data.message || '',
      contextMessage: data.url || '',
      priority: 2,
    });

    setTimeout(() => {
      chrome.notifications.clear(notificationId);
      chrome.storage.session
        .remove(`${NOTIFICATION_URL_PREFIX}${notificationId}`)
        .catch(() => {});
    }, 10000);
  }

  async sendLineNotification(data, settings) {
    const response = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.lineAccessToken}`,
      },
      body: JSON.stringify({
        to: settings.lineUserId,
        messages: [
          {
            type: 'text',
            text: `🔔 ${data.title}\n\n${data.message}\n\n📍 ${data.url}`,
          },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`LINE API Error (HTTP ${response.status})`);
    }
    console.log('LINE通知送信成功');
  }

  async getSettings() {
    return chrome.storage.local.get({
      lineEnabled: false,
      lineAccessToken: '',
      lineUserId: '',
    });
  }
}

const notificationManager = new NotificationManager();

// ==========================================
// 学習達成度 CSV 一括ダウンロード
// ==========================================

let csvExportState = {
  isRunning: false,
  total: 0,
  completed: 0,
  currentIndex: -1,
  currentCode: null,
  items: [],
  summary: '',
  error: null,
  sessionExpired: false,
  finishedAt: null,
};

function cloneCsvExportState() {
  return {
    ...csvExportState,
    items: csvExportState.items.map((item) => ({ ...item })),
  };
}

function broadcastCsvExportState() {
  chrome.runtime
    .sendMessage({
      type: 'DIVERSE_CSV_PROGRESS',
      state: cloneCsvExportState(),
    })
    .catch(() => {
      // サイドパネルが開いていない場合は無視
    });
}

function formatCsvExportError(err) {
  const raw = String(err?.message || err || 'EXPORT_FAILED');
  if (raw.includes('SESSION_EXPIRED')) {
    return 'セッション切れ（再ログインが必要）';
  }
  if (raw.includes('TIMEOUT')) {
    return 'データ読み込みがタイムアウトしました';
  }
  if (raw.includes('TAB_CLOSED')) {
    return '処理中にタブが閉じられました';
  }
  return raw;
}

function waitTabComplete(tabId, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    };

    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const timer = setTimeout(() => {
      fail(new Error('ページ読み込みがタイムアウトしました'));
    }, timeoutMs);

    function onUpdated(updatedTabId, info, updatedTab) {
      if (updatedTabId !== tabId || info.status !== 'complete') return;
      // 初期タブ (about:blank / chrome://newtab) の完了イベントを無視する
      const url = updatedTab?.url || '';
      if (!/^https?:\/\//.test(url)) return;
      done();
    }

    function onRemoved(removedTabId) {
      if (removedTabId === tabId) {
        fail(new Error('TAB_CLOSED'));
      }
    }

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

// ボタン押下後、ダウンロード開始を検知して少し余裕を見てから次へ進む
function waitDownloadStartedAfter(
  clickAction,
  fallbackWaitMs = 8000,
  settleMs = 1500,
) {
  return new Promise((resolve, reject) => {
    let finished = false;
    let settleTimer = null;

    const cleanup = () => {
      chrome.downloads.onCreated.removeListener(onCreated);
      clearTimeout(fallbackTimer);
      if (settleTimer) clearTimeout(settleTimer);
    };

    const done = (payload) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(payload);
    };

    const fail = (err) => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(err);
    };

    const onCreated = (item) => {
      if (settleTimer) return;
      const url = item?.url || '';
      const finalUrl = item?.finalUrl || '';
      const referrer = item?.referrer || '';
      if (
        url.includes(DIVERSE_CSV_HOST) ||
        finalUrl.includes(DIVERSE_CSV_HOST) ||
        referrer.includes(DIVERSE_CSV_HOST)
      ) {
        settleTimer = setTimeout(
          () => done({ downloadDetected: true }),
          settleMs,
        );
      }
    };

    const fallbackTimer = setTimeout(() => {
      // Blob/別ドメイン配信などで onCreated が捕捉できない場合も、数秒待って進行する
      done({ downloadDetected: false });
    }, fallbackWaitMs);

    chrome.downloads.onCreated.addListener(onCreated);

    Promise.resolve()
      .then(() => clickAction())
      .catch((err) => fail(err));
  });
}

async function processOrgInTab(tabId, waitLoadPromise) {
  await waitLoadPromise;

  await chrome.scripting.executeScript({
    target: { tabId },
    files: [CSV_EXPORTER_SCRIPT],
  });

  return waitDownloadStartedAfter(async () => {
    const res = await chrome.tabs.sendMessage(tabId, {
      type: 'DIVERSE_EXPORT_CSV',
    });
    if (!res?.ok) {
      throw new Error(res?.reason || 'EXPORT_FAILED');
    }
  });
}

async function focusTabSafely(tabId) {
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab?.windowId != null) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
  } catch {
    // すでに閉じられている場合は無視
  }
}

async function closeTabSafely(tabId) {
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // すでに閉じられている場合は無視
  }
}

async function resolveActiveTab(windowId = null) {
  try {
    const query =
      windowId != null
        ? { active: true, windowId }
        : { active: true, lastFocusedWindow: true };
    const tabs = await chrome.tabs.query(query);
    return tabs?.[0] || null;
  } catch {
    return null;
  }
}

let isStartingCsvExport = false;

function initCsvExportState(orgs) {
  csvExportState = {
    isRunning: true,
    total: orgs.length,
    completed: 0,
    currentIndex: 0,
    currentCode: orgs[0].code,
    items: orgs.map((org) => ({
      name: org.name,
      code: org.code,
      status: 'pending',
      error: null,
    })),
    summary: '',
    error: null,
    sessionExpired: false,
    finishedAt: null,
  };
  broadcastCsvExportState();
}

async function executeDiverseCsvExport(
  orgs,
  { windowId = null, notifyOnFinish = false } = {},
) {
  const activeTab = await resolveActiveTab(windowId);
  const targetWindowId = windowId ?? activeTab?.windowId ?? null;
  const reuseActiveTabForFirst = Boolean(
    activeTab?.id != null && isDiverseCoachingUrl(activeTab.url),
  );

  let successCount = 0;
  let errorCount = 0;

  try {
    for (let i = 0; i < orgs.length; i++) {
      const org = orgs[i];
      const targetUrl = buildDiverseCsvUrl(org.code);
      const useExistingActive = i === 0 && reuseActiveTabForFirst;

      csvExportState.currentIndex = i;
      csvExportState.currentCode = org.code;
      csvExportState.items[i].status = 'running';
      csvExportState.items[i].error = null;
      broadcastCsvExportState();

      let tabId = null;
      let shouldCloseTab = false;

      try {
        let waitLoadPromise;

        if (useExistingActive) {
          tabId = activeTab.id;
          shouldCloseTab = false;
          managedCsvTabIds.add(tabId);
          waitLoadPromise = waitTabComplete(tabId);
          if (activeTab.url === targetUrl) {
            await chrome.tabs.reload(tabId);
          } else {
            await chrome.tabs.update(tabId, { url: targetUrl });
          }
        } else {
          const createOptions = {
            url: 'about:blank',
            active: false,
          };
          if (targetWindowId != null) {
            createOptions.windowId = targetWindowId;
          }
          const createdTab = await chrome.tabs.create(createOptions);
          tabId = createdTab.id;
          shouldCloseTab = true;
          managedCsvTabIds.add(tabId);
          waitLoadPromise = waitTabComplete(tabId);
          await chrome.tabs.update(tabId, { url: targetUrl });
        }

        await processOrgInTab(tabId, waitLoadPromise);

        csvExportState.items[i].status = 'done';
        successCount++;
        csvExportState.completed = successCount;

        if (shouldCloseTab && tabId != null) {
          await closeTabSafely(tabId);
        }
      } catch (err) {
        const errMessage = String(err?.message || '');
        const isSessionErr = errMessage.includes('SESSION_EXPIRED');
        console.warn(`[${formatDiverseOrgLabel(org)}] CSV出力失敗:`, err);

        csvExportState.items[i].status = 'error';
        csvExportState.items[i].error = formatCsvExportError(err);
        errorCount++;

        if (isSessionErr) {
          csvExportState.sessionExpired = true;
          csvExportState.error =
            'セッションが切れています。開いたタブでログイン後に再実行してください。';
          for (let j = i + 1; j < orgs.length; j++) {
            csvExportState.items[j].status = 'skipped';
          }
          if (tabId != null) {
            await focusTabSafely(tabId);
          }
          broadcastCsvExportState();
          break;
        }

        if (shouldCloseTab && tabId != null) {
          await closeTabSafely(tabId);
        }
      } finally {
        if (tabId != null) {
          const idToRelease = tabId;
          setTimeout(() => managedCsvTabIds.delete(idToRelease), 500);
        }
      }

      broadcastCsvExportState();
    }
  } finally {
    csvExportState.isRunning = false;
    csvExportState.currentIndex = -1;
    csvExportState.currentCode = null;
    csvExportState.finishedAt = Date.now();

    if (csvExportState.sessionExpired) {
      csvExportState.summary =
        'セッション切れのため中断しました（ログイン後に再実行してください）';
    } else if (errorCount === 0) {
      csvExportState.summary = `${successCount}地区のCSVをダウンロードしました`;
    } else {
      csvExportState.summary = `${successCount}/${orgs.length}地区のCSVをダウンロードしました（${errorCount}件失敗）`;
    }

    broadcastCsvExportState();

    if (notifyOnFinish) {
      notificationManager
        .sendBrowserNotification({
          title: 'Diverse CSV一括出力',
          message: csvExportState.summary,
          url: '',
        })
        .catch(() => {});
    }
  }

  return {
    ok: !csvExportState.sessionExpired && errorCount === 0,
    state: cloneCsvExportState(),
  };
}

async function startDiverseCsvExport({
  windowId = null,
  notifyOnFinish = false,
} = {}) {
  if (isStartingCsvExport || csvExportState.isRunning) {
    return {
      ok: false,
      error: 'CSV一括ダウンロードを実行中です',
      state: cloneCsvExportState(),
    };
  }

  isStartingCsvExport = true;
  try {
    const stored = await chrome.storage.local.get(['diverseCsvOrgs']);
    const orgs = resolveDiverseCsvOrgs(stored.diverseCsvOrgs);

    if (orgs.length === 0) {
      return {
        ok: false,
        error:
          '出力対象の地区が設定されていません。設定画面から地区コードを追加してください。',
        state: cloneCsvExportState(),
      };
    }

    initCsvExportState(orgs);
    void executeDiverseCsvExport(orgs, { windowId, notifyOnFinish });

    return {
      ok: true,
      started: true,
      state: cloneCsvExportState(),
    };
  } finally {
    isStartingCsvExport = false;
  }
}

// インストール・更新時にアクション右クリックメニューを登録
chrome.runtime.onInstalled.addListener(() => {
  upsertContextMenu(CSV_EXPORT_MENU_ID, {
    title: '📊 Diverse CSV一括出力',
    contexts: ['action'],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === CSV_EXPORT_MENU_ID) {
    void startDiverseCsvExport({
      windowId: tab?.windowId ?? null,
      notifyOnFinish: true,
    });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'SEND_NOTIFICATION' && message.data) {
    notificationManager
      .handleNotification(message.data, message.settingsOverride || null)
      .then((result) => sendResponse(result))
      .catch((error) =>
        sendResponse({
          success: false,
          error: error?.message || '通知の送信に失敗しました',
        }),
      );
    return true;
  }

  if (message.type === 'GET_DIVERSE_CSV_STATUS') {
    sendResponse({
      ok: true,
      state: cloneCsvExportState(),
    });
    return false;
  }

  if (message.type === 'START_DIVERSE_CSV_EXPORT') {
    startDiverseCsvExport({
      windowId: message.windowId ?? sender?.tab?.windowId ?? null,
      notifyOnFinish: Boolean(message.notifyOnFinish),
    })
      .then((result) => sendResponse(result))
      .catch((error) => {
        sendResponse({
          ok: false,
          error: error?.message || 'CSV出力を開始できませんでした',
        });
      });

    return true;
  }

  return false;
});
