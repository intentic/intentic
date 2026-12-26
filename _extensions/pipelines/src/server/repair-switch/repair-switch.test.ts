import type { Job, OwnJobPlacement } from "../daemon.js";
import { opt } from "../opt.js";
import { type Carry, carryAutoRepair, mainLinesClaim, repairSwitch } from "./repair-switch.js";

/* The owner's switch for main's repair (2026-12-21): whether the `pipeline-repair` job is on a rung, read from the daemon
   and kept a few seconds; the `autoRepair` setting carried onto that job once; and the claim on main lines, which is
   sent only when the answer is not what the daemon was last told. */

const job = (id: string, on: string | undefined, enabled = true): Job => ({
    id,
    label: id,
    blurb: id,
    kind: "run",
    icon: "wave-pulse",
    setup: "high",
    extension: "intentic.pipelines",
    enabled,
    ...opt("on", on),
});

const logger = { info: () => undefined, warn: () => undefined };

// The daemon as the switch asks it: where the repair job sits, how often it was asked, and whether it answers at all.
interface Ladder {
    on: string | undefined;
    enabled: boolean;
    asked: number;
    down: boolean;
}

const ladder = (carried: Carry = "carried") => {
    const state: Ladder = { on: "high", enabled: true, asked: 0, down: false };
    const on = repairSwitch({
        daemon: {
            jobs: async () => {
                state.asked += 1;
                if (state.down) {
                    throw new Error("the daemon is away");
                }
                return [job("pipeline-fix", undefined), job("pipeline-repair", state.on, state.enabled)];
            },
        },
        logger,
        carried: Promise.resolve(carried),
    });
    return { state, on };
};

// How long an answer is kept.
const KEPT_MS = 5_000;
beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});
const later = (): void => void jest.setSystemTime(Date.now() + KEPT_MS);

test("the switch is the Main CI repair job being on a rung, read once for one frame's asks and again a few seconds later", async () => {
    const { state, on } = ladder();
    expect(await Promise.all([on(), on(), on()])).toEqual([true, true, true]);
    expect(state.asked).toBe(1);
    state.on = undefined;
    expect(await on()).toBe(true);
    later();
    expect(await on()).toBe(false);
    // A job whose extension is switched off serves nobody, wherever it sits.
    Object.assign(state, { on: "high", enabled: false });
    later();
    expect(await on()).toBe(false);
});

test("a read that fails answers what the last one said and is asked again at once; with no answer yet it throws", async () => {
    const { state, on } = ladder();
    state.down = true;
    await expect(on()).rejects.toThrow("the daemon is away");
    Object.assign(state, { down: false, on: undefined });
    expect(await on()).toBe(false);
    Object.assign(state, { down: true, on: "high" });
    later();
    expect(await on()).toBe(false);
    state.down = false;
    expect(await on()).toBe(true);
});

test("an autoRepair the owner switched off and that is not carried yet answers off without asking the ladder", async () => {
    const owed = ladder("off-owed");
    expect(await owed.on()).toBe(false);
    expect(owed.state.asked).toBe(0);
    // A carry that failed where repairs were on leaves the ladder's own answer.
    const left = ladder("left");
    expect(await left.on()).toBe(true);
});

// What the carry is handed: the stored settings, the daemon's door and the mark in the repair record.
interface Carrying {
    marked: boolean;
    readonly placements: OwnJobPlacement[];
    refuse: boolean;
}

const carrying = (stored: Readonly<Record<string, boolean>> | (() => never)) => {
    const state: Carrying = { marked: false, placements: [], refuse: false };
    const carry = (): Promise<Carry> =>
        carryAutoRepair({
            daemon: {
                placeOwnJob: async (placement) => {
                    state.placements.push(placement);
                    if (state.refuse) {
                        throw new Error("FORBIDDEN");
                    }
                },
            },
            store: {
                jobCarried: async () => state.marked,
                markJobCarried: async () => {
                    state.marked = true;
                },
            },
            logger,
            stored: async () => (typeof stored === "function" ? stored() : stored),
        });
    return { state, carry };
};

test("a stored autoRepair off takes the job off the ladder, anything else places it beside Pipeline fixes, once per sandbox", async () => {
    const placed = async (stored: Readonly<Record<string, boolean>>) => {
        const { state, carry } = carrying(stored);
        expect([await carry(), await carry()]).toEqual(["carried", "carried"]);
        return state.placements;
    };
    expect(await placed({ autoRepair: false })).toEqual([{ job: "pipeline-repair" }]);
    expect(await placed({ autoRepair: true, pushFixes: false })).toEqual([{ job: "pipeline-repair", beside: "pipeline-fix" }]);
    expect(await placed({})).toEqual([{ job: "pipeline-repair", beside: "pipeline-fix" }]);
});

test("a carry that fails leaves no mark for the next activation to find, and holds repairs off unless the setting was read as on", async () => {
    const off = carrying({ autoRepair: false });
    off.state.refuse = true;
    expect(await off.carry()).toBe("off-owed");
    expect(off.state.marked).toBe(false);
    off.state.refuse = false;
    expect(await off.carry()).toBe("carried");
    expect(off.state.marked).toBe(true);

    const on = carrying({});
    on.state.refuse = true;
    expect(await on.carry()).toBe("left");

    const unread = carrying(() => {
        throw new Error("the daemon is away");
    });
    expect(await unread.carry()).toBe("off-owed");
    expect(unread.state).toMatchObject({ marked: false, placements: [] });
});

test("the claim is sent at the first ask and again only when the job moved on or off a rung", async () => {
    const claims: boolean[] = [];
    const state = { on: true, refuse: false };
    const claim = mainLinesClaim({
        daemon: {
            claimMainLines: async (claimed) => {
                if (state.refuse) {
                    throw new Error("the daemon is away");
                }
                claims.push(claimed);
            },
        },
        logger,
        repairOnLadder: async () => state.on,
    });
    await Promise.all([claim(), claim(), claim()]);
    expect(claims).toEqual([true]);
    state.on = false;
    await claim();
    await claim();
    expect(claims).toEqual([true, false]);
    // A claim the daemon did not take is sent again at the next ask.
    state.on = true;
    state.refuse = true;
    await expect(claim()).rejects.toThrow("the daemon is away");
    state.refuse = false;
    await claim();
    expect(claims).toEqual([true, false, true]);
});
