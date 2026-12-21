import type { Job, OwnJobPlacement } from "../daemon.js";
import { opt } from "../opt.js";
import { type Carry, carryAutoRepair, mainLinesClaim, repairSwitch, resetRepairSwitch } from "./repair-switch.js";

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

const logger = () => {
    const logged: string[] = [];
    return { logged, info: (_fields: object, message: string) => void logged.push(message), warn: (_fields: object, message: string) => void logged.push(message) };
};

// The daemon as the switch asks it: where the repair job sits, how often it was asked, and whether it answers at all.
interface Ladder {
    on: string | undefined;
    enabled: boolean;
    asked: number;
    down: boolean;
}

const ladder = (carried: Carry = "carried") => {
    const state: Ladder = { on: "high", enabled: true, asked: 0, down: false };
    const log = logger();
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
        logger: log,
        carried: Promise.resolve(carried),
    });
    return { state, on, logged: log.logged };
};

afterEach(() => resetRepairSwitch());

test("the switch is the Main CI repair job being on a rung, whatever rung Pipeline fixes is on", async () => {
    resetRepairSwitch({ memoMs: 0 });
    const { state, on } = ladder();
    expect(await on()).toBe(true);
    state.on = undefined;
    expect(await on()).toBe(false);
    // A job whose extension is switched off serves nobody, wherever it sits.
    state.on = "high";
    state.enabled = false;
    expect(await on()).toBe(false);
});

test("asked several times for one frame, the daemon is read once, and again once the answer is a few seconds old", async () => {
    resetRepairSwitch({ memoMs: 40 });
    const { state, on } = ladder();
    expect(await Promise.all([on(), on(), on()])).toEqual([true, true, true]);
    expect(await on()).toBe(true);
    expect(state.asked).toBe(1);
    state.on = undefined;
    await Bun.sleep(60);
    expect(await on()).toBe(false);
    expect(state.asked).toBe(2);
});

test("a read that fails answers what the last one said and is asked again at once; with no answer yet it throws", async () => {
    resetRepairSwitch({ memoMs: 60_000 });
    const never = ladder();
    never.state.down = true;
    await expect(never.on()).rejects.toThrow("the daemon is away");
    // Not kept: the daemon back, the next ask reads it.
    never.state.down = false;
    expect(await never.on()).toBe(true);

    resetRepairSwitch({ memoMs: 0 });
    const { state, on, logged } = ladder();
    state.on = undefined;
    expect(await on()).toBe(false);
    state.down = true;
    expect(await on()).toBe(false);
    expect(logged).toEqual(["ci repair: where the Main CI repair job sits could not be read; its last answer stands"]);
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
    settingsRead: number;
    refuse: boolean;
}

const carrying = (stored: Readonly<Record<string, boolean>>, marked = false) => {
    const state: Carrying = { marked, placements: [], settingsRead: 0, refuse: false };
    const log = logger();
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
            logger: log,
            stored: async () => {
                state.settingsRead += 1;
                return stored;
            },
        });
    return { state, carry, logged: log.logged };
};

test("a stored autoRepair off takes the job off the ladder, anything else places it beside Pipeline fixes, and the mark is written after", async () => {
    const off = carrying({ autoRepair: false });
    expect(await off.carry()).toBe("carried");
    expect(off.state).toMatchObject({ marked: true, placements: [{ job: "pipeline-repair" }] });

    const on = carrying({ autoRepair: true, pushFixes: false });
    expect(await on.carry()).toBe("carried");
    expect(on.state).toMatchObject({ marked: true, placements: [{ job: "pipeline-repair", beside: "pipeline-fix" }] });

    const never = carrying({});
    expect(await never.carry()).toBe("carried");
    expect(never.state.placements).toEqual([{ job: "pipeline-repair", beside: "pipeline-fix" }]);
});

test("once the mark is written the stored setting is never read again and nothing is arranged", async () => {
    const { state, carry } = carrying({ autoRepair: false });
    await carry();
    expect(await carry()).toBe("carried");
    expect(state).toMatchObject({ settingsRead: 1, placements: [{ job: "pipeline-repair" }] });
});

test("a carry the daemon refuses leaves no mark and is logged: off-owed where the setting was off, left where it was on", async () => {
    const off = carrying({ autoRepair: false });
    off.state.refuse = true;
    expect(await off.carry()).toBe("off-owed");
    expect(off.state.marked).toBe(false);
    expect(off.logged).toEqual(["ci repair: the autoRepair setting could not be carried onto the Main CI repair job; the next activation tries again"]);
    // The next activation tries again, and makes it.
    off.state.refuse = false;
    expect(await off.carry()).toBe("carried");
    expect(off.state).toMatchObject({ marked: true, placements: [{ job: "pipeline-repair" }, { job: "pipeline-repair" }] });

    const on = carrying({});
    on.state.refuse = true;
    expect(await on.carry()).toBe("left");
    expect(on.state.marked).toBe(false);
});

test("settings that cannot be read are held as off: nothing is arranged, and repairs stay off until the next activation", async () => {
    const state = { marked: false, placements: 0 };
    const carried = await carryAutoRepair({
        daemon: {
            placeOwnJob: async () => {
                state.placements += 1;
            },
        },
        store: {
            jobCarried: async () => state.marked,
            markJobCarried: async () => {
                state.marked = true;
            },
        },
        logger: logger(),
        stored: async () => {
            throw new Error("the daemon is away");
        },
    });
    expect(carried).toBe("off-owed");
    expect(state).toEqual({ marked: false, placements: 0 });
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
        logger: logger(),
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
