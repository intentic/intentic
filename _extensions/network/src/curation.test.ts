import type { IntenticApi } from "@intentic/extension-api";
import { resetSandboxScope } from "@intentic/extension-api";
import { freshImport } from "@intentic/testing/bun";
import { bindHost } from "./host";

// Curate now outlives the feed that pressed it: its busy state and its refusal are module state, so a feed mounted after
// the reader left and came back reads them, a second press while the first is in flight runs nothing, and the agents
// board is opened at the press by the launch card rather than after the answer. A second window is a second copy of the
// module, whose press reaches the backend, which answers it with the run already started (service.integration.test.ts).

interface Pending {
    readonly path: string;
    readonly resolve: (answer: unknown) => void;
    readonly reject: (cause: Error) => void;
}

const fakeHost = () => {
    const pending: Pending[] = [];
    const cards: { title: string }[] = [];
    const opened: string[] = [];
    const api = {
        chat: {
            launchAgent: async (card: { title: string }, start: () => Promise<unknown>) => {
                cards.push(card);
                return await start();
            },
            openAgent: (id: string) => opened.push(id),
        },
        backend: {
            json: (path: string) =>
                new Promise((resolve, reject) => {
                    pending.push({ path, resolve, reject });
                }),
        },
    };
    return { api: api as unknown as IntenticApi, pending, cards, opened };
};

// A window: the module as a fresh copy, on the test's host.
const openWindow = async (api: IntenticApi) => {
    bindHost(api);
    return await freshImport<typeof import("./curation")>(`./curation.ts`, import.meta.url);
};

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(resetSandboxScope);

test(`a press stays busy for the feed that comes back, and a second press there starts nothing`, async () => {
    const { api, pending, cards, opened } = fakeHost();
    const window = await openWindow(api);

    const pressed = window.curateNow();
    await flush();
    expect(window.isCurating()).toBe(true);
    expect(await window.curateNow()).toBe(false);
    expect(pending.map((entry) => entry.path)).toEqual([`/curate`]);
    // The board opened at the press, under the title the curator's own card wears; nothing opens it after the answer.
    expect(cards).toEqual([{ title: `Curate the Network feed` }]);

    pending[0]?.resolve({ conversationId: `network-curate-1` });
    expect(await pressed).toBe(true);
    expect(window.isCurating()).toBe(false);
    expect(opened).toEqual([]);
});

test(`a refusal said after the reader left stays until Curate now is pressed again`, async () => {
    const { api, pending } = fakeHost();
    const window = await openWindow(api);

    const pressed = window.curateNow();
    await flush();
    pending[0]?.reject(new Error(`no model has allowance left`));
    await pressed;
    expect(window.curateFailure()).toBe(`no model has allowance left`);
    expect(window.isCurating()).toBe(false);

    void window.curateNow();
    expect(window.curateFailure()).toBeUndefined();
});

test(`a second window's press goes to the backend, which is what answers it with the run already started`, async () => {
    const { api, pending } = fakeHost();
    const first = await openWindow(api);
    const second = await openWindow(api);

    void first.curateNow();
    await flush();
    expect(second.isCurating()).toBe(false);
    void second.curateNow();
    await flush();
    expect(pending).toHaveLength(2);
});

test(`a sandbox switch takes the press and its refusal off the next sandbox's feed`, async () => {
    const { api, pending } = fakeHost();
    const window = await openWindow(api);

    const pressed = window.curateNow();
    await flush();
    resetSandboxScope();
    expect(window.isCurating()).toBe(false);
    pending[0]?.reject(new Error(`refused`));
    await pressed;
    expect(window.curateFailure()).toBeUndefined();
});
