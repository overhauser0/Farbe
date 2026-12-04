// js/sidepanel/taxitabs.js
import {
  TAB_GROUP_COLORS,
  buildUrlPatternCandidates,
  getPatterns,
  matchPattern,
} from '../lib/taxitabs-utils.js';

const COLOR_LABELS = {
  grey: 'Grey (グレー)',
  blue: 'Blue (ブルー)',
  red: 'Red (レッド)',
  yellow: 'Yellow (イエロー)',
  green: 'Green (グリーン)',
  pink: 'Pink (ピンク)',
  purple: 'Purple (パープル)',
  cyan: 'Cyan (シアン)',
  orange: 'Orange (オレンジ)',
};

export function initTaxiTabs(initialWindowId = null) {
  const tabTitleEl = document.getElementById('taxi-current-title');
  const tabUrlEl = document.getElementById('taxi-current-url');
  const matchBadgeEl = document.getElementById('taxi-match-badge');

  const typeButtons = Array.from(
    document.querySelectorAll('.taxi-type-option'),
  );
  const scopeChips = Array.from(document.querySelectorAll('.taxi-scope-chip'));
  const patternInput = document.getElementById('taxi-rule-pattern');

  const groupFieldsEl = document.getElementById('taxi-fields-group');
  const groupTargetSelect = document.getElementById('taxi-group-target');
  const groupNewFieldsEl = document.getElementById('taxi-group-new-fields');
  const groupTitleInput = document.getElementById('taxi-group-title');
  const groupColorSelect = document.getElementById('taxi-group-color');

  const pinFieldsEl = document.getElementById('taxi-fields-pin');
  const pinTargetSelect = document.getElementById('taxi-pin-target');
  const pinNewFieldsEl = document.getElementById('taxi-pin-new-fields');
  const pinMemoInput = document.getElementById('taxi-pin-memo');

  const killFieldsEl = document.getElementById('taxi-fields-kill');
  const killOpenerInput = document.getElementById('taxi-kill-opener');
  const killCloseNowCheckbox = document.getElementById('taxi-kill-close-now');

  const addRuleBtn = document.getElementById('taxi-add-rule-btn');
  const statusMsgEl = document.getElementById('taxi-status-msg');

  const dedupeToggle = document.getElementById('taxi-dedupe-toggle');
  const autoSortToggle = document.getElementById('taxi-autosort-toggle');
  const sortNowBtn = document.getElementById('taxi-sort-now');
  const dedupeNowBtn = document.getElementById('taxi-dedupe-now');

  let currentWindowId = initialWindowId;
  let currentTab = null;
  let currentCandidates = null;
  let selectedType = 'group';
  let selectedScope = 'domain';
  let statusTimer = null;

  let cachedState = {
    tabRules: [],
    pinRules: [],
    blockRules: [],
    autoSort: false,
    preventDuplicateTabs: false,
  };

  // 色セレクト初期化
  groupColorSelect.textContent = '';
  for (const color of TAB_GROUP_COLORS) {
    const option = document.createElement('option');
    option.value = color;
    option.textContent = COLOR_LABELS[color] || color;
    if (color === 'blue') option.selected = true;
    groupColorSelect.appendChild(option);
  }

  function showStatus(text, isError = false) {
    clearTimeout(statusTimer);
    statusMsgEl.textContent = text;
    statusMsgEl.style.color = isError ? 'var(--danger)' : '#10b981';
    statusMsgEl.style.opacity = '1';
    statusTimer = setTimeout(
      () => {
        statusMsgEl.style.opacity = '0';
      },
      isError ? 4000 : 2500,
    );
  }

  function suggestSiteLabel(host) {
    if (!host) return '';
    return host.replace(/^www\./, '');
  }

  function renderMatchBadge() {
    if (!currentTab || !currentCandidates) {
      matchBadgeEl.textContent = '対象外ページ';
      matchBadgeEl.className = 'status-badge';
      return;
    }

    const url = currentTab.url;
    const isKilled = cachedState.blockRules.some(
      (r) => r.targetUrl && matchPattern(url, r.targetUrl),
    );
    if (isKilled) {
      matchBadgeEl.textContent = 'Tab Kill 対象';
      matchBadgeEl.className = 'status-badge status-badge--error';
      return;
    }

    const matchedPin = cachedState.pinRules.find((r) =>
      getPatterns(r.urls).some((p) => matchPattern(url, p)),
    );
    if (matchedPin) {
      matchBadgeEl.textContent = 'Auto Pin 対象';
      matchBadgeEl.className = 'status-badge status-badge--success';
      return;
    }

    const matchedGroup = cachedState.tabRules.find((r) =>
      getPatterns(r.urls).some((p) => matchPattern(url, p)),
    );
    if (matchedGroup) {
      matchBadgeEl.textContent = `Group: ${matchedGroup.title || '無題'}`;
      matchBadgeEl.className = 'status-badge status-badge--success';
      return;
    }

    matchBadgeEl.textContent = 'ルール未登録';
    matchBadgeEl.className = 'status-badge status-badge--warn';
  }

  function populateTargetSelects() {
    // Tab Group プルダウン
    const prevGroupVal = groupTargetSelect.value;
    groupTargetSelect.textContent = '';
    cachedState.tabRules.forEach((rule, index) => {
      const opt = document.createElement('option');
      opt.value = String(index);
      opt.textContent = `${rule.title || `グループ ${index + 1}`} (${rule.color || 'grey'})`;
      groupTargetSelect.appendChild(opt);
    });
    const newGroupOpt = document.createElement('option');
    newGroupOpt.value = 'new';
    newGroupOpt.textContent = '＋ 新規グループを作成';
    groupTargetSelect.appendChild(newGroupOpt);

    if (
      prevGroupVal &&
      Array.from(groupTargetSelect.options).some((o) => o.value === prevGroupVal)
    ) {
      groupTargetSelect.value = prevGroupVal;
    } else {
      groupTargetSelect.value =
        cachedState.tabRules.length > 0 ? '0' : 'new';
    }
    syncGroupNewFields();

    // Auto Pin プルダウン
    const prevPinVal = pinTargetSelect.value;
    pinTargetSelect.textContent = '';
    cachedState.pinRules.forEach((rule, index) => {
      const opt = document.createElement('option');
      opt.value = String(index);
      opt.textContent = rule.memo || `Pin ルール ${index + 1}`;
      pinTargetSelect.appendChild(opt);
    });
    const newPinOpt = document.createElement('option');
    newPinOpt.value = 'new';
    newPinOpt.textContent = '＋ 新規 Pin ルールを作成';
    pinTargetSelect.appendChild(newPinOpt);

    if (
      prevPinVal &&
      Array.from(pinTargetSelect.options).some((o) => o.value === prevPinVal)
    ) {
      pinTargetSelect.value = prevPinVal;
    } else {
      pinTargetSelect.value = 'new';
    }
    syncPinNewFields();
  }

  function syncGroupNewFields() {
    groupNewFieldsEl.classList.toggle(
      'hidden',
      groupTargetSelect.value !== 'new',
    );
  }

  function syncPinNewFields() {
    pinNewFieldsEl.classList.toggle('hidden', pinTargetSelect.value !== 'new');
  }

  function syncTypeUI() {
    typeButtons.forEach((btn) => {
      const isSelected = btn.getAttribute('data-rule-type') === selectedType;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-checked', String(isSelected));
    });

    groupFieldsEl.classList.toggle('hidden', selectedType !== 'group');
    pinFieldsEl.classList.toggle('hidden', selectedType !== 'pin');
    killFieldsEl.classList.toggle('hidden', selectedType !== 'kill');
  }

  function applyScopeToPattern() {
    if (!currentCandidates) {
      patternInput.value = '';
      scopeChips.forEach((chip) => {
        chip.classList.remove('active');
        chip.disabled = true;
      });
      return;
    }

    const hasPath = Boolean(currentCandidates.path);
    if (selectedScope === 'path' && !hasPath) {
      selectedScope = 'domain';
    }

    scopeChips.forEach((chip) => {
      const scope = chip.getAttribute('data-scope');
      const isDisabled = scope === 'path' && !hasPath;
      chip.disabled = isDisabled;
      chip.classList.toggle('active', !isDisabled && scope === selectedScope);
    });

    patternInput.value =
      currentCandidates[selectedScope] || currentCandidates.domain || '';
  }

  function updateCurrentTab(tab) {
    currentTab = tab || null;
    currentCandidates = tab?.url ? buildUrlPatternCandidates(tab.url) : null;

    if (!currentTab || !currentCandidates) {
      tabTitleEl.textContent = currentTab?.title || '追加できないページ';
      tabUrlEl.textContent =
        currentTab?.url || 'HTTP / HTTPS のページを開いてください';
      patternInput.disabled = true;
      addRuleBtn.disabled = true;
    } else {
      tabTitleEl.textContent = currentTab.title || currentCandidates.host;
      tabUrlEl.textContent = currentTab.url;
      patternInput.disabled = false;
      addRuleBtn.disabled = false;

      const label = suggestSiteLabel(currentCandidates.host);
      groupTitleInput.placeholder = `例: ${label}`;
      pinMemoInput.placeholder = `例: ${label}`;
    }

    applyScopeToPattern();
    renderMatchBadge();
  }

  async function refreshSettings() {
    const stored = await chrome.storage.local.get({
      tabRules: [],
      pinRules: [],
      blockRules: [],
      autoSort: false,
      preventDuplicateTabs: false,
    });
    cachedState = {
      tabRules: Array.isArray(stored.tabRules) ? stored.tabRules : [],
      pinRules: Array.isArray(stored.pinRules) ? stored.pinRules : [],
      blockRules: Array.isArray(stored.blockRules) ? stored.blockRules : [],
      autoSort: Boolean(stored.autoSort),
      preventDuplicateTabs: Boolean(stored.preventDuplicateTabs),
    };

    dedupeToggle.checked = cachedState.preventDuplicateTabs;
    autoSortToggle.checked = cachedState.autoSort;
    populateTargetSelects();
    renderMatchBadge();
  }

  // イベント登録
  typeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-rule-type');
      if (next) {
        selectedType = next;
        syncTypeUI();
      }
    });
  });

  scopeChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      if (chip.disabled) return;
      const scope = chip.getAttribute('data-scope');
      if (scope) {
        selectedScope = scope;
        applyScopeToPattern();
      }
    });
  });

  patternInput.addEventListener('input', () => {
    if (!currentCandidates) return;
    const val = patternInput.value.trim();
    scopeChips.forEach((chip) => {
      const scope = chip.getAttribute('data-scope');
      chip.classList.toggle(
        'active',
        !chip.disabled && currentCandidates[scope] === val,
      );
    });
  });

  groupTargetSelect.addEventListener('change', syncGroupNewFields);
  pinTargetSelect.addEventListener('change', syncPinNewFields);

  addRuleBtn.addEventListener('click', async () => {
    const pattern = patternInput.value.trim();
    if (!pattern) {
      showStatus('URLパターンを入力してください', true);
      patternInput.focus();
      return;
    }

    const payload = {
      type: selectedType,
      pattern,
      tabId: currentTab?.id ?? null,
      windowId: currentTab?.windowId ?? currentWindowId,
    };

    if (selectedType === 'group') {
      if (groupTargetSelect.value === 'new') {
        payload.ruleIndex = -1;
        payload.title =
          groupTitleInput.value.trim() ||
          suggestSiteLabel(currentCandidates?.host) ||
          '新規グループ';
        payload.color = groupColorSelect.value;
      } else {
        payload.ruleIndex = parseInt(groupTargetSelect.value, 10);
      }
    } else if (selectedType === 'pin') {
      if (pinTargetSelect.value === 'new') {
        payload.ruleIndex = -1;
        payload.memo =
          pinMemoInput.value.trim() ||
          suggestSiteLabel(currentCandidates?.host) ||
          '';
      } else {
        payload.ruleIndex = parseInt(pinTargetSelect.value, 10);
      }
    } else if (selectedType === 'kill') {
      payload.openerUrl = killOpenerInput.value.trim();
      payload.closeNow = killCloseNowCheckbox.checked;
    }

    const originalLabel = addRuleBtn.textContent;
    addRuleBtn.disabled = true;
    addRuleBtn.textContent = '追加中...';

    try {
      const response = await chrome.runtime.sendMessage({
        action: 'addTaxiRule',
        payload,
      });
      if (!response || !response.success) {
        showStatus(response?.error || 'ルールの追加に失敗しました', true);
        return;
      }
      groupTitleInput.value = '';
      pinMemoInput.value = '';
      killOpenerInput.value = '';
      killCloseNowCheckbox.checked = false;
      showStatus(response.message || 'ルールを追加しました！');
    } catch (error) {
      console.error('Add Taxi Rule error:', error);
      showStatus('拡張機能との通信に失敗しました', true);
    } finally {
      addRuleBtn.disabled = !currentCandidates;
      addRuleBtn.textContent = originalLabel;
    }
  });

  dedupeToggle.addEventListener('change', () => {
    const enabled = dedupeToggle.checked;
    chrome.storage.local.set({ preventDuplicateTabs: enabled }, () => {
      if (!chrome.runtime.lastError) {
        showStatus(
          enabled
            ? '重複タブ防止をオンにしました'
            : '重複タブ防止をオフにしました',
        );
      }
    });
  });

  autoSortToggle.addEventListener('change', () => {
    const enabled = autoSortToggle.checked;
    chrome.storage.local.set({ autoSort: enabled }, () => {
      if (!chrome.runtime.lastError) {
        showStatus(
          enabled ? '自動整理をオンにしました' : '自動整理をオフにしました',
        );
      }
    });
  });

  sortNowBtn.addEventListener('click', async () => {
    try {
      const res = await chrome.runtime.sendMessage({
        action: 'sortTabs',
        windowId: currentWindowId,
      });
      if (res?.success) {
        showStatus('タブを整理しました！');
      } else {
        showStatus(res?.error || 'タブの整理に失敗しました', true);
      }
    } catch {
      showStatus('タブの整理に失敗しました', true);
    }
  });

  dedupeNowBtn.addEventListener('click', async () => {
    try {
      const res = await chrome.runtime.sendMessage({
        action: 'dedupeTabs',
        windowId: currentWindowId,
      });
      if (res?.success) {
        showStatus(
          res.closedCount > 0
            ? `${res.closedCount}件の重複タブを閉じました`
            : '重複タブはありませんでした',
        );
      } else {
        showStatus(res?.error || '重複整理に失敗しました', true);
      }
    } catch {
      showStatus('重複整理に失敗しました', true);
    }
  });

  // ストレージ変更のリアルタイム同期
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (
      changes.tabRules ||
      changes.pinRules ||
      changes.blockRules ||
      changes.autoSort ||
      changes.preventDuplicateTabs
    ) {
      void refreshSettings();
    }
  });

  // タブ切り替え・URL変更の監視（同一ウィンドウのみ）
  chrome.tabs.onActivated.addListener(async (activeInfo) => {
    if (
      currentWindowId != null &&
      activeInfo.windowId !== currentWindowId
    ) {
      return;
    }
    try {
      const tab = await chrome.tabs.get(activeInfo.tabId);
      updateCurrentTab(tab);
    } catch {
      // ignore
    }
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (currentWindowId != null && tab.windowId !== currentWindowId) {
      return;
    }
    if ((changeInfo.url || changeInfo.title) && tab.active) {
      updateCurrentTab(tab);
    }
  });

  async function init() {
    syncTypeUI();
    await refreshSettings();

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
    updateCurrentTab(tab);
  }

  void init();
}
