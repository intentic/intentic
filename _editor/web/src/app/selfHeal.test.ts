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

const held = (area: Storage): Record<string, string> => Object.fromEntries(Object.entries(area));

it(`answers a startup crash by wiping storage and reloading once, keeping only what must outlive it`, async () => {
    const { reportStartupError } = await load();
    const before = String(Date.now() - 5_000);
    // A reset model map opened every new chat on an older model.
    const chosen = { "ui-chat-models": `{"claude":"claude-opus-5-5"}`, "ui-chat-provider": `claude`, "ui-chat-effort": `xhigh` };
    // A page that forgot it is the Android app's WebView opens inside the app as a browser tab.
    const embedded = { "intentic.embed": `native`, "intentic.embed.look": `sanctum` };
    Object.assign(localStorage, { ...chosen, "intentic.workspaceTabs.sbx-1": `poisoned` });
    Object.assign(sessionStorage, { ...embedded, "intentic.chatTabs.window": `poisoned`, "intentic.automaticReloads": before });
    reportStartupError(new Error(`boom`));
    expect(held(localStorage)).toEqual({ ...chosen, "intentic.wipeOnBoot": `1` });
    expect(held(sessionStorage)).toMatchObject({ ...embedded, "intentic.selfHealed": `1` });
    expect(sessionStorage.getItem(`intentic.chatTabs.window`)).toBeNull();
    // Healing counts toward the tab's own reload budget rather than restarting it, and says why the next load happened.
    expect(sessionStorage.getItem(`intentic.automaticReloads`)?.split(`,`)).toHaveLength(2);
    expect(takeReloadReason()).toBe(`self-heal`);
    expect(reload).toHaveBeenCalledTimes(1);
});

// A dead chunk is a redeploy, which loadChunk.ts reloads for: healing it took every setting the account does not keep.
it.each<[string, Error, () => void]>([
    [`a crash that survived the clean slate`, new Error(`boom`), () => sessionStorage.setItem(`intentic.selfHealed`, `1`)],
    [
        `a tab that already reloaded itself three times this minute`,
        new Error(`boom`),
        () => sessionStorage.setItem(`intentic.automaticReloads`, [3_000, 2_000, 1_000].map((ago) => Date.now() - ago).join(`,`)),
    ],
    [
        `a chunk that would not load`,
        new TypeError(`Failed to fetch dynamically imported module: https://localhost/src/shell/ShellDesktop.vue?t=1`),
        () => {},
    ],
    [`an error after the startup window`, new Error(`boom`), () => jest.spyOn(performance, `now`).mockReturnValue(Number.MAX_SAFE_INTEGER)],
])(`leaves storage and the page alone for %s`, async (_what, error, given) => {
    const { reportStartupError } = await load();
    localStorage.setItem(`ui-chime-asks`, `on`);
    given();
    reportStartupError(error);
    expect(held(localStorage)).toEqual({ "ui-chime-asks": `on` });
    expect(reload).not.toHaveBeenCalled();
});

it(`deletes every database this origin holds on the marked boot alone`, async () => {
    const deleted: string[] = [];
    stubGlobal(`indexedDB`, {
        databases: () => Promise.resolve([{ name: `keyval-store` }, { name: `intentic.chat` }]),
        deleteDatabase: (name: string) => {
            deleted.push(name);
            const request = { onsuccess: undefined as (() => void) | undefined, addEventListener: () => {} };
            queueMicrotask(() => request.onsuccess?.());
            return request;
        },
    });
    await purgeIfMarked();
    expect(deleted).toEqual([]);
    localStorage.setItem(`intentic.wipeOnBoot`, `1`);
    await purgeIfMarked();
    expect(deleted.toSorted()).toEqual([`intentic.chat`, `keyval-store`]);
    expect(localStorage.getItem(`intentic.wipeOnBoot`)).toBeNull();
});
