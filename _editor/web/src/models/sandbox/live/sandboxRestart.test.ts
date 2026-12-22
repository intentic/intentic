import "@intentic/testing/dom";
import { nextTick } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { restartFinished } from "../../../workbench/operations/operationRestarts";
import { forgetOperations, type HeldOperation, holdOperation, type RestartEnding, startOperation } from "../../../workbench/operations/operations";
import { restartExpected, restartRunning, restartWaiting } from "./sandboxRestart";

// What the surfaces outside a restart's own card are told, read off the runs that end in one. How a restart outlives its
// run and its page is operationRestarts.test.ts's.

const quiet = { title: `Restarting onto the image you built`, detail: `About half a minute, then this page reconnects.` };
const run = (over: Partial<RestartEnding> = {}, key = `sandbox/work/checkout-rebuild`, what = `Rebuilding from your checkout`): HeldOperation =>
    holdOperation(key, { what, endsInRestart: { quiet, ...over } });
const ended = async (held: HeldOperation): Promise<void> => {
    held.end();
    await nextTick();
};

const before = activeSandboxId.value;
beforeEach(() => {
    localStorage.clear();
    activeSandboxId.value = `sbx-1`;
});

afterEach(() => {
    forgetOperations();
    localStorage.clear();
    activeSandboxId.value = before;
});

it(`says nothing about a sandbox nobody has asked anything of`, () => {
    holdOperation(`agents/one/land`, { what: `Landing` });
    expect(restartExpected(`sbx-1`)).toBeUndefined();
    expect(restartRunning(`sbx-1`)).toBeUndefined();
    expect(restartExpected(undefined)).toBeUndefined();
});

it(`carries the work while it runs and forgets it the moment it ends`, async () => {
    const held = run();
    expect(restartRunning(`sbx-1`)).toBe(`Rebuilding from your checkout`);
    expect(restartExpected(`sbx-1`)?.quiet).toEqual(quiet);
    await ended(held);
    expect(restartRunning(`sbx-1`)).toBeUndefined();
    expect(restartExpected(`sbx-1`)).toBeUndefined();
});

it(`stops calling held work running while it waits on its owner, and says what it waits for`, async () => {
    const held = run();
    held.facts({ endsInRestart: { quiet, waits: `Image built · waiting for you to restart` } });
    expect(restartRunning(`sbx-1`)).toBeUndefined();
    expect(restartWaiting(`sbx-1`)).toBe(`Image built · waiting for you to restart`);
    expect(restartWaiting(`sbx-2`)).toBeUndefined();
    held.facts({ endsInRestart: { quiet } });
    expect(restartWaiting(`sbx-1`)).toBeUndefined();
    expect(restartRunning(`sbx-1`)).toBe(`Rebuilding from your checkout`);
    held.facts({ endsInRestart: { quiet, waits: `Image built · waiting for you to restart` } });
    await ended(held);
    expect(restartWaiting(`sbx-1`)).toBeUndefined();
});

// 2026-12-22: a rebuild held at its gate for seven hours, and a tunnel that dropped six times in eight minutes. Each drop
// was called the restart.
it(`explains no silence with work whose restart cannot happen yet, which runs all the same`, () => {
    const held = run({ notYet: true });
    expect(restartExpected(`sbx-1`)).toBeUndefined();
    expect(restartRunning(`sbx-1`)).toBe(`Rebuilding from your checkout`);
    held.facts({ endsInRestart: { quiet, notYet: false } });
    expect(restartExpected(`sbx-1`)?.quiet).toEqual(quiet);
});

it(`counts runs rather than listing them`, () => {
    run();
    run({}, `sandbox/work/swap`, `Updating this sandbox`);
    expect(restartRunning(`sbx-1`)).toBe(`2 running`);
});

it(`never lets one sandbox's rebuild explain another's silence, wherever it was pressed`, () => {
    run();
    expect(restartExpected(`sbx-2`)).toBeUndefined();
    // The switcher rolls any of the owner's sandboxes back, not only the one on screen.
    run({ sandbox: `sbx-3` }, `sandbox/hosted-rollback/sbx-3`, `Rolling this sandbox back`);
    expect(restartExpected(`sbx-3`)?.what).toBe(`Rolling this sandbox back`);
    expect(restartRunning(`sbx-1`)).toBe(`Rebuilding from your checkout`);
});

it(`answers with the newest, since that is the one the reader is waiting on`, () => {
    jest.useFakeTimers();
    try {
        run({ quiet: { title: `Restarting onto the update`, detail: `Half a minute.` } }, `sandbox/work/swap`);
        jest.advanceTimersByTime(1_000);
        run();
        expect(restartExpected(`sbx-1`)?.quiet.title).toBe(quiet.title);
    } finally {
        jest.useRealTimers();
    }
});

it(`goes on saying a restart that was only asked for, until the sandbox answers`, async () => {
    await startOperation(`gates/recovery/restart`, {
        what: `Restarting it`,
        failed: `No`,
        quiet: true,
        endsInRestart: { quiet, untilAnswered: true, fromPress: true },
        task: async () => {},
    });
    expect(restartRunning(`sbx-1`)).toBe(`Restarting it`);
    // No longer from the press: over a sandbox that never drops, a card said from it could stand forever.
    expect(restartExpected(`sbx-1`)?.fromPress).toBe(false);
    restartFinished(`sbx-1`);
    expect(restartExpected(`sbx-1`)).toBeUndefined();
});
