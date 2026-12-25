// THE CHROME WEB STORE'S OWN BUTTONS. The engine gives that page Edge's installer to press: it asks in Edge's name, and
// what it adds or takes away it does behind this browser's back, an added one gone again a moment later. Here a press asks
// the app, and the page draws its button anew when the engine tells it that an extension came or went, as in Chrome.
(() => {
    if (location.origin !== "https://chromewebstore.google.com" || window !== window.top) {
        return;
    }
    // As text: the engine tells nobody of a message that the first to hear it refuses, and Tauri's own ear, there before
    // ours, refuses all else.
    const say = (word) => globalThis.chrome.webview.postMessage(JSON.stringify({ store: word }));
    const { webstorePrivate: installer, management: held } = globalThis.chrome;
    if (typeof installer?.beginInstallWithManifest3 !== "function" || typeof held?.uninstall !== "function") {
        say({ do: "bare" });
        return;
    }
    // Answered by a promise, or to the callback given last, as every call of Chrome's.
    const instead = (word, answer) =>
        (...given) => {
            say(word(...given));
            const then = given.findLast((one) => typeof one === "function");
            return then === undefined ? Promise.resolve(answer) : void queueMicrotask(() => then(answer));
        };
    // The page is told the person thought better of it, which leaves its button as it was until there is news.
    installer.beginInstallWithManifest3 = instead((about) => ({ do: "add", id: about.id }), "user_cancelled");
    held.uninstall = instead((id) => ({ do: "remove", id }));
    held.setEnabled = instead((id, on) => ({ do: "turn", id, on }));
})();
