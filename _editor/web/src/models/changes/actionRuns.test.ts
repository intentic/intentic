// A git action's failure (a fetch that could not reach the remote, a discard refused, a commit a hook turned away) was
// this tab's own memory: another window of the editor showed the row clean and offered the press again, closing the tab
// that pressed took the failure with it, and a reload forgot one nobody had answered. Each is now a run in the operations
// ledger that every window shares, and the slow verbs are kept in the sandbox's records, which a reload reads back.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { Undertaking } from "@intentic/sandbox-contract/schemas/undertakings";
import { waitFor } from "@intentic/testing/bun";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { SHARED_SCOPE } from "../../app/workspaceScope";
import { OperationLedger, placeOf } from "../../workbench/operations/operationLedger";
import type { RecordDoors } from "../../workbench/operations/operationRecords";
import { type LedgerNote, LedgerWindowLink } from "../../workbench/operations/operationWindows";
import { forgetOperations, keepOperationRecords } from "../../workbench/operations/operations";
import { actionBusyIn, actionFailuresIn, dismissFailure, restoreRecordedFailures, runBatch, type ScopedTask } from "./actionRuns";

const refused = (scope: string, reason: string, recorded = false): ScopedTask => ({
    scope,
    action: `Fetch failed`,
    recorded,
    run: () => Promise.reject(new Error(reason)),
});
const nothingToSettle = (): Promise<void> => Promise.resolve();

// Another window of the editor on this origin: a ledger of its own, hearing this one over the BroadcastChannel the app's
// ledger speaks on.
const otherWindow = () => {
    const ledger = new OperationLedger(`other`);
    const bus = new BroadcastChannel(`intentic.operations`);
    const link = new LedgerWindowLink(ledger, {
        role: `floating`,
        channel: {
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel has no targetOrigin.
            post: (note) => bus.postMessage(note),
            listen: (heard) => bus.addEventListener(`message`, (event: MessageEvent<LedgerNote>) => heard(event.data)),
        },
    });
    return {
        ledger,
        failureOf: (key: string) => ledger.entries.get(placeOf(key).address)?.failure,
        close: () => {
            link.leave();
            bus.close();
        },
    };
};
const delivered = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

// The sandbox's records, as its `undertakings` routes keep them: one per key, a claim replacing a settled one.
const sandboxRecords = () => {
    const held = new Map<string, Undertaking>();
    let ids = 0;
    const doors: RecordDoors = {
        claim: async (_, input) => {
            const now = Date.now();
            const going = held.get(input.key);
            if (going?.state === `running`) {
                return { claim: `refused`, undertaking: going };
            }
            ids += 1;
            const record: Undertaking = {
                key: input.key,
                id: `r${ids}`,
                what: input.what,
                state: `running`,
                lines: [],
                mine: true,
                startedAt: now,
                updatedAt: now,
            };
            held.set(input.key, record);
            return { claim: `claimed`, undertaking: record, lease: record.id };
        },
        report: async () => `held`,
        settle: async (_, input) => {
            const record = held.get(input.key);
            if (record?.id !== input.lease) {
                return `gone`;
            }
            const ended: Undertaking = { ...record, state: input.outcome.state, updatedAt: Date.now(), endedAt: Date.now() };
            held.set(input.key, input.outcome.state === `failed` ? { ...ended, failure: input.outcome.failure } : ended);
            return `held`;
        },
        list: async () => ({ undertakings: [...held.values()], now: Date.now() }),
        moved: (_, signal) => new Promise((resolve) => signal.addEventListener(`abort`, () => resolve(), { once: true })),
        kept: () => true,
    };
    return { doors, held };
};

beforeEach(() => {
    activeSandboxId.value = `alpha`;
    resetSandboxScope();
});
afterEach(() => {
    forgetOperations();
    activeSandboxId.value = undefined;
});

it(`shows a git action's failure on the same row in every window, and puts it away in every window`, async () => {
    const other = otherWindow();
    await delivered();
    await runBatch([refused(`web`, `could not resolve host`)], nothingToSettle, SHARED_SCOPE);
    expect(actionFailuresIn(SHARED_SCOPE).get(`web`)).toMatchObject({ action: `Fetch failed`, detail: `could not resolve host` });

    await waitFor(() => expect(other.failureOf(`changes/git/shared/web`)).toMatchObject({ action: `Fetch failed`, detail: `could not resolve host` }));

    dismissFailure(`web`, SHARED_SCOPE);
    expect(actionFailuresIn(SHARED_SCOPE).has(`web`)).toBe(false);
    await waitFor(() => expect(other.failureOf(`changes/git/shared/web`)).toBeUndefined());
    other.close();
});

it(`holds this window's presses while another window's runs, and keeps its failure once that window has gone`, async () => {
    const other = otherWindow();
    await delivered();
    let refuse: (error: Error) => void = () => undefined;
    const going = other.ledger.start(
        placeOf(`changes/git/shared/api`),
        {
            what: `Discard failed`,
            failed: () => ({
                notice: { tone: `danger`, title: `Discard failed`, detail: `index.lock exists` },
                action: `Discard failed`,
                detail: `index.lock exists`,
            }),
            keep: true,
            task: () => new Promise<void>((_, reject) => (refuse = reject)),
        },
        {},
        (started) => started,
    );
    await waitFor(() => expect(actionBusyIn(SHARED_SCOPE)).toBe(true));

    refuse(new Error(`index.lock exists`));
    await going;
    await waitFor(() => expect(actionBusyIn(SHARED_SCOPE)).toBe(false));
    expect(actionFailuresIn(SHARED_SCOPE).get(`api`)).toMatchObject({ action: `Discard failed`, detail: `index.lock exists` });

    // The window that pressed closes.
    other.close();
    await delivered();
    expect(actionFailuresIn(SHARED_SCOPE).get(`api`)).toMatchObject({ action: `Discard failed`, detail: `index.lock exists` });
});

it(`brings a slow verb's failure back after a reload from the sandbox's records, and not once it was put away`, async () => {
    const sandbox = sandboxRecords();
    keepOperationRecords(sandbox.doors);
    await runBatch([refused(`web`, `could not resolve host`, true)], nothingToSettle, SHARED_SCOPE);
    await waitFor(() => expect(sandbox.held.get(`changes/git/shared/web`)?.state).toBe(`failed`));

    // A reload: this window's ledger and memory gone, the sandbox's records as they were.
    const reload = async (): Promise<void> => {
        forgetOperations();
        keepOperationRecords(sandbox.doors);
        resetSandboxScope();
        restoreRecordedFailures((await sandbox.doors.list(`alpha`)).undertakings);
        await delivered();
    };
    await reload();
    expect(actionFailuresIn(SHARED_SCOPE).get(`web`)).toMatchObject({ action: `Fetch failed`, detail: `could not resolve host` });

    dismissFailure(`web`, SHARED_SCOPE);
    await waitFor(() => expect(sandbox.held.get(`changes/git/shared/web`)?.state).toBe(`done`));
    await reload();
    expect(actionFailuresIn(SHARED_SCOPE).has(`web`)).toBe(false);
});

it.each([
    [`the same verb`, true],
    [`one the sandbox keeps no record of`, false],
])(`runs a failed action at the next press, as %s, and leaves no failure recorded`, async (_, recorded) => {
    const sandbox = sandboxRecords();
    keepOperationRecords(sandbox.doors);
    await runBatch([refused(`web`, `could not resolve host`, true)], nothingToSettle, SHARED_SCOPE);
    await waitFor(() => expect(sandbox.held.get(`changes/git/shared/web`)?.state).toBe(`failed`));

    const run = jest.fn(async () => undefined);
    await runBatch([{ scope: `web`, action: `Fetch failed`, recorded, run }], nothingToSettle, SHARED_SCOPE);
    expect(run).toHaveBeenCalledTimes(1);
    expect(actionFailuresIn(SHARED_SCOPE).size).toBe(0);
    await waitFor(() => expect(sandbox.held.get(`changes/git/shared/web`)?.state).toBe(`done`));
});

it(`brings back no one else's failure, nor one that is not a failure`, async () => {
    const now = Date.now();
    const record = (key: string, more: Partial<Undertaking>): Undertaking => ({
        key,
        id: key,
        what: `Fetch failed`,
        state: `failed`,
        lines: [],
        mine: true,
        startedAt: now,
        updatedAt: now,
        ...more,
    });
    restoreRecordedFailures([
        record(`changes/git/shared/web`, { mine: false, failure: { title: `Fetch failed`, detail: `theirs` } }),
        record(`changes/git/shared/api`, { state: `abandoned` }),
        record(`changes/git/shared/root`, { failure: { title: `Fetch failed`, detail: `mine` } }),
    ]);
    await delivered();
    expect([...actionFailuresIn(SHARED_SCOPE)]).toEqual([[`root`, expect.objectContaining({ action: `Fetch failed`, detail: `mine` })]]);
});
