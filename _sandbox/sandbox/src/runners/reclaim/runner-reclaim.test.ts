import { runnerDockerPrunes } from "../../capabilities/handlers/docker-prune.js";
import { HOUR_MS } from "../../system/chore-clock.js";
import type { TreeState } from "../offload/offload-trees.js";
import {
    type CacheFile,
    cacheCapOf,
    cacheFilesToTrim,
    handedBack,
    reclaimRunner,
    reclaimStage,
    type RunnerReclaimDeps,
    SCCACHE_IDLE_CAP_BYTES,
    treesToDrop,
} from "./runner-reclaim.js";

// A runner gives back what its parent stopped using: each rule keeps whatever is in use or was used within the window.

const DAY = 24 * HOUR_MS;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const GB = 1024 ** 3;

const tree = (name: string, repo: string, usedDaysAgo: number, busy = false): TreeState => ({
    repo,
    tree: `/history/offload/${name}`,
    lastUsedAt: NOW - usedDaysAgo * DAY,
    busy,
});

describe("where a runner stands", () => {
    test("working while anything runs, however long since the parent last sent something", () => {
        expect(reclaimStage({ working: true, lastUsedAt: 0, now: NOW, idleMs: DAY })).toBe("working");
    });

    test("recent within the window, idle past it, long idle past three windows", () => {
        expect(reclaimStage({ working: false, lastUsedAt: NOW - DAY + 1, now: NOW, idleMs: DAY })).toBe("recent");
        expect(reclaimStage({ working: false, lastUsedAt: NOW - DAY, now: NOW, idleMs: DAY })).toBe("idle");
        expect(reclaimStage({ working: false, lastUsedAt: NOW - 3 * DAY, now: NOW, idleMs: DAY })).toBe("long");
    });

    test("a window of zero never reclaims", () => {
        expect(reclaimStage({ working: false, lastUsedAt: 0, now: NOW, idleMs: 0 })).toBe("recent");
    });
});

describe("offload trees", () => {
    // omen's intentic runner on 2026-12-06, a day and a half after its last line.
    const omen = [tree("intentic", "intentic", 1.5), tree("intentic~2", "intentic", 2), tree("root", "root", 4), tree("root~2", "root", 1.5)];

    test("an idle runner keeps each repo's most recently used tree and drops the rest", () => {
        expect(treesToDrop(omen, "idle", NOW, DAY).map((dropped) => dropped.tree)).toEqual(["/history/offload/intentic~2", "/history/offload/root"]);
    });

    test("a long idle runner drops them all", () => {
        expect(treesToDrop(omen, "long", NOW, DAY)).toHaveLength(4);
    });

    test("never a tree a line holds, nor one used within the window, and nothing while the runner is in use", () => {
        const trees = [tree("intentic", "intentic", 5, true), tree("intentic~2", "intentic", 0.5), tree("intentic~3", "intentic", 5)];
        // The busy one is the warmest; the one used half a day ago stays as recent.
        expect(treesToDrop(trees, "long", NOW, DAY).map((dropped) => dropped.tree)).toEqual(["/history/offload/intentic~3"]);
        expect(treesToDrop(omen, "recent", NOW, DAY)).toEqual([]);
        expect(treesToDrop(omen, "working", NOW, DAY)).toEqual([]);
    });
});

describe("the compiler cache", () => {
    const file = (name: string, gb: number, usedDaysAgo: number): CacheFile => ({ path: `/history/cache/sccache/${name}`, size: gb * GB, mtimeMs: NOW - usedDaysAgo * DAY });

    test("an idle runner keeps the most recently used crates up to the cap and trims the rest", () => {
        const files = [file("old", 1, 9), file("newest", 1.5, 2), file("older", 1, 5)];
        expect(cacheFilesToTrim(files, SCCACHE_IDLE_CAP_BYTES, NOW, DAY).map((trimmed) => trimmed.path)).toEqual([
            "/history/cache/sccache/older",
            "/history/cache/sccache/old",
        ]);
    });

    test("a file used within the window stays whatever the cap, a long idle cap of zero included", () => {
        const files = [file("today", 3, 0.5), file("stale", 1, 4)];
        expect(cacheFilesToTrim(files, 0, NOW, DAY).map((trimmed) => trimmed.path)).toEqual(["/history/cache/sccache/stale"]);
    });

    test("is capped only on an idle runner, and emptied on a long idle one", () => {
        expect(cacheCapOf("recent")).toBeUndefined();
        expect(cacheCapOf("working")).toBeUndefined();
        expect(cacheCapOf("idle")).toBe(SCCACHE_IDLE_CAP_BYTES);
        expect(cacheCapOf("long")).toBe(0);
    });
});

describe("the runner's docker engine", () => {
    test("prunes each buildx builder's cache first, then only what no container uses", () => {
        const prunes = runnerDockerPrunes(["default", "intentic-os", "intentic-os", ""]).map((prune) => prune.args.join(" "));
        expect(prunes).toEqual([
            "buildx prune --builder intentic-os --all --force",
            "container prune --force --filter until=24h",
            "image prune --all --force",
            "volume prune --all --force",
            "builder prune --all --force",
        ]);
        // Nothing forced off a running container: no removal by id, no stop, no system-wide prune.
        expect(prunes.some((args) => /\b(rm|rmi|stop|kill|system)\b/u.test(args))).toBe(false);
    });
});

describe("whether the parent holds a conversation's work", () => {
    const nowhere = (id: string, repo: string): string => `/nowhere/worktrees/${id}/${repo}`;

    test("not while a turn of it runs here, or one finished that the parent has not collected", async () => {
        for (const state of ["live", "finished"] as const) {
            expect(await handedBack({ held: () => ({ state, events: 1, acked: 0 }), worktreeDir: nowhere }, "sub-a", [{ repo: "root" }])).toBe(false);
        }
    });

    test("a conversation with no checkout left here holds nothing the parent lacks", async () => {
        expect(await handedBack({ held: () => ({ state: "none", events: 0, acked: 0 }), worktreeDir: nowhere }, "sub-a", [{ repo: "root" }])).toBe(true);
    });
});

describe("one reclaim pass", () => {
    const calls = () => {
        const done: string[] = [];
        const record = (what: string) => async (): Promise<void> => void done.push(what);
        return { done, record };
    };

    const depsOf = (overrides: Partial<RunnerReclaimDeps>, done: string[]): RunnerReclaimDeps => ({
        isRunner: () => true,
        working: () => false,
        lastConversationAt: () => NOW - 2 * DAY,
        idleHours: async () => 24,
        trees: {
            trees: async () => [tree("intentic", "intentic", 2), tree("intentic~2", "intentic", 2.5)],
            drop: async (path) => {
                done.push(`drop ${path}`);
                return true;
            },
        },
        sccacheDir: "/nowhere/sccache",
        programs: async () => [],
        checkouts: async (_now, quietMs) => {
            done.push(`checkouts ${String(quietMs / HOUR_MS)}h`);
            return ["sub-a"];
        },
        leftovers: async (keepMs) => {
            done.push(`leftovers ${String(keepMs / HOUR_MS)}h`);
            return 3;
        },
        sessions: async (coldMs) => void done.push(`sessions ${String(coldMs / HOUR_MS)}h`),
        docker: async () => {
            done.push("docker");
            return true;
        },
        logger: { info: () => undefined, warn: () => undefined },
        now: () => NOW,
        ...overrides,
    });

    test("does nothing on a sandbox that is no runner, whatever it holds", async () => {
        const { done } = calls();
        const pass = await reclaimRunner(depsOf({ isRunner: () => false, lastConversationAt: () => 0 }, done));
        expect(pass.trees).toEqual([]);
        expect(done).toEqual([]);
    });

    test("does nothing while a turn runs, a tree is held or the parent used the runner within the window", async () => {
        for (const overrides of [
            { working: () => true },
            { lastConversationAt: () => NOW - HOUR_MS },
            { trees: { trees: async () => [tree("intentic", "intentic", 5, true)], drop: async () => true } },
        ] satisfies Partial<RunnerReclaimDeps>[]) {
            const { done } = calls();
            expect((await reclaimRunner(depsOf(overrides, done))).stage).not.toMatch(/idle|long/u);
            expect(done).toEqual([]);
        }
    });

    test("on an idle runner runs every rule by the window, and prunes the engine once per quiet spell", async () => {
        const { done } = calls();
        const pruned = {};
        const deps = depsOf({}, done);
        const pass = await reclaimRunner(deps, pruned);
        expect(pass).toMatchObject({ stage: "idle", trees: ["/history/offload/intentic~2"], checkouts: ["sub-a"], leftovers: 3 });
        expect(done).toEqual(["drop /history/offload/intentic~2", "checkouts 24h", "leftovers 24h", "sessions 24h", "docker"]);
        await reclaimRunner(deps, pruned);
        expect(done.filter((what) => what === "docker")).toHaveLength(1);
    });

    test("a tree a line took meanwhile is refused by the pool and not counted as dropped", async () => {
        const { done } = calls();
        const pass = await reclaimRunner(depsOf({ trees: { trees: async () => [tree("a", "a", 2), tree("b", "a", 3)], drop: async () => false } }, done));
        expect(pass.trees).toEqual([]);
    });

    test("a failing rule leaves the others running", async () => {
        const { done } = calls();
        const pass = await reclaimRunner(
            depsOf(
                {
                    checkouts: async () => {
                        throw new Error("git is locked");
                    },
                },
                done,
            ),
        );
        expect(pass.checkouts).toEqual([]);
        expect(done).toContain("leftovers 24h");
        expect(done).toContain("docker");
    });

    describe("when its host wants its disk back", () => {
        const rejection = { slug: "runner-omen", since: NOW - 60_000, reason: "omen's C: drive is under the 95 GB it keeps for its owner." };

        test("gives back at once everything a long idle runner does, without waiting for the window", async () => {
            const { done } = calls();
            const pruned = {};
            // Used an hour ago: well within the idle window, which the host's trigger does not wait for.
            const deps = depsOf({ rejected: async () => rejection, lastConversationAt: () => NOW - HOUR_MS }, done);
            const pass = await reclaimRunner(deps, pruned);
            expect(pass).toMatchObject({ trigger: "host", stage: "long", trees: ["/history/offload/intentic", "/history/offload/intentic~2"], checkouts: ["sub-a"], leftovers: 3 });
            expect(done).toEqual(["drop /history/offload/intentic", "drop /history/offload/intentic~2", `checkouts ${String(1 / HOUR_MS)}h`, "leftovers 0h", "sessions 0h", "docker"]);
            await reclaimRunner(deps, pruned);
            expect(done.filter((what) => what === "docker")).toHaveLength(1);
        });

        test("never what is in use: a tree a line holds stays, and what cannot tell waits while a turn runs", async () => {
            const { done } = calls();
            const held = {
                trees: async () => [tree("intentic", "intentic", 0, true), tree("intentic~2", "intentic", 0)],
                drop: async (path: string) => {
                    done.push(`drop ${path}`);
                    return true;
                },
            };
            const pass = await reclaimRunner(depsOf({ rejected: async () => rejection, working: () => true, trees: held }, done));
            expect(pass.trees).toEqual(["/history/offload/intentic~2"]);
            // Checkouts are still swept: the sweep itself skips a conversation that runs, and work the parent lacks.
            expect(done).toEqual(["drop /history/offload/intentic~2", `checkouts ${String(1 / HOUR_MS)}h`]);
        });

        test("frees what the disk-pressure watch would have on the drive's behalf, all it may, and only on the host's trigger", async () => {
            const ran: Array<[string, boolean]> = [];
            const relief = (name: string, removed: number) => ({
                name,
                free: async (enough: () => Promise<boolean>) => {
                    ran.push([name, await enough()]);
                    return removed;
                },
            });
            const reliefs = [relief("settled checkouts' build output", 4), relief("base checkouts", 1)];
            const { done } = calls();
            // While a turn runs too: each relief keeps what is in use itself.
            const pass = await reclaimRunner(depsOf({ rejected: async () => rejection, working: () => true, reliefs }, done));
            expect(pass.relieved).toBe(5);
            expect(ran).toEqual([
                ["settled checkouts' build output", false],
                ["base checkouts", false],
            ]);
            // The idle trigger leaves them to the pressure watch, which still watches this runner's own volume.
            ran.length = 0;
            expect((await reclaimRunner(depsOf({ reliefs }, calls().done))).relieved).toBe(0);
            expect(ran).toEqual([]);
        });

        test("goes back to the idle rules once the host lifts it", async () => {
            const { done } = calls();
            const pass = await reclaimRunner(depsOf({ rejected: async () => undefined, lastConversationAt: () => NOW - HOUR_MS }, done));
            expect(pass).toMatchObject({ trigger: "idle", stage: "recent" });
            expect(done).toEqual([]);
        });
    });
});
