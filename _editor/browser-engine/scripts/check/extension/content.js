document.documentElement.dataset.content = "ran";
chrome.runtime.sendMessage("hello", (reply) => {
    document.documentElement.dataset.background = reply;
});
