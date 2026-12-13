// Last-line recovery: a crash inside the startup window reads as poisoned local state, so the app wipes what this
// origin stored and reloads once. These tests pin the once-ness (a crash surviving the clean slate must surface,
// not loop) and the split across the reload (this page only marks the database wipe; the next boot performs it).
import "@intentic/testing/dom";
import { takeReloadReason } from "@intentic/ui/reload-reason";
import { freshImport, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
// Hoisted to top level (like storageRule.test.ts, staleChunk.test.ts) so compiling the sandbox-contract/vue-query
// graph it drags in is charged to file load, not a single test's budget. Only the healing half needs a fresh
// module per test; the purge half has no module state to reset.
import { purgeIfMarked } from "./selfHeal";

// jsdom's `window.location` is unforgeable; the reload is observed through a replaced global, resolved at call
// time.
const reload = jest.fn();

beforeAll(() => {
    Object.defineProperty(globalThis, `location`, { configurable: true, value: { reload } });
});

beforeEach(() => {
    jest.restoreAllMocks();
    unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    reload.mockClear();
});

// Fresh module per test: the startup clock and the in-flight guard are module state.
const load = (): Promise<typeof import("./selfHeal")> => freshImport<typeof import("./selfHeal")>("./selfHeal", import.meta.url);

it(`answers a startup crash by wiping storage, marking the try, and reloading`, async () => {
    const { reportStartupError } = await load();
    localStorage.setItem(`intentic.workspaceTabs.sbx-1`, `poisoned`);
    reportStartupError(new Error(`boom`));
    expect(localStorage.getItem(`intentic.workspaceTabs.sbx-1`)).toBeNull();
    expect(localStorage.getItem(`intentic.wipeOnBoot`)).toBe(`1`);
    expect(sessionStorage.getItem(`intentic.selfHealed`)).toBe(`1`);
    expect(reload).toHaveBeenCalledTimes(1);
});

it(`leaves a note that the reload was a self-heal, which survives the wipe of session storage`, async () => {
    const { reportStartupError } = await load();
    reportStartupError(new Error(`boom`));
    expect(takeReloadReason()).toBe(`self-heal`);
});

it(`keeps what a new chat runs on across the wipe: a reset model map opened every new chat on an older model`, async () => {
    const { reportStartupError } = await load();
    localStorage.setItem(`ui-chat-models`, `{"claude":"claude-opus-5-5"}`);
    localStorage.setItem(`ui-chat-provider`, `claude`);
    localStorage.setItem(`ui-chat-effort`, `xhigh`);
    localStorage.setItem(`ui-skin`, `wiped`);
    reportStartupError(new Error(`boom`));
    expect(localStorage.getItem(`ui-chat-models`)).toBe(`{"claude":"claude-opus-5-5"}`);
    expect(localStorage.getItem(`ui-chat-provider`)).toBe(`claude`);
    expect(localStorage.getItem(`ui-chat-effort`)).toBe(`xhigh`);
    expect(localStorage.getItem(`ui-skin`)).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
});

// A healed page that forgot it is the Android app's WebView would open inside the app as a browser tab, rail and all.
it(`keeps the tab's being the Android app's WebView across the wipe, and nothing else of the tab`, async () => {
    const { reportStartupError } = await load();
    sessionStorage.setItem(`intentic.embed`, `native`);
    sessionStorage.setItem(`intentic.embed.look`, `sanctum`);
    sessionStorage.setItem(`intentic.chatTabs.window`, `poisoned`);
    reportStartupError(new Error(`boom`));
    expect(sessionStorage.getItem(`intentic.embed`)).toBe(`native`);
    expect(sessionStorage.getItem(`intentic.embed.look`)).toBe(`sanctum`);
    expect(sessionStorage.getItem(`intentic.chatTabs.window`)).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
});

// The tab-wide ceiling over every reload nobody pressed for (reloadReason.ts): one more wipe-and-reload in a tab already
// reloading itself would be part of the loop, not its repair.
it(`does not heal a tab that already reloaded itself three times this minute: storage stays, and no reload`, async () => {
    const { reportStartupError } = await load();
    const now = Date.now();
    sessionStorage.setItem(`intentic.automaticReloads`, [now - 3_000, now - 2_000, now - 1_000].join(`,`));
    localStorage.setItem(`intentic.workspaceTabs.sbx-1`, `kept`);
    reportStartupError(new Error(`boom`));
    expect(localStorage.getItem(`intentic.workspaceTabs.sbx-1`)).toBe(`kept`);
    expect(localStorage.getItem(`intentic.wipeOnBoot`)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
});

it(`keeps the tab's count of its own reloads across the wipe, so healing does not restart the budget`, async () => {
    const { reportStartupError } = await load();
    const before = String(Date.now() - 5_000);
    sessionStorage.setItem(`intentic.automaticReloads`, before);
    reportStartupError(new Error(`boom`));
    expect(sessionStorage.getItem(`intentic.automaticReloads`)?.split(`,`)).toHaveLength(2);
    expect(reload).toHaveBeenCalledTimes(1);
});

it(`does not wipe twice: a crash that survives the clean slate surfaces instead of looping`, async () => {
    const { reportStartupError } = await load();
    reportStartupError(new Error(`boom`));
    reload.mockClear();
    // The reload happened; this is the next page's startup, still carrying the sessionStorage marker.
    const { reportStartupError: reportAgain } = await load();
    localStorage.setItem(`user-preference`, `kept`);
    reportAgain(new Error(`still boom`));
    expect(localStorage.getItem(`user-preference`)).toBe(`kept`);
    expect(reload).not.toHaveBeenCalled();
});

// A dead chunk is a redeploy or a dev server re-bundling, never stored state: loadChunk.ts reloads for it, and once that
// reload is spent a wipe only took every setting the account does not keep back (2026-12-01, -02, -06).
it(`leaves a chunk that would not load alone: that is a redeploy, not poisoned storage`, async () => {
    const { reportStartupError } = await load();
    localStorage.setItem(`ui-chime-asks`, `on`);
    reportStartupError(new TypeError(`Failed to fetch dynamically imported module: https://localhost:47145/src/shell/ShellDesktop.vue?t=1`));
    expect(localStorage.getItem(`ui-chime-asks`)).toBe(`on`);
    expect(localStorage.getItem(`intentic.wipeOnBoot`)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
});

it(`leaves an error outside the startup window alone: that is a bug, not poisoned storage`, async () => {
    jest.spyOn(performance, `now`).mockReturnValue(0);
    const { reportStartupError } = await load();
    jest.spyOn(performance, `now`).mockReturnValue(60_000);
    localStorage.setItem(`user-preference`, `kept`);
    reportStartupError(new Error(`boom`));
    expect(localStorage.getItem(`user-preference`)).toBe(`kept`);
    expect(reload).not.toHaveBeenCalled();
});

it(`the marked boot deletes every database this origin holds, then retires the mark`, async () => {
    const deleted: string[] = [];
    stubGlobal(`indexedDB`, {
        databases: () => Promise.resolve([{ name: `keyval-store` }, { name: `intentic.chat` }]),
        deleteDatabase: (name: string) => {
            deleted.push(name);
            const request = { onsuccess: undefined as (() => void) | undefined, onblocked: undefined, addEventListener: () => {} };
            queueMicrotask(() => request.onsuccess?.());
            return request;
        },
    });
    localStorage.setItem(`intentic.wipeOnBoot`, `1`);
    await purgeIfMarked();
    expect(deleted.toSorted()).toEqual([`intentic.chat`, `keyval-store`]);
    expect(localStorage.getItem(`intentic.wipeOnBoot`)).toBeNull();
});

it(`an unmarked boot touches no database`, async () => {
    const deleteDatabase = jest.fn();
    stubGlobal(`indexedDB`, { databases: () => Promise.resolve([]), deleteDatabase });
    await purgeIfMarked();
    expect(deleteDatabase).not.toHaveBeenCalled();
});
