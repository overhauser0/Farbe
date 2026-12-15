// js/sidepanel/diverse.js
import { resolveDiverseCsvOrgs } from '../lib/diverse-csv-utils.js';

export function initDiverseObserver(initialWindowId = null) {
  const statusEl = document.getElementById('obs-status');
  const countEl = document.getElementById('obs-count');
  const notifyEl = document.getElementById('obs-notify');
  const openLmsBtn = document.getElementById('open-lms-btn');
  const tabIcon = document.getElementById('indicator-diverse');
  const refreshBtn = document.getElementById('refresh-status');

  const csvOrgCountEl = document.getElementById('csv-org-count');
  const csvOrgListEl = document.getElementById('csv-org-list');
  const exportCsvBtn = document.getElementById('export-csv-btn');
  const csvExportStatusEl = document.getElementById('csv-export-status');

  const LMS_URL_PATTERN = '*://lms2.s-diverse.com/*';
  const LMS_DEFAULT_URL = 'https://lms2.s-diverse.com/coach/A002007';

  let configuredOrgs = [];
  let exportState = null;

  async function queryTabStatus(tabId, forceScan = false) {
    try {
      const response = await chrome.tabs.sendMessage(tabId, {
        type: forceScan ? 'FORCE_SCAN' : 'GET_STATUS',
      });
      if (response && typeof response.buttonCount === 'number') {
        return { ok: true, buttonCount: response.buttonCount };
      }
      return { ok: false, buttonCount: 0 };
    } catch {
      return { ok: false, buttonCount: 0 };
    }
  }

  async function updateObserverStatus(forceScan = false) {
    // 1. 通知設定の確認
    const settings = await chrome.storage.local.get([
      'lineEnabled',
      'lineAccessToken',
      'lineUserId',
    ]);
    if (
      settings.lineEnabled &&
      settings.lineAccessToken &&
      settings.lineUserId
    ) {
      notifyEl.textContent = 'ブラウザ + LINE';
      notifyEl.className = 'status-badge status-badge--success';
    } else {
      notifyEl.textContent = 'ブラウザのみ';
      notifyEl.className = 'status-badge status-badge--warn';
    }

    // 2. 全LMSタブの監視状態を確認
    const tabs = await chrome.tabs.query({ url: LMS_URL_PATTERN });
    if (!tabs || tabs.length === 0) {
      statusEl.textContent = '停止中 (LMS未開)';
      statusEl.style.color = '#ef4444';
      countEl.textContent = '-';
      tabIcon.style.color = '#6b7280';
      return;
    }

    const results = await Promise.all(
      tabs.map((tab) => queryTabStatus(tab.id, forceScan)),
    );
    const activeResults = results.filter((r) => r.ok);

    if (activeResults.length === 0) {
      statusEl.textContent = '接続待ち (再読込が必要)';
      statusEl.style.color = '#d97706';
      countEl.textContent = '通信エラー';
      tabIcon.style.color = '#f59e0b';
      return;
    }

    const totalButtons = activeResults.reduce(
      (sum, r) => sum + r.buttonCount,
      0,
    );
    statusEl.textContent =
      tabs.length > 1 ? `監視中 (${activeResults.length}タブ)` : '監視中';
    statusEl.style.color = '#10b981';
    tabIcon.style.color = '#10b981';
    countEl.textContent = `${totalButtons}個`;
  }

  function setCsvStatusMessage(text, tone = '') {
    if (!csvExportStatusEl) return;
    csvExportStatusEl.textContent = text || '';
    csvExportStatusEl.className = 'diverse-csv-status';
    if (tone === 'success') {
      csvExportStatusEl.classList.add('diverse-csv-status--success');
    } else if (tone === 'error') {
      csvExportStatusEl.classList.add('diverse-csv-status--error');
    }
  }

  function getItemStatusMeta(status) {
    if (status === 'running') {
      return { label: '処理中...', cls: 'diverse-csv-item-state--running' };
    }
    if (status === 'done') {
      return { label: '完了', cls: 'diverse-csv-item-state--done' };
    }
    if (status === 'error') {
      return { label: '失敗', cls: 'diverse-csv-item-state--error' };
    }
    if (status === 'skipped') {
      return { label: '中断', cls: '' };
    }
    if (status === 'pending') {
      return { label: '待機中', cls: '' };
    }
    return null;
  }

  function renderCsvExportPanel() {
    if (!csvOrgListEl || !csvOrgCountEl || !exportCsvBtn) return;

    const isRunning = Boolean(exportState?.isRunning);
    const displayItems =
      isRunning && Array.isArray(exportState.items) && exportState.items.length > 0
        ? exportState.items
        : configuredOrgs.map((org) => {
            const matched = exportState?.items?.find(
              (item) => item.code === org.code,
            );
            return {
              name: org.name,
              code: org.code,
              status: matched?.status || null,
              error: matched?.error || null,
            };
          });

    csvOrgCountEl.textContent = `${displayItems.length}地区`;
    csvOrgCountEl.className =
      displayItems.length > 0
        ? 'status-badge status-badge--success'
        : 'status-badge status-badge--warn';

    csvOrgListEl.textContent = '';

    if (displayItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'diverse-csv-empty';
      const msg = document.createElement('span');
      msg.textContent = '出力対象の地区が未設定です';
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn-icon diverse-csv-empty-btn';
      openBtn.textContent = '設定画面で追加';
      openBtn.addEventListener('click', () => {
        chrome.runtime.openOptionsPage();
      });
      empty.appendChild(msg);
      empty.appendChild(openBtn);
      csvOrgListEl.appendChild(empty);
    } else {
      for (const item of displayItems) {
        const row = document.createElement('div');
        row.className = 'diverse-csv-item';
        if (item.error) {
          row.title = item.error;
        }

        const main = document.createElement('div');
        main.className = 'diverse-csv-item-main';

        if (item.name) {
          const nameSpan = document.createElement('span');
          nameSpan.className = 'diverse-csv-item-name';
          nameSpan.textContent = item.name;
          main.appendChild(nameSpan);

          const codeSpan = document.createElement('span');
          codeSpan.className = 'diverse-csv-item-code';
          codeSpan.textContent = item.code;
          main.appendChild(codeSpan);
        } else {
          const codeSpan = document.createElement('span');
          codeSpan.className = 'diverse-csv-item-name';
          codeSpan.textContent = item.code;
          main.appendChild(codeSpan);
        }

        row.appendChild(main);

        const statusMeta = getItemStatusMeta(item.status);
        if (statusMeta) {
          const stateSpan = document.createElement('span');
          stateSpan.className = `diverse-csv-item-state ${statusMeta.cls}`.trim();
          stateSpan.textContent = statusMeta.label;
          row.appendChild(stateSpan);
        }

        csvOrgListEl.appendChild(row);
      }
    }

    if (isRunning) {
      exportCsvBtn.disabled = true;
      const currentStep = Math.min(
        (exportState.currentIndex ?? 0) + 1,
        exportState.total || displayItems.length,
      );
      exportCsvBtn.textContent = `ダウンロード中 (${currentStep}/${exportState.total})...`;
      setCsvStatusMessage(
        exportState.currentCode
          ? `${exportState.currentCode} を処理しています...`
          : 'CSVを順次ダウンロードしています...',
      );
    } else {
      exportCsvBtn.disabled = configuredOrgs.length === 0;
      exportCsvBtn.textContent = 'CSVを一括ダウンロード';
      if (exportState?.summary) {
        const hasError =
          exportState.sessionExpired ||
          Boolean(exportState.error) ||
          exportState.items?.some((item) => item.status === 'error');
        setCsvStatusMessage(
          exportState.summary,
          hasError ? 'error' : 'success',
        );
      }
    }
  }

  async function loadConfiguredOrgs() {
    const stored = await chrome.storage.local.get(['diverseCsvOrgs']);
    configuredOrgs = resolveDiverseCsvOrgs(stored.diverseCsvOrgs);
    renderCsvExportPanel();
  }

  async function syncCsvExportStatus() {
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'GET_DIVERSE_CSV_STATUS',
      });
      if (response?.ok && response.state) {
        exportState = response.state;
        renderCsvExportPanel();
      }
    } catch {
      // ignore if background not ready
    }
  }

  // リフレッシュボタンの挙動（強制再スキャン実行）
  refreshBtn.addEventListener('click', () => {
    const icon = refreshBtn.querySelector('svg, i');
    if (icon) {
      icon.style.transform = 'rotate(180deg)';
      icon.style.transition = 'transform 0.3s';
      setTimeout(() => {
        icon.style.transform = 'none';
      }, 300);
    }
    void updateObserverStatus(true);
  });

  // LMSを開く
  openLmsBtn.addEventListener('click', async () => {
    const tabs = await chrome.tabs.query({ url: LMS_URL_PATTERN });
    if (tabs && tabs.length > 0) {
      const targetTab = tabs[0];
      await chrome.tabs.update(targetTab.id, { active: true });
      await chrome.windows.update(targetTab.windowId, { focused: true });
    } else {
      await chrome.tabs.create({ url: LMS_DEFAULT_URL });
    }
  });

  // CSV一括ダウンロード
  if (exportCsvBtn) {
    exportCsvBtn.addEventListener('click', async () => {
      exportCsvBtn.disabled = true;
      setCsvStatusMessage('CSVダウンロードを開始しています...');
      try {
        const response = await chrome.runtime.sendMessage({
          type: 'START_DIVERSE_CSV_EXPORT',
          windowId: initialWindowId,
        });
        if (response?.state) {
          exportState = response.state;
        }
        if (!response?.ok) {
          setCsvStatusMessage(
            response?.error || 'CSVダウンロードを開始できませんでした',
            'error',
          );
        }
      } catch (error) {
        setCsvStatusMessage(
          error?.message || 'CSVダウンロードの開始に失敗しました',
          'error',
        );
      } finally {
        renderCsvExportPanel();
      }
    });
  }

  // バックグラウンドからの進捗通知をリアルタイム反映
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'DIVERSE_CSV_PROGRESS' && message.state) {
      exportState = message.state;
      renderCsvExportPanel();
    }
  });

  // 設定変更を即座に反映
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if ('diverseCsvOrgs' in changes) {
      configuredOrgs = resolveDiverseCsvOrgs(changes.diverseCsvOrgs.newValue);
      if (!exportState?.isRunning) {
        exportState = null;
        setCsvStatusMessage('');
      }
      renderCsvExportPanel();
    }
    if (
      'lineEnabled' in changes ||
      'lineAccessToken' in changes ||
      'lineUserId' in changes
    ) {
      void updateObserverStatus(false);
    }
  });

  // 初期読み込み時のステータスチェック
  void updateObserverStatus(false);
  void loadConfiguredOrgs().then(() => syncCsvExportStatus());

  // 定期的にステータスをチェックする
  setInterval(() => {
    void updateObserverStatus(false);
  }, 10000);
}
