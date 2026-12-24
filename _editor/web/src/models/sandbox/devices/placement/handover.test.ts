import { type Handover, HANDOVER_FLOOR_MS, handoverPatience, handoverProbeDue } from "./handover";
import { MOVE_STARTED } from "./moveSteps";

// Moving the sandbox this page runs in: how long the gap between the daemon's `handover` and the sandbox answering again
// is given, and how it is drawn. Following it is features/sandbox/placement/moveReturn.test.ts's.

const AT = 1_700_000_000_000;
const GIB = 1024 ** 3;

const started = (overrides: Partial<Handover> = {}): Handover => ({
    slug: `sandbox`,
    name: `Fable`,
    from: { key: `ada-pc`, name: `ada-pc` },
    to: { key: `build-box`, name: `build-box` },
    progress: { ...MOVE_STARTED, step: `warm`, done: 18 * GIB, total: 18 * GIB, warmed: true },
    bytes: 18 * GIB,
    expectedMs: 20_000,
    bootedAt: undefined,
    quietAt: undefined,
    at: { phase: `leaving`, work: `over`, wentDown: false, startedAt: AT, since: AT },
    ...overrides,
});

test(`waits for what crosses the network: four times the plan's estimate, and never under the floor`, () => {
    expect(handoverPatience({ expectedMs: 20_000 }).away).toBe(HANDOVER_FLOOR_MS);
    expect(handoverPatience({ expectedMs: 10 * 60_000 }).away).toBe(40 * 60_000);
    expect(handoverPatience({ expectedMs: undefined }).away).toBe(30 * 60_000);
});

test(`asks what answers once a gap too short to be heard should be over`, () => {
    expect(handoverProbeDue(started(), AT + 20_000)).toBe(false);
    expect(handoverProbeDue(started(), AT + 25_000)).toBe(true);
    expect(handoverProbeDue(started({ expectedMs: undefined }), AT + 5_000)).toBe(true);
});
