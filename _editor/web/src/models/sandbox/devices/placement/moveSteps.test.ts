import type { SandboxMoveLine, SandboxMovePlanAnswer } from "@intentic/sandbox-contract/schemas/device-move";
import { foldMoveLine, idleChoice, MOVE_STARTED, type MoveProgress, moveShare } from "./moveSteps";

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

test(`offers When idle only for a warm move of a running sandbox`, () => {
    expect(idleChoice(plan())).toBe(true);
    expect(idleChoice(plan({ warm: false }))).toBe(false);
    expect(idleChoice(plan({ running: false }))).toBe(false);
});

const progress = (step: string, side: `source` | `target` | `daemon` = `source`, extra: Partial<Extract<SandboxMoveLine, { kind: `progress` }>> = {}) =>
    ({ kind: `progress`, side, step, ...extra }) as const;

const fold = (...lines: ReturnType<typeof progress>[]): MoveProgress => lines.reduce((at, line) => foldMoveLine(at, line, `build-box`), MOVE_STARTED);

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
