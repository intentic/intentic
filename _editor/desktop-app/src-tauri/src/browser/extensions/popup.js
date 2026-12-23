// AN EXTENSION'S PANEL, as its page finds it: every webview is a window of its own to the engine, so "the tab in front" of
// "this window" would be the panel. Asked here, it is the tab last in front in the browser's window, as in Chrome.
(() => {
    const tabs = globalThis.chrome?.tabs;
    if (location.protocol !== "chrome-extension:" || tabs === undefined) {
        return;
    }
    const query = tabs.query.bind(tabs);
    const own = tabs.getCurrent();
    const others = async () => {
        const [all, panel] = await Promise.all([query({}), own]);
        return all.filter((tab) => tab.id !== panel?.id);
    };
    const front = async () => (await others()).toSorted((a, b) => b.lastAccessed - a.lastAccessed)[0];
    // Answered by a promise, or to the callback given last, as every call of Chrome's.
    const answering = (make) =>
        (...given) => {
            const then = typeof given.at(-1) === "function" ? given.pop() : undefined;
            const made = make(given);
            return then === undefined ? made : void made.then(then);
        };
    const HERE = -2;
    const isHere = (id) => id === undefined || id === null || id === HERE;
    tabs.query = answering(async ([about = {}]) => {
        const { currentWindow, lastFocusedWindow, windowId, ...rest } = about;
        if (currentWindow === true || lastFocusedWindow === true || windowId === HERE) {
            const tab = await front();
            return tab === undefined ? [] : await query({ ...rest, windowId: tab.windowId });
        }
        const [found, panel] = await Promise.all([query(about), own]);
        return found.filter((tab) => tab.id !== panel?.id);
    });
    tabs.getCurrent = answering(async () => undefined);
    // What these do to no tab in particular, they do to the one in front.
    for (const name of ["update", "reload", "goBack", "goForward"]) {
        const real = tabs[name]?.bind(tabs);
        if (real !== undefined) {
            tabs[name] = answering(async (given) => (typeof given[0] === "number" ? await real(...given) : await real((await front())?.id, ...given.filter((one) => !isHere(one)))));
        }
    }
    const capture = tabs.captureVisibleTab?.bind(tabs);
    if (capture !== undefined) {
        tabs.captureVisibleTab = answering(async (given) =>
            typeof given[0] === "number" && given[0] !== HERE ? await capture(...given) : await capture((await front())?.windowId, ...given.filter((one) => !isHere(one))),
        );
    }
    const windows = chrome.windows;
    const read = windows?.get.bind(windows);
    for (const name of ["getCurrent", "getLastFocused"]) {
        if (read !== undefined) {
            windows[name] = answering(async (given) => await read((await front())?.windowId ?? HERE, ...given));
        }
    }
})();
