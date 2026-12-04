// js/background/sidepanel-bridge.js
// ウィンドウ単位でサイドパネルとの接続・タブ切替を一元管理

const openSidePanels = new Map();

function setPendingTab(windowId, target) {
  chrome.storage.session
    .set({
      pendingSidePanelTab: {
        windowId,
        target,
        timestamp: Date.now(),
      },
    })
    .catch(() => {});
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sidepanel') return;

  let registeredWindowId = null;

  port.onMessage.addListener((message) => {
    if (message?.type === 'REGISTER_SIDEPANEL' && message.windowId != null) {
      registeredWindowId = message.windowId;
      openSidePanels.set(registeredWindowId, {
        port,
        activeTab: message.activeTab || 'pane-makepiece',
      });
    } else if (
      message?.type === 'SET_ACTIVE_TAB' &&
      registeredWindowId != null
    ) {
      const entry = openSidePanels.get(registeredWindowId);
      if (entry && entry.port === port) {
        entry.activeTab = message.activeTab;
      }
    }
  });

  port.onDisconnect.addListener(() => {
    if (registeredWindowId != null) {
      const entry = openSidePanels.get(registeredWindowId);
      if (entry && entry.port === port) {
        openSidePanels.delete(registeredWindowId);
      }
    }
  });
});

export function openSidePanelTab(windowId, target) {
  if (windowId == null) return;
  const existing = openSidePanels.get(windowId);
  if (existing) {
    try {
      existing.port.postMessage({
        action: 'switch_tab',
        target,
      });
    } catch {
      openSidePanels.delete(windowId);
    }
  }
  setPendingTab(windowId, target);
  chrome.sidePanel.open({ windowId }).catch((err) => {
    console.error('サイドパネルの起動エラー:', err);
  });
}

export function toggleSidePanelTab(windowId, target) {
  if (windowId == null) return;
  const existing = openSidePanels.get(windowId);
  if (existing) {
    try {
      if (existing.activeTab === target) {
        existing.port.postMessage({ action: 'close_side_panel' });
      } else {
        existing.port.postMessage({
          action: 'switch_tab',
          target,
        });
      }
      return;
    } catch {
      openSidePanels.delete(windowId);
    }
  }

  setPendingTab(windowId, target);
  chrome.sidePanel.open({ windowId }).catch((err) => {
    console.error('サイドパネルの起動エラー:', err);
  });
}
