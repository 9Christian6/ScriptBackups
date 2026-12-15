const field = document.querySelector("textarea");

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== "clipboard-document" || sender.id !== chrome.runtime.id || sender.tab) return;
  try {
    const writing = message.action === "write";
    field.value = writing ? message.text : "";
    field.focus();
    field.select();
    // The extension's offscreen document has no focused browser tab.
    const ok = document.execCommand(writing ? "copy" : "paste");
    reply({ ok, text: writing || !ok ? undefined : field.value });
  } finally {
    field.value = "";
  }
});
