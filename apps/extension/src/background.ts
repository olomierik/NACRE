/** Opens the side panel from the toolbar button, and offers "Use a skill on this text". */

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'privex-use-skill',
    title: 'Use a Privex skill on "%s"',
    contexts: ['selection'],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'privex-use-skill' || !tab?.windowId) return;
  // Open first: sidePanel.open must run in direct response to the click.
  void chrome.sidePanel.open({ windowId: tab.windowId });
  void chrome.storage.session.set({ pendingText: (info.selectionText ?? '').slice(0, 50_000) });
});
