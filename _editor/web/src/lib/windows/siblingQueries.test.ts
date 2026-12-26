import { sleep } from "@intentic/base/async";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { QueryClient, QueryObserver } from "@tanstack/vue-query";
import { createSiblingQueries, type SiblingNote, type SiblingQueries } from "./siblingQueries";

// Two editor windows on one origin: their own caches, one channel between them, delivered a task later as a
// BroadcastChannel delivers.
const bus = (holdWants = false) => {
    const sent: SiblingNote[] = [];
    const held: SiblingNote[] = [];
    const listeners: ((note: SiblingNote) => void)[] = [];
    const deliver = (note: SiblingNote): void => {
        for (const listener of listeners) {
            listener(note);
        }
    };
    const window = (id: string, sandbox: () => string | undefined = () => `sbx`): Window => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
        const sibling = createSiblingQueries({
            client,
            id,
            sandbox,
            visible: () => true,
            channel: {
                post: (note) => {
                    sent.push(structuredClone(note));
                    const copy = structuredClone(note);
                    if (holdWants && copy.kind === `want`) {
                        held.push(copy);
                    } else {
                        setTimeout(() => deliver(copy), 0);
                    }
                },
                listen: (heard) => listeners.push(heard),
            },
        });
        return { client, sibling };
    };
    return { sent, window, deliverWants: () => held.splice(0).forEach(deliver) };
};

interface Window {
    readonly client: QueryClient;
    readonly sibling: SiblingQueries;
}

// Past a window's listening beat after it says it is fetching, and every note that follows delivered.
const settle = (): Promise<void> => advanceTimersByTimeAsync(50);

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

// Two windows on one sandbox that have heard of each other.
const pair = async (holdWants = false) => {
    const shared = bus(holdWants);
    const [main, chat] = [shared.window(`main`), shared.window(`chat`)];
    await settle();
    return { ...shared, main, chat };
};
const own = () => Promise.resolve(`chat's own`);
const unanswered = jest.fn(own);

// A view drawing `key` in this window, so the window counts as showing it.
const show = (window: Window, key: readonly unknown[]): (() => void) =>
    new QueryObserver(window.client, { queryKey: key, queryFn: () => Promise.resolve(`own`), enabled: false }).subscribe(() => undefined);

test.each([
    [`a want sent while it is fetched`, false],
    [`a want delivered after the fetch ends`, true],
])("a read another window is already fetching is that window's answer, not a second call: %s", async (_when, late) => {
    const { main, chat, deliverWants } = await pair(late);
    show(chat, [`agents`]);
    const call = Promise.withResolvers<string>();
    const first = main.sibling.fetchShared([`agents`], () => call.promise);
    await settle();
    const second = chat.sibling.fetchShared([`agents`], unanswered);
    await settle();
    call.resolve(`roster`);
    expect(await first).toBe(`roster`);
    deliverWants();
    await settle();
    expect(await second).toBe(`roster`);
    expect(unanswered).not.toHaveBeenCalled();
});

test.each([
    [`the want comes while it is fetched`, false],
    [`the want comes after it failed`, true],
])("a joined fetch that fails sends the waiting window to the daemon itself: %s", async (_when, late) => {
    const { main, chat, deliverWants } = await pair(late);
    const call = Promise.withResolvers<string>();
    const first = main.sibling.fetchShared([`devices`], () => call.promise);
    await settle();
    const second = chat.sibling.fetchShared([`devices`], own);
    await settle();
    call.reject(new Error(`daemon down`));
    await expect(first).rejects.toThrow(`daemon down`);
    deliverWants();
    await settle();
    expect(await second).toBe(`chat's own`);
});

test("a window that leaves mid-fetch sends the windows waiting on it to the daemon", async () => {
    const { main, chat } = await pair();
    void main.sibling.fetchShared([`transcript`], () => new Promise<string>(() => undefined));
    await settle();
    const waiting = chat.sibling.fetchShared([`transcript`], own);
    await settle();
    main.sibling.leave();
    await settle();
    expect(await waiting).toBe(`chat's own`);
    expect(chat.sibling.siblings()).toBe(0);
});

test("an answer lands in a window showing the read, and is sent to nobody else", async () => {
    const { main, chat, sent } = await pair();
    void main.sibling.fetchShared([`ci`], () => Promise.resolve(`runs`));
    await settle();
    const answers = () => sent.filter((note) => note.kind === `answer`).length;
    expect(answers()).toBe(0);
    show(chat, [`ci`]);
    const fetched = main.sibling.fetchShared([`ci`], () => Promise.resolve(`newer runs`));
    await settle();
    expect(await fetched).toBe(`newer runs`);
    expect([answers(), chat.client.getQueryData([`ci`])]).toEqual([1, `newer runs`]);
});

test("a read is never joined across a change this window made since it started", async () => {
    const { main, chat } = await pair();
    void main.sibling.fetchShared([`changes`], () => new Promise<string>(() => undefined));
    await settle();
    await chat.client
        .getMutationCache()
        .build(chat.client, { mutationFn: () => Promise.resolve(`landed`) })
        .execute(undefined);
    const after = chat.sibling.fetchShared([`changes`], () => Promise.resolve(`after the land`));
    await settle();
    expect(await after).toBe(`after the land`);
});

test("a read on another sandbox is never joined", async () => {
    const { window } = bus();
    const main = window(`main`, () => `one`);
    const chat = window(`chat`, () => `two`);
    await settle();
    void main.sibling.fetchShared([`panels`], () => new Promise<string>(() => undefined));
    await settle();
    const panels = chat.sibling.fetchShared([`panels`], () => Promise.resolve(`two's panels`));
    await settle();
    expect(await panels).toBe(`two's panels`);
});

test("two windows polling the same read call the daemon as often as one", async () => {
    const { main, chat } = await pair();
    const calls = { asked: 0, daemon: 0 };
    const stops = [main, chat].map((side) =>
        new QueryObserver(side.client, {
            queryKey: [`usage`],
            queryFn: (context) => {
                calls.asked += 1;
                return side.sibling.fetchShared(context.queryKey, async () => {
                    calls.daemon += 1;
                    await sleep(5);
                    return calls.daemon;
                });
            },
            refetchInterval: 1_000,
            refetchIntervalInBackground: true,
            staleTime: 0,
        }).subscribe(() => undefined),
    );
    await advanceTimersByTimeAsync(10_000);
    stops.forEach((stop) => stop());
    expect(calls.asked).toBeGreaterThanOrEqual(18);
    expect(calls.daemon).toBeLessThanOrEqual(calls.asked / 2 + 1);
});
