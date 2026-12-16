import { type EffectScope, effectScope } from "vue";
import { resetSandboxScope } from "../scope.js";
import { UNDERTAKING_LEASE_DEFAULT_MS, UNDERTAKING_LEASE_MAX_MS, UNDERTAKING_LEASE_MIN_MS } from "@intentic/sandbox-contract/schemas/undertakings";
import { fakeRecords, fakeSessionApi } from "../session/fake-session.js";
import { OPERATION_RECORD_LEASE_MS, recordedCall } from "../session/operations.js";

// The session primitives a suite drives in place of the editor's host keep the host's promises for one window: a run is
// busy by its key and outlives its view, an outcome nobody watched waits for the next view and says so in a receipt, a
// waiting save goes on pagehide, and a sandbox switch leaves the last sandbox's runs and saves behind.

interface Mounted<V> {
    readonly view: V;
    readonly scope: EffectScope;
}

const mount = <V>(setup: () => V): Mounted<V> => {
    const scope = effectScope();
    const view = scope.run(setup);
    if (view === undefined) {
        throw new Error(`the view did not set up`);
    }
    return { view, scope };
};

beforeEach(() => resetSandboxScope());

describe(`a run`, () => {
    it(`outlives its view, and a second start under its key is refused while it runs`, async () => {
        const { api } = fakeSessionApi();
        const work = Promise.withResolvers<string>();
        const first = mount(() => api.operations.use<string>(`push/root`));
        const pushing = first.view.start({ what: `Pushing`, failed: `Couldn't push`, tag: `feature`, task: () => work.promise });
        first.scope.stop();

        const again = mount(() => api.operations.use<string>(`push/root`));
        expect(again.view.busy.value).toBe(true);
        expect(again.view.run.value?.tag).toBe(`feature`);
        const twice = jest.fn(async () => `second`);
        expect((await again.view.start({ what: `Pushing`, failed: `No`, task: twice })).kind).toBe(`refused`);
        expect(twice).not.toHaveBeenCalled();

        work.resolve(`pushed`);
        expect(await pushing).toMatchObject({ kind: `ran`, run: { state: `done`, value: `pushed` } });
        again.scope.stop();
        expect(api.operations.at(`push/root`)).toBeUndefined();
    });

    it(`queued waits its turn; coalesced joins the run going, or takes the place of a start waiting behind it`, async () => {
        const { api } = fakeSessionApi();
        const ran: string[] = [];
        const sync = (busy: `queue` | `coalesce`, name: string) =>
            api.operations.start(`sync`, {
                what: `Syncing`,
                failed: `No`,
                quiet: true,
                busy,
                task: async (): Promise<void> => {
                    ran.push(name);
                },
            });
        const going = (work: Promise<void>) => api.operations.start(`sync`, { what: `Syncing`, failed: `No`, quiet: true, task: () => work });

        const first = Promise.withResolvers<void>();
        const ahead = going(first.promise);
        const queued = [sync(`queue`, `one`), sync(`queue`, `two`)];
        first.resolve();
        await ahead;
        expect((await Promise.all(queued)).map((start) => start.kind)).toEqual([`ran`, `ran`]);
        expect(ran).toEqual([`one`, `two`]);

        const second = Promise.withResolvers<void>();
        const running = going(second.promise);
        const joined = sync(`coalesce`, `joined`);
        second.resolve();
        const [join, own] = [await joined, await running];
        expect(join.kind).toBe(`joined`);
        expect(join.kind === `joined` && join.run).toEqual(own.kind === `ran` && own.run);

        const third = Promise.withResolvers<void>();
        void going(third.promise);
        const waiting = sync(`queue`, `waiting`);
        const latest = sync(`coalesce`, `latest`);
        third.resolve();
        expect([(await waiting).kind, (await latest).kind]).toEqual([`joined`, `ran`]);
        expect(ran).toEqual([`one`, `two`, `latest`]);
    });

    it(`ended unwatched raises a receipt and waits for the next view, which puts it away on leaving`, async () => {
        const session = fakeSessionApi();
        const { operations } = session.api;
        await operations.start(`runners/z440/add`, {
            what: `Adding z440-worker-9`,
            failed: `Couldn't add z440-worker-9`,
            task: () => Promise.reject(new Error(`admin is needed on acme/shop`)),
        });
        expect(session.receipts).toEqual([{ tone: `problem`, title: `Couldn't add z440-worker-9`, detail: `admin is needed on acme/shop` }]);

        const section = mount(() => operations.watch(`runners`));
        expect(operations.under(`runners`).map((run) => run.failure?.title)).toEqual([`Couldn't add z440-worker-9`]);
        section.scope.stop();
        expect(operations.under(`runners`)).toEqual([]);
    });

    it(`ended where a view watched raises none, and is put away once that view goes`, async () => {
        const session = fakeSessionApi();
        const { operations } = session.api;
        const section = mount(() => operations.watch(`runners`));
        await operations.start(`runners/z440/start`, { what: `Starting`, failed: `No`, done: (said: string) => said, task: async () => `Started.` });
        expect(session.receipts).toEqual([]);
        expect(operations.at<string>(`runners/z440/start`)?.value).toBe(`Started.`);
        section.scope.stop();
        expect(operations.at(`runners/z440/start`)).toBeUndefined();

        await operations.start(`runners/z440/stop`, { what: `Stopping`, failed: `No`, done: (said: string) => said, task: async () => `Stopped.` });
        expect(session.receipts).toEqual([{ tone: `done`, title: `Stopped.`, detail: undefined }]);
    });

    it(`gives up at giveUpMs, aborting the task's signal and failing with its sentence`, async () => {
        jest.useFakeTimers();
        const { api } = fakeSessionApi();
        let aborted = false;
        const waiting = api.operations.start(`push/root`, {
            what: `Pushing`,
            failed: `Couldn't push`,
            giveUpMs: 1_000,
            task: (report) =>
                new Promise<void>((_, reject) => {
                    report.signal.addEventListener(`abort`, () => {
                        aborted = true;
                        reject(new Error(`stopped`));
                    });
                }),
        });
        jest.advanceTimersByTime(1_000);
        expect(await waiting).toMatchObject({ kind: `ran`, run: { state: `failed`, failure: { title: `Couldn't push` } } });
        expect(aborted).toBe(true);
        jest.useRealTimers();
    });

    it(`of the sandbox left is not read in the next one`, async () => {
        const { api } = fakeSessionApi();
        const work = Promise.withResolvers<string>();
        const pushing = api.operations.start(`push/root`, { what: `Pushing`, failed: `No`, task: () => work.promise });
        resetSandboxScope();
        expect(api.operations.running(``)).toBe(false);
        work.resolve(`pushed`);
        await pushing;
        expect(api.operations.at(`push/root`)).toBeUndefined();
    });
});

describe(`a save`, () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it(`waits out its delay as one write of the newest value, and goes at once on pagehide`, async () => {
        const session = fakeSessionApi();
        const sent: string[] = [];
        const write = async (value: string): Promise<void> => void sent.push(value);
        session.api.autosave.save(`settings/web`, `a`, write, 400);
        session.api.autosave.save(`settings/web`, `b`, write, 400);
        expect(session.api.autosave.of(`settings/web`)).toEqual({ state: `waiting` });
        await session.pagehide();
        expect(sent).toEqual([`b`]);
        expect(session.api.autosave.of(`settings/web`)).toBeUndefined();
    });

    it(`keeps its refusal as an Error until the key's next change`, async () => {
        const { api } = fakeSessionApi();
        api.autosave.save(`settings/web`, `a`, () => Promise.reject(new Error(`disk full`)), 400);
        await api.autosave.flush(`settings/web`);
        const record = api.autosave.of(`settings/web`);
        expect(record?.state === `failed` && record.error.message).toBe(`disk full`);
        api.autosave.save(`settings/web`, `b`, async () => undefined, 400);
        expect(api.autosave.of(`settings/web`)).toEqual({ state: `waiting` });
    });

    it(`waiting for the sandbox left is dropped, not sent to the next`, async () => {
        const session = fakeSessionApi();
        const write = jest.fn(async (_value: string) => undefined);
        session.api.autosave.save(`settings/web`, `a`, write, 400);
        resetSandboxScope();
        await session.pagehide();
        jest.advanceTimersByTime(400);
        expect(write).not.toHaveBeenCalled();
        expect(session.api.autosave.of(`settings/web`)).toBeUndefined();
    });
});

test(`an extension's own receipt is kept beside its runs'`, () => {
    const session = fakeSessionApi();
    session.api.notify.queue({ title: `Runner omen added` });
    session.api.notify.report({ tone: `problem`, title: `Couldn't reach omen` });
    expect(session.receipts.map((receipt) => receipt.title)).toEqual([`Runner omen added`, `Couldn't reach omen`]);
});

// Sessions over one `fakeRecords()` share the sandbox's record of long work: a second one is a reload or another computer.
describe(`a run the sandbox keeps a record of`, () => {
    const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    it(`names the lease bounds the sandbox holds a record to`, () => {
        expect(OPERATION_RECORD_LEASE_MS).toEqual({ default: UNDERTAKING_LEASE_DEFAULT_MS, least: UNDERTAKING_LEASE_MIN_MS, most: UNDERTAKING_LEASE_MAX_MS });
    });

    it(`is busy in a session made after it began, with its lines and progress, and ends there as it ends`, async () => {
        const records = fakeRecords();
        const first = fakeSessionApi({ records, actor: `ann` });
        const work = Promise.withResolvers<string>();
        const step = Promise.withResolvers<void>();
        const pushing = first.api.operations.start(`push/root`, {
            what: `Pushing`,
            failed: `Couldn't push`,
            progress: `connecting`,
            record: { leaseMs: 60_000 },
            task: async (report) => {
                report.line(`counting objects`);
                await step.promise;
                report.progress(`writing`);
                return work.promise;
            },
        });

        const second = fakeSessionApi({ records, actor: `bob` });
        expect(second.api.operations.at(`push/root`)).toMatchObject({ state: `running`, what: `Pushing`, progress: `connecting`, lines: [`counting objects`] });
        const twice = jest.fn(async () => `second`);
        expect((await second.api.operations.start(`push/root`, { what: `Pushing`, failed: `No`, record: {}, task: twice })).kind).toBe(`refused`);
        expect(twice).not.toHaveBeenCalled();

        step.resolve();
        await settled();
        expect(second.api.operations.at(`push/root`)?.progress).toBe(`writing`);
        work.resolve(`pushed`);
        await pushing;
        await settled();
        expect(second.api.operations.at(`push/root`)).toMatchObject({ state: `done`, value: `pushed` });
        expect(records.at(`push/root`)).toMatchObject({ state: `done`, value: `pushed`, leaseMs: 60_000, actor: `ann` });
        // Another's run ended where it was started: no receipt here.
        expect(second.receipts).toEqual([]);
    });

    it(`ends as abandoned where its claim lapses, with a receipt for one's own, and frees the key`, async () => {
        const records = fakeRecords();
        const before = fakeSessionApi({ records });
        void before.api.operations.start(`push/root`, { what: `Pushing`, failed: `No`, record: {}, task: () => new Promise<string>(() => undefined) });

        const reloaded = fakeSessionApi({ records });
        expect(reloaded.api.operations.running(`push`)).toBe(true);
        records.lapse(`push/root`);
        await settled();
        expect(reloaded.api.operations.at(`push/root`)).toMatchObject({
            state: `failed`,
            failure: { title: `Pushing`, detail: `No word came from where it was started, so how it ended is not known.` },
        });
        expect(reloaded.receipts).toEqual([{ tone: `problem`, title: `Pushing`, detail: `No word came from where it was started, so how it ended is not known.` }]);
        expect((await reloaded.api.operations.start(`push/root`, { what: `Pushing`, failed: `No`, record: {}, task: async () => `again` })).kind).toBe(`ran`);
        expect(records.at(`push/root`)).toMatchObject({ state: `done`, value: `again` });
    });

    it(`settles with the request its task named it on, though the page that made it is gone and its lease ran out`, async () => {
        const records = fakeRecords();
        const before = fakeSessionApi({ records });
        const forge = Promise.withResolvers<string>();
        let named: string | undefined;
        void before.api.operations.start(`push/root`, {
            what: `Pushing`,
            failed: `Could not push`,
            record: {},
            task: (report) => {
                named = report.undertaking;
                return records.serve(report.undertaking, forge.promise);
            },
        });
        expect(named).toEqual(expect.any(String));
        expect(recordedCall(named)).toEqual({ context: { undertaking: named } });
        expect(recordedCall(undefined)).toEqual({});

        before.unload();
        const reloaded = fakeSessionApi({ records });
        records.lapse(`push/root`);
        expect(reloaded.api.operations.at(`push/root`)?.state).toBe(`running`);
        forge.resolve(`pushed`);
        await settled();
        expect(reloaded.api.operations.at(`push/root`)).toMatchObject({ state: `done`, value: `pushed` });
    });

    it(`fails with the run's own sentence where the request was refused, the refusal its detail`, async () => {
        const records = fakeRecords();
        const before = fakeSessionApi({ records });
        const forge = Promise.withResolvers<string>();
        void before.api.operations
            .start(`push/root`, { what: `Pushing`, failed: `Could not push`, record: {}, task: (report) => records.serve(report.undertaking, forge.promise) })
            .catch(() => undefined);
        before.unload();
        const reloaded = fakeSessionApi({ records });
        forge.reject(new Error(`the hook refused it`));
        await settled();
        expect(reloaded.api.operations.at(`push/root`)).toMatchObject({ state: `failed`, failure: { title: `Could not push`, detail: `the hook refused it` } });
    });
});
