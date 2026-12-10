import type { SandboxMoveLine, SandboxMovePlanAnswer } from "@intentic/sandbox-contract/schemas/device-move";
import { foldMoveLine, idleChoice, MOVE_STARTED, type MoveProgress, movePhase, moveShare, planWords } from "./moveSteps";

// What the strip says before the press, and what a card says while its move runs.

const GIB = 1024 ** 3;
type PlanOk = Extract<SandboxMovePlanAnswer, { ok: true }>;

const plan = (overrides: Partial<PlanOk> = {}): PlanOk => ({
    ok: true,
    slug: `docs`,
    label: `docs`,
    from: { hostId: `pc`, name: `ada-pc` },
    to: { hostId: `server`, name: `build-box` },
    bytes: 18 * GIB,
    running: true,
    warm: true,
    base: false,
    self: false,
    offlineMs: 20_000,
    ...overrides,
});

test(`says a warm move keeps it running while it copies, then how long it is offline`, () => {
    expect(planWords(plan())).toEqual({
        lead: `It keeps running while 18 GiB copies, then it's offline for about 20s.`,
        net: `ada-pc keeps a stopped copy for 7 days, so you can move it back.`,
    });
});

test(`says a cold move is offline for the whole copy`, () => {
    expect(planWords(plan({ warm: false, offlineMs: 360_000 })).lead).toBe(`It's offline for the whole copy of 18 GiB, about 6m.`);
});

test(`says only the changes cross to a computer keeping its copy, and that the page reconnects when it is this one`, () => {
    expect(planWords(plan({ base: true, self: true, offlineMs: undefined })).lead).toBe(
        `Only what changed since it left crosses, then it goes offline for the last changes. You're in it: this page reconnects by itself.`,
    );
});

test(`offers When idle only for a warm move of a running sandbox`, () => {
    expect(idleChoice(plan())).toBe(true);
    expect(idleChoice(plan({ warm: false }))).toBe(false);
    expect(idleChoice(plan({ running: false }))).toBe(false);
});

const progress = (step: string, side: `source` | `target` | `daemon` = `source`, extra: Partial<Extract<SandboxMoveLine, { kind: `progress` }>> = {}) =>
    ({ kind: `progress`, side, step, ...extra }) as const;

const fold = (...lines: ReturnType<typeof progress>[]): MoveProgress => lines.reduce((at, line) => foldMoveLine(at, line, `build-box`), MOVE_STARTED);

test(`says the step and its bar, still running until the stop and offline after it`, () => {
    const warm = fold(progress(`plan`), progress(`warm`, `source`, { done: 4 * GIB, total: 16 * GIB }));
    expect(warm.words).toBe(`Copying while it runs`);
    expect(moveShare(warm)).toBe(0.25);
    expect(movePhase(warm, true)).toBe(`Still running`);
    const stopped = foldMoveLine(warm, progress(`stopping`), `build-box`);
    expect(stopped.offline).toBe(true);
    expect(moveShare(stopped)).toBeUndefined();
    expect(movePhase(stopped, true)).toBe(`Offline`);
    // Running again on the other computer: neither offline nor "still running" there.
    const moved = foldMoveLine(stopped, progress(`moved`, `target`), `build-box`);
    expect(moved.offline).toBe(false);
    expect(movePhase(moved, true)).toBeUndefined();
});

test(`lets the target's receiving move the source's sending bar without changing the words`, () => {
    const warm = progress(`warm`, `source`, { done: 10, total: 10 });
    const sending = fold(warm, progress(`stopping`), progress(`sending`, `source`, { done: 1, total: 10 }), progress(`receiving`, `target`, { done: 6, total: 10 }));
    expect(sending.words).toBe(`Copying what's left`);
    // A cold move copied nothing while it ran, so what it sends after the stop is all of it.
    expect(fold(progress(`stopping`), progress(`sending`, `source`, { done: 1, total: 10 })).words).toBe(`Copying it to build-box`);
    expect(moveShare(sending)).toBe(0.6);
});

test(`names the other computer, keeps a newer ic's unknown step in its own words, and hears the daemon's handover`, () => {
    expect(fold(progress(`starting`, `target`)).words).toBe(`Starting on build-box`);
    expect(fold(progress(`defragmenting`, `source`, { text: `Packing layers` })).words).toBe(`Packing layers`);
    const handover = fold(progress(`warm`), progress(`handover`, `daemon`));
    expect(handover.handover).toBe(true);
    expect(handover.words).toBe(`Handing over: this page reconnects by itself`);
});
