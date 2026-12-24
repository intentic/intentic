import type { LandStanding } from "../land/standing.js";
import { isolatedAgent } from "../registry/agents-store.testing.js";
import type { PersistedAgent } from "../registry/agents-store.js";
import { stoppedUnlanded, unlandedBefore, unlandedWorkChore } from "./fleet-left-off.js";

const NOW = 1_800_000_000_000;
const DAY_AGO = NOW - 25 * 3_600_000;

const deps = (standing: LandStanding, running = false) => ({
    agents: { standingOf: () => standing },
    conversations: { running: () => running },
});

// 2026-11-19: stopped, unlanded work sat on its branch until the owner happened to remember it.
test("work ready or refused to land, idle past the window, is forgotten work; work done, running, recent or a parent's to land is not", () => {
    const stopped = isolatedAgent([], { id: "jet-dewt", updatedAt: DAY_AGO });
    const child = isolatedAgent([], { id: "bison-gbq3", updatedAt: DAY_AGO, placement: { kind: "worktree", branch: "agent/bison-gbq3", repos: [], parent: "jet-dewt" } });
    const before = unlandedBefore(24, NOW);
    for (const [standing, forgotten] of [["ready", true], ["conflict", true], ["landed", false], ["idle", false]] as const) {
        expect(stoppedUnlanded(deps(standing), stopped, before)).toBe(forgotten);
    }
    expect(stoppedUnlanded(deps("ready", true), stopped, before)).toBe(false);
    expect(stoppedUnlanded(deps("ready"), { ...stopped, updatedAt: NOW - 3_600_000 }, before)).toBe(false);
    expect(stoppedUnlanded(deps("ready"), child, before)).toBe(false);
});

test("once a day the operators are told how much live work sits stopped and never landed, and nothing when none does", async () => {
    const entries: readonly PersistedAgent[] = [
        isolatedAgent([], { id: "jet-dewt", updatedAt: DAY_AGO }),
        isolatedAgent([], { id: "bison-gbq3", updatedAt: DAY_AGO, archivedAt: DAY_AGO }),
        isolatedAgent([], { id: "rhino-pvf5", updatedAt: NOW - 60_000 }),
    ];
    const told: [number, number][] = [];
    const chore = (standing: LandStanding) =>
        unlandedWorkChore({
            agents: { ids: () => entries.map((entry) => entry.id), entry: (id) => entries.find((entry) => entry.id === id), standingOf: () => standing },
            conversations: { running: () => false },
            tell: async (count, hours) => {
                told.push([count, hours]);
            },
            logger: { info: () => undefined },
            now: () => NOW,
        });
    expect(chore("ready").everyMs).toBe(24 * 3_600_000);
    await chore("ready").run();
    // The archived one and the one touched a minute ago are not counted.
    expect(told).toEqual([[1, 24]]);
    await chore("landed").run();
    expect(told).toEqual([[1, 24]]);
});
