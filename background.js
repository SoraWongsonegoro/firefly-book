// Opens the Firefly PDF reader and shows when a focus session is running.
chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.type !== 'ff-open-pdf' || !sender.tab?.url) return;
    // Use the tab's own address, never one supplied by the page.
    const url = `${chrome.runtime.getURL('viewer.html')}?file=${encodeURIComponent(sender.tab.url)}`;
    chrome.tabs.update(sender.tab.id, { url });
});

function updateBadge(session) {
    chrome.action.setBadgeText({ text: session ? 'ON' : '' });
    if (session) chrome.action.setBadgeBackgroundColor({ color: '#c21b1b' });
}

const refresh = () => chrome.storage.local.get(['focus_session'], (r) => updateBadge(r.focus_session));
chrome.runtime.onStartup.addListener(refresh);
chrome.runtime.onInstalled.addListener(refresh);
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.focus_session) updateBadge(changes.focus_session.newValue);
});
