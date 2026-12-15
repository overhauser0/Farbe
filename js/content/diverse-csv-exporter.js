(() => {
  if (window.__farbeDiverseCsvExporterInitialized) {
    return;
  }
  window.__farbeDiverseCsvExporterInitialized = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isSessionExpired() {
    return (
      location.pathname.includes('login') ||
      location.pathname.includes('authorize') ||
      Boolean(document.querySelector('input[type="password"]'))
    );
  }

  async function waitForCsvButton(timeoutMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (isSessionExpired()) {
        return { ok: false, reason: 'SESSION_EXPIRED' };
      }

      const btn = document.querySelector('button.dc-csv-export-button');
      const rows = document.querySelectorAll(
        'table.dc-learning-achievement-table tbody tr',
      );
      const isDisabled =
        !btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true';

      // データ行が描画され、CSV出力ボタンが押せる状態になったら返す
      if (btn && rows.length > 0 && !isDisabled) {
        return { ok: true, btn };
      }

      await sleep(300);
    }
    return { ok: false, reason: 'TIMEOUT' };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'DIVERSE_EXPORT_CSV') return false;

    (async () => {
      try {
        const result = await waitForCsvButton();
        if (!result.ok) {
          sendResponse(result);
          return;
        }

        await sleep(400);
        result.btn.click();
        sendResponse({ ok: true });
      } catch (error) {
        sendResponse({
          ok: false,
          reason: error?.message || 'EXPORT_FAILED',
        });
      }
    })();

    return true;
  });
})();
