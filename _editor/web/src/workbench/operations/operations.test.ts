// WORK THAT OUTLIVES ITS VIEW. A view here is an effect scope: what a component's setup is, and what its unmount
// stops. What is pinned is the promise the ledger makes to a reader who leaves mid-run: the run, its log and its end
// are still there when they come back, and only once they have read the end does it go.
import { resetSandboxScope } from "@intentic/extension-api";
import { createApp, type EffectScope, effect, effectScope, nextTick, onScopeDispose, ref, stop } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { sandboxWithHello, setDaemonRoutesFor } from "../../client/sandbox/useDaemonRoutes";
import type { NoticeModel } from "@intentic/ui/async";
import { useNotifications } from "../notifications/notifications";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { WindowRole } from "../../lib/windows/windowRole";
import { startRunners } from "../runtime/runners";
import { OperationLedger, placeOf } from "./operationLedger";
import { type LedgerNote, LedgerWindowLink } from "./operationWindows";
import {
    dismissOperation,
    forgetOperations,
    type BusyMode,
    OperationGaveUp,
    operationKey,
    type OperationFailure,
    type OperationReport,
    type OperationStart,
    type RunOptions,
    operationAt,
    operationRunning,
    runOperation,
    startOperation,
    startOperationReattach,
    useOperation,
    useOperations,
} from "./operations";

const KEY = `devices/omen/runner`;

// A promise this test settles by hand, so a run can be left mid-flight while views come and go.
const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } => {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
};

const mount = <V>(setup: () => V): { view: V; scope: EffectScope } => {
    const scope = effectScope();
    const view = scope.run(setup) as V;
    return { view, scope };
};

const sandboxBefore = activeSandboxId.value;

afterEach(() => {
    jest.useRealTimers();
    forgetOperations();
    useNotifications().dismissReceipt();
    activeSandboxId.value = sandboxBefore;
});

// Vue ends a view's scope inside the render that dropped it, with nothing pausing what that render follows.
it(`leaves the render a view went away in following nothing of that view's`, async () => {
    const subject = ref(`devices/omen/runner`);
    const shown = ref(true);
    const view = mount(() => useOperation(() => subject.value)).scope;
    let draws = 0;
    const parent = effect(() => {
        draws += 1;
        if (!shown.value) {
            view.stop();
        }
    });
    shown.value = false;
    expect(draws).toBe(2);

    subject.value = `devices/rog/runner`;
    await startOperation(`devices/jurek/runner`, { what: `Adding`, failed: `Couldn't add`, task: async () => undefined });
    expect(draws).toBe(2);
    stop(parent);
});

it(`keeps a run, its lines and its end through the view that started it leaving and another coming back`, async () => {
    const work = deferred<string>();
    const first = mount(() => useOperation<string>(KEY));
    const ended = first.view.run({
        what: `Adding runner omen`,
        failed: `Couldn't add runner omen`,
        task: async (report) => {
            report.line(`pulling image`);
            return work.promise;
        },
    });
    expect(first.view.busy.value).toBe(true);
    first.scope.stop();

    const back = mount(() => useOperation<string>(KEY));
    expect(back.view.busy.value).toBe(true);
    expect(back.view.lines.value).toEqual([`pulling image`]);

    work.resolve(`runner omen is up`);
    await ended;
    expect(back.view.busy.value).toBe(false);
    expect(back.view.value.value).toBe(`runner omen is up`);
    back.scope.stop();
});

it(`keeps an outcome that ended unwatched until a view has shown it and closed`, async () => {
    const work = deferred<void>();
    const started = startOperation(KEY, { what: `Adding`, failed: `Couldn't add`, task: () => work.promise });
    work.reject(new Error(`docker: no space left`));
    await started;

    expect(operationAt(KEY)?.failure).toEqual({ tone: `danger`, title: `Couldn't add`, detail: `docker: no space left` });
    const view = mount(() => useOperation(KEY));
    expect(view.view.failure.value?.title).toBe(`Couldn't add`);
    view.scope.stop();
    expect(operationAt(KEY)).toBeUndefined();
});

it(`raises a receipt only for a run that ended with nobody watching, and none for a quiet one`, async () => {
    const { receipt } = useNotifications();
    const watched = mount(() => useOperation(KEY));
    await watched.view.run({ what: `Adding`, failed: `No`, task: async () => {} });
    expect(receipt.value).toBeUndefined();
    watched.scope.stop();

    await startOperation(KEY, { what: `Adding runner omen`, failed: `Couldn't add runner omen`, task: () => Promise.reject(new Error(`gone`)) });
    expect(receipt.value).toMatchObject({ tone: `problem`, title: `Couldn't add runner omen`, detail: `gone` });

    useNotifications().dismissReceipt();
    await startOperation(`quiet`, { what: `Syncing`, failed: `No`, quiet: true, task: async () => {} });
    expect(receipt.value).toBeUndefined();
});

it(`keeps quiet about an outcome told elsewhere, and still says the others and a failure`, async () => {
    const { receipt, dismissReceipt } = useNotifications();
    dismissReceipt();
    const told = (value: string): boolean => value === `handed over`;
    await startOperation(KEY, { what: `Moving docs`, failed: `No`, quietWhen: told, task: async () => `handed over` });
    expect(receipt.value).toBeUndefined();

    await startOperation(KEY, { what: `Moving docs`, failed: `No`, quietWhen: told, done: () => `docs moved`, task: async () => `moved` });
    expect(receipt.value?.title).toBe(`docs moved`);

    dismissReceipt();
    await startOperation(KEY, { what: `Moving docs`, failed: `Couldn't move docs`, quietWhen: told, task: () => Promise.reject(new Error(`gone`)) });
    expect(receipt.value).toMatchObject({ tone: `problem`, title: `Couldn't move docs` });
});

it(`shows a run only on the sandbox it began on, and again when that sandbox is back on screen`, async () => {
    activeSandboxId.value = `alpha`;
    const work = deferred<void>();
    const started = startOperation(KEY, { what: `Adding`, failed: `No`, task: () => work.promise });
    activeSandboxId.value = `beta`;
    expect(operationAt(KEY)).toBeUndefined();
    expect(operationRunning(`devices`)).toBe(false);
    activeSandboxId.value = `alpha`;
    expect(operationAt(KEY)?.state).toBe(`running`);
    work.resolve();
    await started;
});

it(`reads a family by scope: one row's run is busy for the whole subject, and its outcome is that row's alone`, async () => {
    const work = deferred<void>();
    const view = mount(() => useOperations(`devices/omen`));
    const started = view.view.run(`container/main`, { what: `Updating`, failed: `No`, task: () => work.promise });
    expect(view.view.busy.value).toBe(true);
    expect(view.view.at(`container/main`)?.state).toBe(`running`);
    expect(view.view.at(`container/other`)).toBeUndefined();
    expect(operationRunning(`devices`)).toBe(true);
    work.resolve();
    await started;
    expect(view.view.busy.value).toBe(false);
    view.scope.stop();
    expect(operationAt(`devices/omen/container/main`)).toBeUndefined();
});

it(`follows a view whose subject changes, so the old subject's outcome is put away and the new one's kept`, async () => {
    const host = ref(`omen`);
    await startOperation(`devices/rog/runner`, { what: `Adding`, failed: `No`, task: async () => {} });
    const view = mount(() => useOperation(() => `devices/${host.value}/runner`));
    await view.view.run({ what: `Adding`, failed: `No`, task: async () => {} });
    host.value = `rog`;
    await nextTick();
    expect(operationAt(`devices/omen/runner`)).toBeUndefined();
    expect(view.view.operation.value?.state).toBe(`done`);
    view.scope.stop();
    expect(operationAt(`devices/rog/runner`)).toBeUndefined();
});

it(`keeps the newest lines of a run that prints without end`, async () => {
    await startOperation(KEY, {
        what: `Building`,
        failed: `No`,
        quiet: true,
        task: async (report) => {
            for (let line = 0; line < 700; line += 1) {
                report.line(`line ${line}`);
            }
        },
    });
    const lines = operationAt(KEY)?.lines ?? [];
    expect(lines.length).toBe(500);
    expect(lines.at(-1)).toBe(`line 699`);
});

it(`keeps an answer that can never be asked for again until it is put away by hand, read or not`, async () => {
    const view = mount(() => useOperation<string>(KEY));
    await view.view.run({ what: `Minting a token`, failed: `No`, keep: true, task: async () => `ic_secret` });
    view.scope.stop();
    expect(operationAt<string>(KEY)?.value).toBe(`ic_secret`);
    dismissOperation(KEY);
    expect(operationAt(KEY)).toBeUndefined();
});

it(`files the account's own work once for every sandbox, so any of them reads it and none can start it twice`, async () => {
    activeSandboxId.value = `alpha`;
    const work = deferred<void>();
    const started = startOperation(`account/billing/tier`, { what: `Moving`, failed: `No`, task: () => work.promise });
    activeSandboxId.value = `beta`;
    expect(operationAt(`account/billing/tier`)?.state).toBe(`running`);
    expect(await startOperation(`account/billing/tier`, { what: `Moving`, failed: `No`, task: async () => {} })).toBeUndefined();
    work.resolve();
    await started;
});

it(`ends a run as failed at its give-up time, aborting its signal, and never hears the task after`, async () => {
    jest.useFakeTimers();
    const work = deferred<string>();
    let aborted: unknown;
    let reports: OperationReport | undefined;
    const view = mount(() => useOperation<string>(KEY));
    const ended = view.view.run({
        what: `Publishing`,
        failed: (error) => ({ tone: `warning`, title: error instanceof OperationGaveUp ? `gave up after ${error.afterMs}` : `other` }),
        giveUpMs: 30_000,
        task: (report) => {
            reports = report;
            report.line(`before deadline`);
            report.progress(`publishing`);
            report.signal.addEventListener(`abort`, () => (aborted = report.signal.reason));
            return work.promise;
        },
    });
    await advanceTimersByTimeAsync(29_999);
    expect(view.view.busy.value).toBe(true);
    await advanceTimersByTimeAsync(1);
    const run = await ended;
    expect(run?.state).toBe(`failed`);
    expect(view.view.failure.value?.title).toBe(`gave up after 30000`);
    expect(aborted).toBeInstanceOf(OperationGaveUp);
    const outcome = operationAt(KEY);
    reports?.line(`after deadline`);
    reports?.progress(`too late`);
    work.resolve(`late`);
    await advanceTimersByTimeAsync(0);
    expect(operationAt(KEY)?.state).toBe(`failed`);
    expect(operationAt(KEY)?.value).toBeUndefined();
    expect(operationAt(KEY)).toBe(outcome);
    expect(operationAt(KEY)?.lines).toEqual([`before deadline`]);
    expect(operationAt(KEY)?.progress).toBe(`publishing`);
    view.scope.stop();
});

it(`fails a run whose task throws before its first step answers, as one that rejects`, async () => {
    const ended = await startOperation(KEY, {
        what: `Adding`,
        failed: `Couldn't add`,
        task: () => {
            throw new Error(`no docker`);
        },
    });
    expect(ended?.failure).toEqual({ tone: `danger`, title: `Couldn't add`, detail: `no docker` });
});

// BUSY MODES. What a start does when its key already runs is the starter's to say, and what it was answered says which.
const said = (task: () => Promise<string>, busy?: BusyMode): RunOptions<string, NoticeModel> => ({ what: `Saving`, failed: `No`, busy, task });

const going = (work: { promise: Promise<string> }) =>
    runOperation(
        KEY,
        said(() => work.promise),
    );
const step = (log: string[], name: string) => async (): Promise<string> => {
    log.push(name);
    return name;
};

it(`answers a start under a running key as refused, naming the run in its way, and never runs its task`, async () => {
    const work = deferred<string>();
    const first = going(work);
    const ran: string[] = [];
    expect(await runOperation(KEY, said(step(ran, `second`)))).toMatchObject({ kind: `refused`, running: { state: `running`, what: `Saving` } });
    expect(ran).toEqual([]);
    work.resolve(`first`);
    expect(await first).toMatchObject({ kind: `ran`, run: { state: `done`, value: `first` } });
});

it(`queues a start behind the run going, and runs every one in the order asked`, async () => {
    const work = deferred<string>();
    const order: string[] = [];
    const first = going(work);
    const second = runOperation(KEY, said(step(order, `second`), `queue`));
    const third = runOperation(KEY, said(step(order, `third`), `queue`));
    expect(order).toEqual([]);
    expect(operationRunning(KEY)).toBe(true);
    work.resolve(`first`);
    await first;
    expect(await second).toMatchObject({ kind: `ran`, run: { value: `second` } });
    expect(await third).toMatchObject({ kind: `ran`, run: { value: `third` } });
    expect(order).toEqual([`second`, `third`]);
});

it(`coalesces a start into the run going, or into the place of the start waiting, the latest winning`, async () => {
    const work = deferred<string>();
    const ran: string[] = [];
    const first = going(work);
    const joined = runOperation(KEY, said(step(ran, `joined`), `coalesce`));
    const queued = runOperation(KEY, said(step(ran, `queued`), `queue`));
    const latest = runOperation(KEY, said(step(ran, `latest`), `coalesce`));
    work.resolve(`first`);
    await first;
    expect(await joined).toMatchObject({ kind: `joined`, run: { value: `first` } });
    expect(await queued).toMatchObject({ kind: `joined`, run: { value: `latest` } });
    expect(await latest).toMatchObject({ kind: `ran`, run: { value: `latest` } });
    expect(ran).toEqual([`latest`]);
});

// RELOAD. A family that can find its work again is asked for it once the session starts, and again for each sandbox
// brought on screen: work started before a reload is busy again, followed to its end.
interface FakeDaemon {
    // The one sandbox it pushes in.
    readonly sandbox: string;
    // Which sandboxes were asked what still goes, in order.
    readonly asked: string[];
    readonly going: Map<string, ReturnType<typeof deferred<string>>>;
    // How many times a push was followed.
    followed: number;
}
const daemon: FakeDaemon = { sandbox: `alpha`, asked: [], going: new Map(), followed: 0 };
const PUSHING = operationKey<string>()((repo: string) => `changes/push/${repo}`, {
    reattach: async ({ sandboxId, follow }) => {
        daemon.asked.push(sandboxId);
        for (const [repo, push] of sandboxId === daemon.sandbox ? daemon.going : []) {
            follow([repo], {
                what: `Pushing ${repo}`,
                failed: `Push failed`,
                task: () => {
                    daemon.followed += 1;
                    return push.promise;
                },
            });
        }
    },
});
const pushing = (repo: string): ReturnType<typeof deferred<string>> => {
    const push = deferred<string>();
    daemon.going.set(repo, push);
    return push;
};

afterEach(() => {
    daemon.asked.length = 0;
    daemon.going.clear();
    daemon.followed = 0;
});

it(`waits for each selected sandbox's hello before finding work again, and never follows it twice`, async () => {
    resetSandboxScope();
    activeSandboxId.value = `alpha`;
    const push = pushing(`web`);
    const stopRunners = startRunners(
        createApp({}),
        [
            {
                name: `operation-reattach`,
                lifetime: `sandbox`,
                start: ({ sandboxId }) => onScopeDispose(startOperationReattach(sandboxId!)),
            },
        ],
        { role: `main`, session: () => true, sandboxId: () => sandboxWithHello.value },
    );
    try {
        await nextTick();
        expect(daemon.asked).toEqual([]);
        setDaemonRoutesFor(`alpha`, []);
        await nextTick();
        expect(operationAt(PUSHING(`web`))).toMatchObject({ state: `running`, what: `Pushing web` });

        activeSandboxId.value = `beta`;
        resetSandboxScope();
        await nextTick();
        expect(daemon.asked).toEqual([`alpha`]);
        setDaemonRoutesFor(`beta`, []);
        await nextTick();

        activeSandboxId.value = `alpha`;
        resetSandboxScope();
        setDaemonRoutesFor(`alpha`, []);
        await nextTick();
        expect(daemon.asked).toEqual([`alpha`, `beta`, `alpha`]);
        expect(daemon.followed).toBe(1);

        push.resolve(`pushed`);
        await advanceTimersByTimeAsync(0);
        expect(operationAt(PUSHING(`web`))).toMatchObject({ state: `done`, value: `pushed` });
    } finally {
        stopRunners();
        resetSandboxScope();
    }
});

// WINDOWS. Every window is a ledger of its own; a bus stands for the BroadcastChannel between them, delivering a task
// later as the channel does.
const windows = () => {
    const listeners = new Map<string, (note: LedgerNote) => void>();
    const open = (id: string, role: WindowRole) => {
        const ledger = new OperationLedger(id);
        const link = new LedgerWindowLink(ledger, {
            role,
            channel: {
                post: (note) => {
                    const copy = structuredClone(note);
                    for (const [to, heard] of listeners) {
                        if (to !== id) {
                            setTimeout(() => heard(copy), 0);
                        }
                    }
                },
                listen: (heard) => listeners.set(id, heard),
            },
        });
        return { ledger, link };
    };
    return open;
};
// What a start came to, as the app's runOperation is answered.
const asStarted = <T, F extends OperationFailure, P>(started: OperationStart<T, F, P>): OperationStart<T, F, P> => started;

const delivered = async (): Promise<void> => {
    for (let hop = 0; hop < 4; hop += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
};

it(`shows a run started in one window as running in another, which cannot start it a second time`, async () => {
    activeSandboxId.value = `alpha`;
    const open = windows();
    const main = open(`main`, `main`);
    const popped = open(`popped`, `floating`);
    await delivered();
    const help = placeOf(`browsers/help`);
    const reply = deferred<string>();
    const sent = popped.ledger.start(help, { what: `Replying`, failed: `No`, task: () => reply.promise }, {}, asStarted);
    await delivered();
    expect(main.ledger.entries.get(help.address)).toMatchObject({ state: `running`, what: `Replying`, owner: `popped` });

    const again: string[] = [];
    expect((await main.ledger.start(help, said(step(again, `again`)), {}, asStarted)).kind).toBe(`refused`);
    expect(again).toEqual([]);

    reply.resolve(`sent`);
    await sent;
    await delivered();
    expect(main.ledger.entries.get(help.address)).toMatchObject({ state: `done`, value: `sent` });
});

it(`hands a closed window's run to the main window, which follows the work its family finds and lets the rest go`, async () => {
    activeSandboxId.value = `alpha`;
    const open = windows();
    const main = open(`main`, `main`);
    const popped = open(`popped`, `floating`);
    await delivered();
    const push = pushing(`web`);
    const pushed = placeOf(PUSHING(`web`).key);
    const help = placeOf(`browsers/help`);
    const never = (): Promise<string> => new Promise(() => undefined);
    void popped.ledger.start(pushed, { what: `Pushing web`, failed: `No`, task: never }, {}, asStarted);
    void popped.ledger.start(help, { what: `Replying`, failed: `No`, task: never }, {}, asStarted);
    await delivered();
    const startedAt = main.ledger.entries.get(pushed.address)?.startedAt;

    popped.link.leave();
    await delivered();
    expect(main.ledger.entries.get(pushed.address)).toMatchObject({ state: `running`, owner: `main`, startedAt });
    expect(main.ledger.entries.get(help.address)).toBeUndefined();

    push.resolve(`pushed`);
    await delivered();
    expect(main.ledger.entries.get(pushed.address)).toMatchObject({ state: `done`, value: `pushed` });
});

// 2026-12-22: what a task answered can hold what no window can be sent. A run told on its own went without it, but the
// greeting that tells a new window every run was refused whole, so that window heard of none of them.
it(`tells a window that opens later every run, one whose answer cannot travel without it`, async () => {
    activeSandboxId.value = `alpha`;
    const open = windows();
    const main = open(`main`, `main`);
    const [live, plain] = [placeOf(`browsers/help`), placeOf(`browsers/plain`)];
    await main.ledger.start(live, { what: `Replying`, failed: `No`, task: async () => ({ stop: () => undefined }) }, {}, asStarted);
    await main.ledger.start(plain, { what: `Replying`, failed: `No`, task: async () => `sent` }, {}, asStarted);

    const popped = open(`popped`, `floating`);
    await delivered();
    expect(popped.ledger.entries.get(plain.address)).toMatchObject({ state: `done`, value: `sent` });
    expect(popped.ledger.entries.get(live.address)).toMatchObject({ state: `done`, value: undefined });
});
