import { type ConcurrencyPolicy, withConcurrency } from "../concurrency";

// A command whose completion the test controls: `calls` records every input it was actually invoked with, which is the
// whole question these policies answer. Inputs read `key:value`.
const running = (mode: Exclude<ConcurrencyPolicy<string>[`mode`], `parallel`>) => {
    const calls: string[] = [];
    const pending: PromiseWithResolvers<string>[] = [];
    const command = withConcurrency(
        (input: string) => {
            calls.push(input);
            const call = Promise.withResolvers<string>();
            pending.push(call);
            return call.promise;
        },
        { mode, key: (input) => input.split(`:`)[0]! },
    );
    // Ends the oldest run still going, then lets any run waiting on it start.
    const end = async (outcome: string | Error): Promise<void> => {
        const oldest = pending.shift()!;
        if (outcome instanceof Error) {
            oldest.reject(outcome);
        } else {
            oldest.resolve(outcome);
        }
        await Promise.resolve();
        await Promise.resolve();
    };
    const run = (input: string): Promise<string> => command(input).catch((error: Error) => error.message);
    return { calls, end, run };
};

it.each([`singleFlight`, `serial`, `latest`] as const)(`%s keeps different keys independent`, (mode) => {
    const { calls, run } = running(mode);
    void run(`claude:1`);
    void run(`codex:1`);
    expect(calls).toEqual([`claude:1`, `codex:1`]);
});

it(`singleFlight gives every caller of a key the one run's answer, then runs again, a failure included`, async () => {
    const { calls, end, run } = running(`singleFlight`);
    const shared = [run(`claude:1`), run(`claude:1`)];
    expect(calls).toHaveLength(1);
    await end(new Error(`daemon down`));
    expect(await Promise.all(shared)).toEqual([`daemon down`, `daemon down`]);
    void run(`claude:1`);
    expect(calls).toHaveLength(2);
});

it(`serial runs every call in order, one at a time, past one that failed`, async () => {
    const { calls, end, run } = running(`serial`);
    const writes = [run(`settings:a`), run(`settings:b`), run(`settings:c`)];
    expect(calls).toEqual([`settings:a`]);
    await end(new Error(`refused`));
    expect(calls).toEqual([`settings:a`, `settings:b`]);
    await end(`b`);
    await end(`c`);
    expect(await Promise.all(writes)).toEqual([`refused`, `b`, `c`]);
});

it.each<[string, string | Error, string]>([
    [`answer`, `results`, `results`],
    [`failure`, new Error(`search failed`), `search failed`],
])(`latest runs only the newest call behind the one going, and settles those it replaced with its %s`, async (_what, outcome, settled) => {
    const { calls, end, run } = running(`latest`);
    void run(`q:fo`);
    const replaced = run(`q:foo`);
    const newest = run(`q:foob`);
    await end(`old`);
    expect(calls).toEqual([`q:fo`, `q:foob`]);
    await end(outcome);
    expect(await Promise.all([replaced, newest])).toEqual([settled, settled]);
    void run(`q:again`);
    expect(calls).toHaveLength(3);
});
