const clipboardPage = "clipboard.html";
const clipboardUrl = chrome.runtime.getURL(clipboardPage);
let clipboardQueue = Promise.resolve();

async function ensureClipboardDocument() {
  const exists = chrome.runtime.getContexts
    ? (await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [clipboardUrl],
    })).length > 0
    : (await clients.matchAll()).some(client => client.url === clipboardUrl);
  if (!exists) {
    await chrome.offscreen.createDocument({
      url: clipboardPage,
      reasons: ["CLIPBOARD"],
      justification: "Use the system clipboard as the default Vim register.",
    });
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== "clipboard-worker" || sender.id !== chrome.runtime.id || !sender.tab) return;
  const { action, text } = message;
  if (action !== "read" && (action !== "write" || typeof text !== "string")) return;

  // Keep reads and writes ordered across the extension's tabs and frames.
  const task = clipboardQueue.then(async () => {
    await ensureClipboardDocument();
    return chrome.runtime.sendMessage({ target: "clipboard-document", action, text });
  });
  clipboardQueue = task.then(() => {}, () => {});
  task.then(reply, () => reply({ ok: false }));
  return true;
});
