// AttackTrail service worker: opens the side panel from the toolbar button,
// keyboard shortcut or page context menu. Each of these is a user gesture that
// grants activeTab, which lets the side panel read the current page.
import type { ActivatedMessage } from './lib/types';

const MENU_ID = 'attacktrail-open';

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Map attack path with AttackTrail',
    contexts: ['page', 'selection'],
  });
});

function openFor(tab?: chrome.tabs.Tab): void {
  if (!tab?.id || tab.windowId === undefined) return;
  // Must be called synchronously inside the gesture handler.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  const tabId = tab.id;
  const msg: ActivatedMessage = { type: 'AT_ACTIVATED', tabId };
  // Inject the reader while the click's activeTab grant is fresh, then tell an
  // already-open panel to load this tab.
  chrome.scripting
    .executeScript({ target: { tabId }, files: ['content.js'] })
    .catch(() => {})
    .finally(() => chrome.runtime.sendMessage(msg).catch(() => {}));
}

chrome.action.onClicked.addListener((tab) => openFor(tab));

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID) openFor(tab);
});
