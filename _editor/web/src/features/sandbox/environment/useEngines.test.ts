import "@intentic/testing/dom";
import type { EngineRow, EnginesView, EngineWriteResult } from "@intentic/sandbox-contract/schemas/engines";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { waitFor, stubGlobal, mocked, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createApp, defineComponent, h, ref } from "vue";

stubGlobal(`localStorage`, { getItem: () => null, setItem: () => {}, removeItem: () => {} });
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxJson: jest.fn() }));
jest.doMock("../../../client/sandbox/useSandbox", () => ({
    sandboxKey: (...parts: unknown[]) => [...parts, `sbx-1`],
    useSandbox: () => ({ reachable: ref(true), activeSandboxId: ref(undefined) }),
}));

const { sandboxJson } = await import("../../../client/sandbox/sandboxClient");
const jsonMock = mocked(sandboxJson);
const { queryClient } = await import("../../../lib/queryPersistence");
const { useEngines } = await import("./useEngines");
const { forgetOperations } = await import("../../../workbench/operations/operations");
const { useNotifications } = await import("../../../workbench/notifications/notifications");
const { setDaemonRoutes } = await import("../../../client/sandbox/useDaemonRoutes");
const { SandboxHttpError } = await import("../../../client/sandbox/sandboxHttpError");

const FIXTURE_ENGINES: EnginesView = {
    engines: [
        {
            id: "codex",
            label: "Codex",
            running: { version: "0.147.0", source: "image" },
            channel: { kind: "latest" },
            offered: { version: "0.153.2", blessed: false },
            quarantined: [],
            diskBytes: 0,
        },
        {
            id: "cursor",
            label: "Cursor",
            running: { version: "1.0.28", source: "image" },
            channel: { kind: "latest" },
            offered: { version: "1.0.31", blessed: false },
            quarantined: [],
            diskBytes: 0,
        },
    ],
    listSource: "https://example.test/engines.json",
};

const mounted = <T>(composable: () => T): { result: T; unmount: () => void } => {
    let result!: T;
    const app = createApp(
        defineComponent({
            setup() {
                result = composable();
                return () => h(`div`);
            },
        }),
    );
    app.use(VueQueryPlugin, { queryClient });
    const host = document.createElement(`div`);
    app.mount(host);
    return { result, unmount: () => app.unmount() };
};

beforeEach(() => {
    queryClient.clear();
    jest.resetAllMocks();
    forgetOperations();
    setDaemonRoutes(undefined);
    while (useNotifications().receipt.value !== undefined) {
        useNotifications().dismissReceipt();
    }
});

const posted = (init?: RequestInit): boolean => init?.method === `POST`;

test("in-flight update persists when navigating across views (unmount and remount)", async () => {
    let resolveUpdate: (val: unknown) => void = () => undefined;
    const updatePending = new Promise((resolve) => {
        resolveUpdate = resolve;
    });

    jsonMock.mockImplementation((path: string, init?: RequestInit) => {
        if (path === "/engines/update" && init?.method === "POST") {
            return updatePending as Promise<never>;
        }
        return Promise.resolve(FIXTURE_ENGINES) as Promise<never>;
    });

    const first = mounted(() => useEngines());
    await waitFor(() => expect(first.result.engines.value.length).toBe(2));

    const codex = first.result.engines.value[0] as EngineRow;
    const updatePromise = first.result.update(codex);

    expect(first.result.isEngineUpdating(codex)).toBe(true);
    expect(first.result.isAnyBusy.value).toBe(true);

    // Simulate user navigating to another view: component unmounts
    first.unmount();

    // User navigates back: component mounts anew
    const second = mounted(() => useEngines());
    expect(second.result.isEngineUpdating(codex)).toBe(true);
    expect(second.result.isAnyBusy.value).toBe(true);

    // Complete the background update
    const updatedView: EnginesView = {
        ...FIXTURE_ENGINES,
        engines: [
            {
                ...codex,
                running: { version: "0.153.2", source: "store" },
                offered: undefined,
            },
            FIXTURE_ENGINES.engines[1]!,
        ],
    };
    // The daemon's write answer (EngineWriteResultSchema): what it applied, and the whole view after it.
    resolveUpdate({ applied: { ok: true, version: "0.153.2", source: "store", fromNextTurn: false }, engines: updatedView });
    await updatePromise;

    await waitFor(() => expect(second.result.isEngineUpdating(codex)).toBe(false));
    expect(second.result.engines.value[0]?.running.version).toBe("0.153.2");
    second.unmount();
});

// "Update all" was a loop in the page: closing the tab stopped it after the engine under way, and only that engine read
// as installing anywhere else. It is now one request the daemon carries to its end, whose refusals the card names.
test("Update all is one request to the daemon's batch, and names the engines it could not update", async () => {
    const asked: string[] = [];
    jsonMock.mockImplementation((path: string, init?: RequestInit) => {
        if (posted(init)) {
            asked.push(path);
            return Promise.resolve({
                updated: [`cursor`],
                failed: [{ id: `codex`, error: `codex 0.153.2 would not launch` }],
                engines: FIXTURE_ENGINES,
            }) as Promise<never>;
        }
        return Promise.resolve(FIXTURE_ENGINES) as Promise<never>;
    });

    const { result, unmount } = mounted(() => useEngines());
    await waitFor(() => expect(result.updatable.value.length).toBe(2));
    const pressed = result.updateAll();
    expect(result.updatingAll.value).toBe(true);
    expect(result.isEngineUpdating(result.engines.value[1] as EngineRow)).toBe(true);
    await pressed;

    expect(asked).toEqual([`/engines/update-all`]);
    expect(result.updatingAll.value).toBe(false);
    expect(result.actionNotice.value).toMatchObject({ tone: `danger`, title: `Could not update Codex.`, detail: `Codex: codex 0.153.2 would not launch` });
    unmount();
});

// compat(daemon<1.454.0): a daemon from before the batch is still updated, one engine at a time from the page.
test("on a daemon from before the batch, Update all updates each engine in turn", async () => {
    setDaemonRoutes([], undefined, `sandbox`, { rawRoutes: [`GET /engines`, `POST /engines/update`] });
    const updated: string[] = [];
    jsonMock.mockImplementation((path: string, init?: RequestInit) => {
        if (path === `/engines/update` && posted(init)) {
            updated.push((JSON.parse(init?.body as string) as { id: string }).id);
            return Promise.resolve({ applied: null, engines: FIXTURE_ENGINES }) as Promise<never>;
        }
        return Promise.resolve(FIXTURE_ENGINES) as Promise<never>;
    });

    const { result, unmount } = mounted(() => useEngines());
    await waitFor(() => expect(result.updatable.value.length).toBe(2));
    await result.updateAll();

    expect(updated).toEqual([`codex`, `cursor`]);
    expect(result.actionNotice.value).toBeUndefined();
    unmount();
});

// Each engine's change is one run in the ledger: a second press is refused rather than sent, and an install that ends
// with the card closed says so where the reader is.
test("a second press is refused while the first is out, and an install that ends unwatched leaves a receipt", async () => {
    let finish: (answer: EngineWriteResult) => void = () => undefined;
    const updates: string[] = [];
    jsonMock.mockImplementation((path: string, init?: RequestInit) => {
        if (path === `/engines/update` && posted(init)) {
            updates.push(path);
            return new Promise<EngineWriteResult>((resolve) => {
                finish = resolve;
            }) as Promise<never>;
        }
        return Promise.resolve(FIXTURE_ENGINES) as Promise<never>;
    });

    const card = mounted(() => useEngines());
    await waitFor(() => expect(card.result.engines.value.length).toBe(2));
    const codex = card.result.engines.value[0] as EngineRow;
    const first = card.result.update(codex);
    await card.result.update(codex);
    expect(updates).toHaveLength(1);

    card.unmount();
    finish({ applied: { ok: true, version: `0.153.2`, source: `store`, fromNextTurn: true }, engines: FIXTURE_ENGINES });
    await first;
    expect(useNotifications().receipt.value).toMatchObject({ title: `Codex updated` });
});

// Told by the daemon's 403, not by matching its words: only a maintainer changes which engines this sandbox runs.
test("a refusal below the maintainer tier says whose change it is", async () => {
    jsonMock.mockImplementation((path: string, init?: RequestInit) =>
        posted(init) ? (Promise.reject(new SandboxHttpError(403, `forbidden`)) as Promise<never>) : (Promise.resolve(FIXTURE_ENGINES) as Promise<never>),
    );
    const { result, unmount } = mounted(() => useEngines());
    await waitFor(() => expect(result.engines.value.length).toBe(2));
    await result.revert(result.engines.value[0] as EngineRow);
    expect(result.actionNotice.value).toEqual({ tone: `warning`, title: `Only a sandbox maintainer can change which agent engines this sandbox runs.` });
    unmount();
});

// A read re-asks npm and GitHub for megabytes; the daemon's `engines` push, not a clock, is what re-reads the card.
test("an install in flight is never re-read on a clock", async () => {
    const reads: string[] = [];
    const installing: EnginesView = { ...FIXTURE_ENGINES, engines: FIXTURE_ENGINES.engines.map((engine) => ({ ...engine, installing: true })) };
    jsonMock.mockImplementation((path: string) => {
        reads.push(path);
        return Promise.resolve(installing) as Promise<never>;
    });

    const { result, unmount } = mounted(() => useEngines());
    await waitFor(() => expect(result.engines.value.length).toBe(2));
    expect(result.isAnyBusy.value).toBe(true);

    jest.useFakeTimers();
    try {
        await advanceTimersByTimeAsync(60_000);
    } finally {
        jest.useRealTimers();
    }
    expect(reads).toEqual([`/engines`]);
    unmount();
});
