// Files dropped on a page that does nothing with them (drops.rs): said to the app, which opens each in a tab. Heard last of
// all, so a page that takes them itself, by the one sign there is of it, keeps them.
(() => {
    const app = window.chrome?.webview;
    if (window.top !== window || app?.postMessageWithAdditionalObjects === undefined) {
        return;
    }
    const post = app.postMessageWithAdditionalObjects.bind(app);
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    const said = JSON.stringify({ intentic: "browser-drop" });
    let isOwn = false;
    add("dragstart", () => (isOwn = true), true);
    add("dragend", () => (isOwn = false), true);
    // A field for files takes them itself, and says nothing.
    const isOpened = (event) =>
        event.isTrusted &&
        !isOwn &&
        !event.defaultPrevented &&
        event.dataTransfer?.types.includes("Files") === true &&
        !(event.composedPath()[0] instanceof HTMLInputElement && event.composedPath()[0].type === "file");
    const heardLast = (type, then) => {
        const last = (event) => {
            if (isOpened(event)) {
                event.preventDefault();
                then(event.dataTransfer);
            }
        };
        // Added anew for each event, it stands behind every listener the page has by then.
        add(
            type,
            () => {
                remove(type, last);
                add(type, last, { once: true });
            },
            true,
        );
    };
    heardLast("dragover", (dragged) => (dragged.dropEffect = "copy"));
    heardLast("drop", (dropped) => post(said, dropped.files));
})();
