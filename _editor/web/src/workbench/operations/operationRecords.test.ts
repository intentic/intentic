// WORK THE SANDBOX KEEPS A RECORD OF. A run whose starter asks for a record claims its key in the sandbox first, so a
// reload, another window or another computer finds it still going instead of offering to start it a second time. The
// sandbox here is a small stand-in for its record store (the daemon's own suite pins the store itself): one claim per
// key while it runs, kept by its lease, settled once, and a push to every reader on every move. A request naming the
// record (`serve`) holds it with no lease and settles it as it ends, as the daemon does for a route that serves records.
import type { Undertaking, UndertakingClaimAnswer } from "@intentic/sandbox-contract/schemas/undertakings";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { watch } from "vue";
import { OperationLedger, placeOf } from "./operationLedger";
import { findRecordsUnder, type RecordDoors } from "./operationRecords";
import type { OperationFailure, OperationStart, RunOptions } from "./operationRun";

interface Deferred<T> {
    readonly promise: Promise<T>;
    readonly resolve: (value: T) => void;
    readonly reject: (error: Error) => void;
}
const deferred = <T>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
};

interface Kept {
    record: Omit<Undertaking, `mine`>;
    readonly by: string;
    readonly lease: string;
    readonly failed: string;
    until: number;
    served?: `serving` | `settled`;
}

// Whether a page's words still reach the sandbox: a reloaded page's never do again.
interface Page {
    alive: boolean;
}

const fakeSandbox = () => {
    const kept = new Map<string, Kept>();
    const readers = new Set<() => void>();
    let made = 0;
    const moved = (): void => {
        const woken = [...readers];
        readers.clear();
        for (const wake of woken) {
            wake();
        }
    };
    const change = (held: Kept, patch: Partial<Omit<Undertaking, `mine`>>): void => {
        held.record = { ...held.record, ...patch, updatedAt: Date.now() };
        moved();
    };
    // A running record nobody renewed in its lease is let go as abandoned.
    const lapse = (): void => {
        for (const held of kept.values()) {
            if (held.record.state === `running` && held.served === undefined && held.until <= Date.now()) {
                change(held, { state: `abandoned`, endedAt: Date.now() });
            }
        }
    };
    const holding = (key: string, lease: string): Kept | undefined => {
        lapse();
        const held = kept.get(key);
        return held?.record.state === `running` && held.lease === lease ? held : undefined;
    };
    // The claimant's word on a record a served request already settled: nothing left to say, and nothing refused.
    const servedEnded = (key: string, lease: string): boolean => {
        const held = kept.get(key);
        return held?.served === `settled` && held.lease === lease;
    };
    // The daemon serving a request that names a record by its lease: held while it runs, settled as it ends.
    const serve = async (lease: string | undefined, work: () => Promise<string>): Promise<string> => {
        const held = [...kept.values()].find((one) => one.record.state === `running` && one.lease === lease);
        if (held === undefined) {
            return await work();
        }
        held.served = `serving`;
        const ended = (patch: Partial<Omit<Undertaking, `mine`>>): void => {
            if (held.record.state === `running`) {
                held.served = `settled`;
                change(held, { ...patch, endedAt: Date.now() });
            }
        };
        try {
            const value = await work();
            ended({ state: `done`, value });
            return value;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            ended({ state: `failed`, failure: message === `` || message === held.failed ? { title: held.failed } : { title: held.failed, detail: message } });
            throw error;
        }
    };
    const seen = (held: Kept, actor: string): Undertaking => ({ ...held.record, mine: held.by === actor });
    const doors = (actor: string, page: Page = { alive: true }, serves = true): RecordDoors => ({
        claim: async (_, input) => {
            lapse();
            const going = kept.get(input.key);
            if (going?.record.state === `running`) {
                return { claim: input.join === true ? `joined` : `refused`, undertaking: seen(going, actor) };
            }
            made += 1;
            const now = Date.now();
            const held: Kept = {
                by: actor,
                lease: `lease-${made}`,
                failed: input.failed ?? input.what,
                until: now + (input.leaseMs ?? 30_000),
                record: { key: input.key, id: `record-${made}`, what: input.what, tag: input.tag, state: `running`, progress: input.progress, lines: [], startedAt: now, updatedAt: now },
            };
            kept.set(input.key, held);
            moved();
            const answer: UndertakingClaimAnswer = { claim: `claimed`, undertaking: seen(held, actor), lease: held.lease };
            if (serves) {
                answer.serves = true;
            }
            return answer;
        },
        report: async (_, input) => {
            if (page.alive && servedEnded(input.key, input.lease)) {
                return `held`;
            }
            const held = page.alive ? holding(input.key, input.lease) : undefined;
            if (!page.alive || held === undefined) {
                return page.alive ? `gone` : `unanswered`;
            }
            held.until = Date.now() + 30_000;
            if (input.lines !== undefined || input.progress !== undefined) {
                change(held, { lines: [...held.record.lines, ...(input.lines ?? [])], progress: input.progress ?? held.record.progress });
            }
            return `held`;
        },
        settle: async (_, input) => {
            // While a request naming it is served, and once that request's end settled it, the page's settle changes nothing.
            if (page.alive && (servedEnded(input.key, input.lease) || holding(input.key, input.lease)?.served === `serving`)) {
                return `held`;
            }
            const held = page.alive ? holding(input.key, input.lease) : undefined;
            if (held === undefined) {
                return page.alive ? `gone` : `unanswered`;
            }
            const outcome = input.outcome.state === `done` ? { state: `done` as const, value: input.outcome.value } : { state: `failed` as const, failure: input.outcome.failure };
            change(held, { ...outcome, endedAt: Date.now() });
            return `held`;
        },
        list: async () => {
            lapse();
            return { undertakings: [...kept.values()].map((held) => seen(held, actor)), now: Date.now() };
        },
        moved: (_, signal) =>
            new Promise((resolve) => {
                readers.add(resolve);
                signal.addEventListener(`abort`, () => resolve(), { once: true });
            }),
        kept: () => true,
    });
    return { doors, lapse, serve, record: (key: string) => kept.get(key)?.record };
};

const ledgerOn = (window: string, doors: RecordDoors): OperationLedger => {
    const ledger = new OperationLedger(window);
    ledger.keepRecords(doors);
    return ledger;
};

const asStarted = <T, F extends OperationFailure, P>(started: OperationStart<T, F, P>): OperationStart<T, F, P> => started;

const RUNNER = placeOf(`runners/omen/add`, `alpha`);
interface Step {
    readonly step: string;
}
const adding = (task: RunOptions<string, OperationFailure, Step>[`task`], more: Partial<RunOptions<string, OperationFailure, Step>> = {}): RunOptions<string, OperationFailure, Step> => ({
    what: `Adding omen`,
    failed: `Could not add omen`,
    record: { leaseMs: 60_000 },
    task,
    ...more,
});

let undo: () => void = () => undefined;
beforeEach(() => {
    undo = findRecordsUnder(`runners`);
});
afterEach(() => {
    undo();
    jest.useRealTimers();
});

it(`finds a run backed by a record again after a reload, with its progress and output, and ends it once its page has gone quiet`, async () => {
    jest.useFakeTimers();
    const sandbox = fakeSandbox();
    const page: Page = { alive: true };
    const before = ledgerOn(`before`, sandbox.doors(`ann`, page));
    const added = deferred<string>();
    void before.start(
        RUNNER,
        adding(async (report) => {
            report.progress({ step: `downloading` });
            report.line(`fetching the runner`);
            return added.promise;
        }),
        {},
        asStarted,
    );
    await advanceTimersByTimeAsync(1_000);
    expect(sandbox.record(RUNNER.key)).toMatchObject({ state: `running`, progress: { step: `downloading` }, lines: [`fetching the runner`] });

    // The reload: the page that started it says nothing more, and a new one looks for what still goes.
    page.alive = false;
    const after = ledgerOn(`after`, sandbox.doors(`ann`));
    const look = new AbortController();
    await after.reattach(`alpha`, look.signal);
    const found = after.entries.get(RUNNER.address);
    expect(found).toMatchObject({ state: `running`, what: `Adding omen`, progress: { step: `downloading` }, lines: [`fetching the runner`], record: `record-1` });

    let again = false;
    const second = await after.start(
        RUNNER,
        adding(async () => {
            again = true;
            return `again`;
        }),
        {},
        asStarted,
    );
    expect(second.kind).toBe(`refused`);
    expect(again).toBe(false);

    // Nobody renews the claim: once its lease runs out the sandbox lets it go, and the run found again ends with it.
    await advanceTimersByTimeAsync(60_000);
    sandbox.lapse();
    await advanceTimersByTimeAsync(0);
    expect(after.entries.get(RUNNER.address)).toMatchObject({
        state: `failed`,
        failure: { tone: `danger`, title: `Adding omen`, detail: `No word came from where it was started, so how it ended is not known.` },
    });
    added.resolve(`added`);
});

it(`refuses a second computer's start of work going on the first, which follows it to the end the first settles it with`, async () => {
    jest.useFakeTimers();
    const sandbox = fakeSandbox();
    const first = ledgerOn(`first`, sandbox.doors(`ann`));
    const second = ledgerOn(`second`, sandbox.doors(`bob`));
    const added = deferred<string>();
    const progressed = deferred<void>();
    const ran = first.start(
        RUNNER,
        adding(async (report) => {
            report.progress({ step: `downloading` });
            await progressed.promise;
            report.progress({ step: `registering` });
            report.line(`registered with the forge`);
            return added.promise;
        }),
        {},
        asStarted,
    );
    await advanceTimersByTimeAsync(1_000);

    let twice = false;
    const refused = await second.start(
        RUNNER,
        adding(async () => {
            twice = true;
            return `twice`;
        }),
        {},
        asStarted,
    );
    expect(refused.kind).toBe(`refused`);
    expect(twice).toBe(false);
    expect(second.entries.get(RUNNER.address)).toMatchObject({ state: `running`, what: `Adding omen`, progress: { step: `downloading` }, record: `record-1` });

    progressed.resolve();
    await advanceTimersByTimeAsync(1_000);
    expect(second.entries.get(RUNNER.address)).toMatchObject({ state: `running`, progress: { step: `registering` }, lines: [`registered with the forge`] });

    added.resolve(`added`);
    expect((await ran).kind).toBe(`ran`);
    await advanceTimersByTimeAsync(0);
    expect(sandbox.record(RUNNER.key)).toMatchObject({ state: `done`, value: `added` });
    expect(second.entries.get(RUNNER.address)).toMatchObject({ state: `done`, value: `added` });
});

it(`shows work as another computer claims it, carries its failure, and lets a queued start elsewhere claim the key once it ends`, async () => {
    jest.useFakeTimers();
    const sandbox = fakeSandbox();
    const first = ledgerOn(`first`, sandbox.doors(`ann`));
    const second = ledgerOn(`second`, sandbox.doors(`bob`));
    const third = ledgerOn(`third`, sandbox.doors(`cy`));
    const watching = new AbortController();
    void second.followRecords(`alpha`, watching.signal);
    await advanceTimersByTimeAsync(0);
    const shown: string[] = [];
    const stop = watch(
        () => second.entries.get(RUNNER.address),
        (entry) => shown.push(`${entry?.record}: ${entry?.state}${entry?.failure !== undefined && `title` in entry.failure ? `, ${entry.failure.title}` : ``}`),
        { flush: `sync` },
    );

    const offline = deferred<string>();
    void first.start(RUNNER, adding(() => offline.promise, { failed: () => ({ tone: `danger`, title: `Omen is offline` }) }), {}, asStarted);
    await advanceTimersByTimeAsync(0);
    expect(second.entries.get(RUNNER.address)).toMatchObject({ state: `running`, what: `Adding omen`, owner: `second`, record: `record-1` });

    let mine = false;
    const queued = third.start(
        RUNNER,
        adding(
            async () => {
                mine = true;
                return `added here`;
            },
            { busy: `queue` },
        ),
        {},
        asStarted,
    );
    await advanceTimersByTimeAsync(0);
    expect(mine).toBe(false);

    offline.reject(new Error(`unreachable`));
    const ended = await queued;
    expect(ended).toMatchObject({ kind: `ran`, run: { state: `done`, value: `added here`, record: `record-2` } });
    expect(mine).toBe(true);
    await advanceTimersByTimeAsync(0);
    expect(sandbox.record(RUNNER.key)).toMatchObject({ state: `done`, value: `added here` });
    expect(shown).toContain(`record-1: failed, Omen is offline`);
    expect(shown.at(-1)).toBe(`record-2: done`);
    stop();
    watching.abort();
});

it(`reads nothing while no scope is declared, and finds the work going under one declared once the look has begun`, async () => {
    jest.useFakeTimers();
    undo();
    const sandbox = fakeSandbox();
    const doors = sandbox.doors(`bob`);
    let reads = 0;
    const counted: RecordDoors = {
        ...doors,
        list: (sandboxId) => {
            reads += 1;
            return doors.list(sandboxId);
        },
    };
    const first = ledgerOn(`first`, sandbox.doors(`ann`));
    const second = ledgerOn(`second`, counted);
    const watching = new AbortController();
    void second.followRecords(`alpha`, watching.signal);
    void first.start(RUNNER, adding(() => new Promise(() => undefined)), {}, asStarted);
    await advanceTimersByTimeAsync(0);
    expect(reads).toBe(0);
    expect(second.entries.get(RUNNER.address)).toBeUndefined();

    // An extension switched on later declares its scope: what already goes under it is shown at once.
    undo = findRecordsUnder(`runners`);
    await advanceTimersByTimeAsync(0);
    expect(reads).toBe(1);
    expect(second.entries.get(RUNNER.address)).toMatchObject({ state: `running`, what: `Adding omen`, record: `record-1` });
    watching.abort();
});

it(`shows a reloaded window the real end of work whose request the sandbox served, long after the lease would have run out`, async () => {
    jest.useFakeTimers();
    const sandbox = fakeSandbox();
    const page: Page = { alive: true };
    const before = ledgerOn(`before`, sandbox.doors(`ann`, page));
    const device = deferred<string>();
    let named: string | undefined;
    // The work is one request to the sandbox, which names the run's record; the default lease, since the request holds it.
    void before.start(
        RUNNER,
        adding(
            async (report) => {
                named = report.undertaking;
                return sandbox.serve(report.undertaking, () => device.promise);
            },
            { record: {} },
        ),
        {},
        asStarted,
    );
    await advanceTimersByTimeAsync(1_000);
    expect(named).toBe(`lease-1`);

    // The reload: the page that started it is gone, and the request it made goes on in the sandbox.
    page.alive = false;
    const after = ledgerOn(`after`, sandbox.doors(`ann`));
    const look = new AbortController();
    await after.reattach(`alpha`, look.signal);
    expect(after.entries.get(RUNNER.address)).toMatchObject({ state: `running`, record: `record-1` });

    // Minutes pass with no word from any page: the request holds the record, so nothing calls it abandoned.
    await advanceTimersByTimeAsync(5 * 60_000);
    sandbox.lapse();
    expect(after.entries.get(RUNNER.address)?.state).toBe(`running`);

    device.resolve(`added`);
    await advanceTimersByTimeAsync(0);
    expect(after.entries.get(RUNNER.address)).toMatchObject({ state: `done`, value: `added` });
});

it(`words a served request's refusal as the run's own failure, and names no record to a sandbox that serves none`, async () => {
    jest.useFakeTimers();
    const sandbox = fakeSandbox();
    const page: Page = { alive: true };
    const before = ledgerOn(`before`, sandbox.doors(`ann`, page));
    const device = deferred<string>();
    void before.start(RUNNER, adding(async (report) => sandbox.serve(report.undertaking, () => device.promise), { record: {} }), {}, asStarted);
    await advanceTimersByTimeAsync(1_000);
    page.alive = false;
    const after = ledgerOn(`after`, sandbox.doors(`ann`));
    await after.reattach(`alpha`, new AbortController().signal);

    device.reject(new Error(`admin is needed on acme/shop`));
    await advanceTimersByTimeAsync(0);
    expect(after.entries.get(RUNNER.address)).toMatchObject({
        state: `failed`,
        failure: { tone: `danger`, title: `Could not add omen`, detail: `admin is needed on acme/shop` },
    });

    // A sandbox from before served records: the task is handed none to name, so no request carries the header.
    const older = ledgerOn(`older`, fakeSandbox().doors(`ann`, { alive: true }, false));
    let named: string | undefined = `unset`;
    await older.start(
        RUNNER,
        adding(async (report) => {
            named = report.undertaking;
            return `added`;
        }),
        {},
        asStarted,
    );
    expect(named).toBeUndefined();
});
