import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { LocalBrowserAgents, LocalBrowserHost, LocalBrowserState } from "@intentic/web/local-host";

// The browser on this computer, answered by the app (src-tauri/src/browser.rs): each verb is one of its commands, and what
// it says comes to this webview alone.

const heard = <Said>(event: string, listener: (said: Said) => void): (() => void) => {
    const listening = getCurrentWebview().listen<Said>(event, ({ payload }) => listener(payload));
    return () => void listening.then((stop) => stop());
};

export const browserHost = (): LocalBrowserHost => ({
    state: () => invoke<LocalBrowserState>(`browser_state`),
    onState: (listener) => heard(`browser://state`, listener),
    onAddress: (listener) => heard(`browser://ask`, listener),
    act: (act) => invoke(`browser_act`, { act }),
    place: (place) => invoke(`browser_place`, { place: place ?? null }),
    picture: async () => {
        const bytes = await invoke<ArrayBuffer>(`browser_picture`);
        return bytes.byteLength === 0 ? undefined : new Blob([bytes], { type: `image/jpeg` });
    },
    focusPage: () => invoke(`browser_focus_page`),
    history: (since) => invoke(`browser_history`, { since: since ?? null }),
    forget: (what) => invoke(`browser_forget`, { what }),
    bookmarks: () => invoke(`browser_bookmarks`),
    keepBookmarks: (nodes) => invoke(`browser_keep_bookmarks`, { nodes }),
    onBookmarks: (listener) => heard(`browser://bookmarks`, listener),
    agents: () => invoke<LocalBrowserAgents>(`browser_agents`),
    onAgents: (listener) => heard(`browser://agents`, listener),
    allowAgents: (site, mode) => invoke(`browser_allow_agents`, { site, mode: mode ?? null }),
    pauseAgents: (paused) => invoke(`browser_pause_agents`, { paused }),
    suggest: (url) => invoke<string>(`browser_suggest`, { url }),
    newWindow: () => invoke(`browser_window`, { url: null }),
    isDefault: () => invoke<boolean>(`browser_default`),
    makeDefault: () => invoke(`browser_make_default`),
});
