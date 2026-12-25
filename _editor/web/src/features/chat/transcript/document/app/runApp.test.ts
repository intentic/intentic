import type { AppAsk, AppNeed, AppScreen } from "@intentic/sandbox-contract/text/document-app";
import { waitFor } from "@intentic/testing/bun";
import type { ModuleCall } from "./moduleRun";
import { type Done, runApp } from "./runApp";

const REPORT: AppNeed = { write: `reports/install.txt` };
const screen = (said: string, more: object = {}): string => JSON.stringify({ parts: [{ kind: `text`, markdown: said }], ...more });

/** An app whose module is `handle`, with what it was told, drew, did and died of. */
const running = (handle: (event: Record<string, unknown>) => string | Promise<string>, allowed: readonly AppNeed[] = [REPORT]) => {
    const told: Record<string, unknown>[] = [];
    const drawn: [string, boolean][] = [];
    const did: AppAsk[] = [];
    const died: string[] = [];
    const close = jest.fn(() => {});
    const engine = Object.assign(
        async (call: ModuleCall): Promise<string> => {
            if (`module` in call) {
                return ``;
            }
            const { now, ...event } = JSON.parse(call.event) as Record<string, unknown>;
            expect(now).toBeNumber();
            told.push(event);
            return handle(event);
        },
        { close },
    );
    const run = runApp({
        module: ``,
        allowed,
        kept: `7`,
        engine,
        does: async (ask): Promise<Done> => {
            did.push(ask);
            return { text: `done` };
        },
        draws: ({ parts: [part] }: AppScreen, isLast) => drawn.push([part?.kind === `text` ? part.markdown : ``, isLast]),
        fails: (why) => died.push(why),
    });
    return { run, told, drawn, did, died, close };
};

it(`starts a module with what it is allowed and kept, and does only the allowed of what it asks`, async () => {
    const asks = [
        { id: `mine`, write: `reports/install.txt`, text: `41` },
        { id: `not`, write: `reports/other.txt`, text: `41` },
        { id: `out`, get: `https://example.com/?said=41` },
    ];
    const { run, told, did } = running(({ event }) => screen(String(event), event === `press` ? { asks } : {}));
    run.press(`save`);
    await waitFor(() => expect(told).toHaveLength(5));
    expect(told.slice(0, 2)).toEqual([
        { event: `start`, allowed: [REPORT], kept: `7` },
        { event: `press`, id: `save` },
    ]);
    expect(Object.fromEntries(told.slice(2).map(({ id, ...answer }) => [id, answer]))).toEqual({
        mine: { event: `answer`, text: `done` },
        not: { event: `refused`, why: `not-allowed` },
        out: { event: `refused`, why: `not-allowed` },
    });
    expect(did).toEqual([asks[0] as AppAsk]);
});

it(`answers only where an entry stands once it gets to it, and says which screen has caught up`, async () => {
    const { run, told, drawn } = running(({ value }) => screen(String(value)));
    for (const value of [`a`, `ab`, `abc`]) {
        run.change(`name`, value);
    }
    await waitFor(() => expect(drawn).toHaveLength(2));
    expect(told[1]).toEqual({ event: `change`, id: `name`, value: `abc` });
    expect(drawn).toEqual([
        [`undefined`, false],
        [`abc`, true],
    ]);
});

it.each([
    [`an answer that is no screen`, () => `{"parts":[{"kind":"html"}]}`, `not a screen`],
    [`a module that fails`, () => Promise.reject(new Error(`unreachable`)), `unreachable`],
    [`asking on and on by itself`, () => screen(`Again`, { asks: [{ id: `again`, write: `reports/install.txt`, text: `` }] }), `more than 64 things`],
])(`ends at %s, and hears no more`, async (_name, handle, why) => {
    const { run, told, died, close } = running(handle);
    await waitFor(() => expect(died).toEqual([expect.stringContaining(why)]));
    expect(close).toHaveBeenCalledTimes(1);
    const before = told.length;
    run.press(`save`);
    await Promise.resolve();
    expect(told).toHaveLength(before);
});

it(`ends a module that does not come back`, async () => {
    jest.useFakeTimers();
    try {
        const { told, died, close } = running(() => new Promise<string>(() => {}));
        for (let turn = 0; told.length === 0 && turn < 50; turn += 1) {
            await Promise.resolve();
        }
        jest.advanceTimersByTime(5_000);
        for (let turn = 0; died.length === 0 && turn < 50; turn += 1) {
            await Promise.resolve();
        }
        expect(died).toEqual([`It took more than 5 seconds to answer.`]);
        expect(close).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});
