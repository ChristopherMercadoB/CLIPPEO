const endpoint = 'http://127.0.0.1:4173';

async function signalActiveTab() {
  const [{ url } = {}] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!url || !/^https:\/\/(www\.)?kick\.com\//i.test(url)) return;
  const { token } = await chrome.storage.local.get('token');
  if (!token) return;
  try {
    await fetch(`${endpoint}/api/browser`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Clippeo-Token': token },
      body: JSON.stringify({ url })
    });
  } catch { /* The dashboard shows connection state when the local app is offline. */ }
}

chrome.tabs.onActivated.addListener(signalActiveTab);
chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (info.status === 'complete' && tab.active) signalActiveTab();
});
chrome.windows.onFocusChanged.addListener(signalActiveTab);
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message === 'sync') signalActiveTab().then(() => sendResponse({ ok: true }));
  return true;
});
