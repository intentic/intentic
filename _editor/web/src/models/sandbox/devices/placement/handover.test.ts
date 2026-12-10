import {
    beginHandover,
    type Handover,
    HANDOVER_FLOOR_MS,
    handoverPatienceMs,
    handoverProbeDue,
    handoverReceipt,
    handoverShown,
    handoverStages,
    LEAVING_GRACE_MS,
    PROBE_MARGIN_MS,
    stepHandover,
} from "./handover";
import { MOVE_STARTED } from "./moveSteps";

// Moving the sandbox this page runs in: the gap between the daemon's `handover` and the sandbox answering again, and
// what the page decides once it does.

const AT = 1_700_000_000_000;
const GIB = 1024 ** 3;
const PC = { key: `ada-pc`, name: `ada-pc` };
const BOX = { key: `build-box`, name: `build-box` };

const started = (overrides: Partial<Parameters<typeof beginHandover>[0]> = {}): Handover =>
    beginHandover({
        sandbox: `sbx_1`,
        slug: `sandbox`,
        name: `Fable`,
        from: PC,
        to: BOX,
        progress: { ...MOVE_STARTED, step: `warm`, done: 18 * GIB, total: 18 * GIB, warmed: true },
        bytes: 18 * GIB,
        expectedMs: 20_000,
        at: AT,
        bootedAt: undefined,
        ...overrides,
    });

const run = (handover: Handover, ...events: Parameters<typeof stepHandover>[1][]): Handover => events.reduce(stepHandover, handover);

test(`waits through the old daemon's last answers, the silence, and the return, then reads where it runs`, () => {
    const leaving = started();
    expect(leaving.phase).toBe(`leaving`);
    expect(handoverShown(leaving)).toBe(true);
    // The old daemon still answering before it stops is not the sandbox coming back.
    expect(run(leaving, { kind: `answered`, at: AT + 500 }).phase).toBe(`leaving`);

    const away = run(leaving, { kind: `quiet`, at: AT + 1_000 });
    expect([away.phase, away.quietAt]).toEqual([`away`, AT + 1_000]);
    const checking = run(away, { kind: `answered`, at: AT + 25_000 });
    expect(checking.phase).toBe(`checking`);
    expect(handoverShown(checking)).toBe(true);

    const landed = run(checking, { kind: `located`, on: BOX });
    expect([landed.phase, landed.found]).toEqual([`landed`, BOX]);
    expect(handoverShown(landed)).toBe(false);
    expect(handoverReceipt(landed)).toEqual({ tone: `done`, title: `Fable now runs on build-box`, detail: undefined });
});

test(`says plainly that a move which failed after the handover left it back on the old computer`, () => {
    const back = run(started(), { kind: `quiet`, at: AT + 1_000 }, { kind: `answered`, at: AT + 30_000 }, { kind: `located`, on: PC });
    expect(back.phase).toBe(`returned`);
    expect(handoverReceipt(back)).toEqual({ tone: `problem`, title: `Fable is back on ada-pc`, detail: `The move to build-box didn't finish.` });
});

test(`takes a refusal said before the stop as never having left, and in the move's own words`, () => {
    const refused = run(started(), { kind: `refused`, message: `build-box refused the copy: disk full.` });
    expect([refused.phase, refused.found]).toEqual([`returned`, PC]);
    expect(handoverReceipt(refused)?.detail).toBe(`build-box refused the copy: disk full.`);
    // Once it went quiet, the stream that could carry a refusal is gone: only the return decides.
    expect(run(started(), { kind: `quiet`, at: AT }, { kind: `refused`, message: `late` }).phase).toBe(`away`);
});

test(`reads where it runs if the old daemon never went quiet, and gives the silence back to the outage reading past its patience`, () => {
    expect(run(started(), { kind: `tick`, at: AT + LEAVING_GRACE_MS - 1 }).phase).toBe(`leaving`);
    expect(run(started(), { kind: `tick`, at: AT + LEAVING_GRACE_MS }).phase).toBe(`checking`);

    expect(handoverPatienceMs({ expectedMs: 20_000 })).toBe(HANDOVER_FLOOR_MS);
    expect(handoverPatienceMs({ expectedMs: 10 * 60_000 })).toBe(40 * 60_000);
    const away = run(started(), { kind: `quiet`, at: AT });
    expect(run(away, { kind: `tick`, at: AT + HANDOVER_FLOOR_MS - 1 }).phase).toBe(`away`);
    const overdue = run(away, { kind: `tick`, at: AT + HANDOVER_FLOOR_MS });
    expect(overdue.phase).toBe(`overdue`);
    expect(handoverShown(overdue)).toBe(false);
    expect(handoverReceipt(overdue)).toBeUndefined();
    // Settled is settled: a late answer does not reopen it.
    expect(run(overdue, { kind: `answered`, at: AT + HANDOVER_FLOOR_MS + 1 }).phase).toBe(`overdue`);
});

test(`draws a warm move's copy as done and a cold one's as the stretch it waits through`, () => {
    expect(handoverStages(started()).map((stage) => [stage.key, stage.state, stage.words])).toEqual([
        [`warm`, `done`, `Copied 18 GiB while it ran`],
        [`send`, `now`, `Sending what changed since`],
        [`start`, `next`, `Starting on build-box`],
    ]);
    const cold = started({ progress: undefined, bytes: 6 * GIB });
    expect(handoverStages(cold).map((stage) => [stage.key, stage.state, stage.words])).toEqual([
        [`send`, `now`, `Copying 6.0 GiB`],
        [`start`, `next`, `Starting on build-box`],
    ]);
    const back = run(cold, { kind: `quiet`, at: AT }, { kind: `answered`, at: AT + 1 });
    expect(handoverStages(back).map((stage) => [stage.key, stage.state])).toEqual([
        [`send`, `done`],
        [`start`, `done`],
        [`back`, `now`],
    ]);
});

test(`asks what answers once a gap too short to be heard should be over, and takes a new boot as the return`, () => {
    const leaving = started();
    expect(handoverProbeDue(leaving, AT + 20_000)).toBe(false);
    expect(handoverProbeDue(leaving, AT + 20_000 + PROBE_MARGIN_MS)).toBe(true);
    expect(handoverProbeDue(started({ expectedMs: undefined }), AT + PROBE_MARGIN_MS)).toBe(true);
    expect(handoverProbeDue(run(leaving, { kind: `quiet`, at: AT + 1_000 }), AT + 30_000)).toBe(true);
    expect(handoverProbeDue(run(leaving, { kind: `booted` }), AT + 30_000)).toBe(false);

    // A daemon booted since the handover is back wherever it runs, so the old computer listing it is a failed move.
    const back = run(leaving, { kind: `booted` }, { kind: `located`, on: PC });
    expect(back.phase).toBe(`returned`);

    // With no boot to compare, the old computer still listing it may only mean it has not stopped yet.
    expect(run(leaving, { kind: `located`, on: PC })).toEqual(leaving);
    expect(run(leaving, { kind: `located`, on: undefined })).toEqual(leaving);
    const landed = run(leaving, { kind: `quiet`, at: AT + 1_000 }, { kind: `located`, on: BOX });
    expect(landed.phase).toBe(`landed`);
    expect(handoverReceipt(landed)?.title).toBe(`Fable now runs on build-box`);
});
