// WHERE A TAB CAN BE HELD (2026-12-25). A press that must first ask the sandbox for an address opens a blank tab on the
// press itself, since a browser refuses one opened later, and sends it on once the answer is in. Two shells have no tab to
// hold: the desktop app hands every `window.open` to the system browser, a blank one as `about:blank`, which Windows
// answers with a Store prompt; and a WebView that keeps no windows of its own (the Android app) gives back the page's own
// window, so what is written into the "tab" replaces the whole app. The app names its way out once, at boot, and whoever
// holds tabs asks here first: with a way out, nothing is held and the finished address goes there.
let handOff: ((url: string) => void) | undefined;

export const provideTabHandOff = (open: ((url: string) => void) | undefined): void => {
    handOff = open;
};

/** Where a finished address goes in a shell that holds no tabs; undefined in a browser, which holds one. */
export const tabHandOff = (): ((url: string) => void) | undefined => handOff;
