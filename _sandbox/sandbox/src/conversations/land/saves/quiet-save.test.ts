import type { Rule, SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createQuietSave, QUIET_SAVE_MS, quietSaveRefusal, type QuietSaveDeps, type RepoSaved, repoOfPath } from "./quiet-save.js";

// The quiet save's decisions over stand-in repos: when a quiet moment comes, which repos it saves, and what holds one
// back. What a repo's save commits is quiet-save.integration.test.ts's.

const VERSION: Rule = { id: "auto-version", label: "Version lands", moment: "agent.landed", action: { kind: "builtin", name: "version-landed" }, enabled: true };

interface World {
    mode: SandboxSettings["mode"];
    rules: Rule[];
    turn: boolean;
    // What each repo's save answers; saved when unset.
    answer: (repo: string) => RepoSaved;
    readonly tried: string[];
}

const harness = () => {
    const world: World = { mode: "hands-off", rules: [VERSION], turn: false, answer: () => ({ kind: "saved" }), tried: [] };
    const deps: QuietSaveDeps = {
        settings: async () => ({ mode: world.mode, rules: world.rules }),
        mainTreeTurnRunning: () => world.turn,
        repos: async () => ["site", "site/vendor"],
        saveRepo: async (repo) => {
            world.tried.push(repo);
            return world.answer(repo);
        },
        logger: { info: () => undefined, warn: () => undefined, debug: () => undefined },
    };
    const saver = createQuietSave(deps);
    return { world, saver };
};

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

test("saves once the main tree has had no write for the whole window, each write opening it again", async () => {
    const { world, saver } = harness();
    saver.changed(["notes.md"]);
    await advanceTimersByTimeAsync(QUIET_SAVE_MS - 30_000);
    saver.changed(["notes.md"]);
    await advanceTimersByTimeAsync(QUIET_SAVE_MS - 1);
    expect(world.tried).toEqual([]);
    await advanceTimersByTimeAsync(1);
    expect(world.tried).toEqual(["root"]);
    // Saved, nothing is owed: a later window with no write in between finds nothing to try.
    await saver.save();
    expect(world.tried).toEqual(["root"]);
    saver.stop();
});

test("saves the repos the writes fell in, the deepest that holds each, and every repo for a write nobody named", async () => {
    expect(repoOfPath("site/vendor/lib.js", ["site", "site/vendor"])).toBe("site/vendor");
    expect(repoOfPath("site/index.html", ["site", "site/vendor"])).toBe("site");
    expect(repoOfPath("sitemap.xml", ["site"])).toBe("root");

    const { world, saver } = harness();
    saver.changed(["site/index.html", "site/about.html"]);
    expect(await saver.save()).toEqual({ saved: ["site"], held: [] });
    saver.changed([]);
    await saver.save();
    expect(world.tried).toEqual(["site", "root", "site", "site/vendor"]);
    saver.stop();
});

test("a hands-on sandbox, or a hands-off one whose version rule is off, saves nothing and owes nothing after", async () => {
    expect(quietSaveRefusal({ mode: "hands-off", rules: [VERSION] })).toBeUndefined();
    expect(quietSaveRefusal({ mode: "hands-on", rules: [VERSION] })).toBe("hands-on");
    expect(quietSaveRefusal({ mode: "hands-off", rules: [{ ...VERSION, enabled: false }] })).toBe("rule-off");

    const { world, saver } = harness();
    world.mode = "hands-on";
    saver.changed(["notes.md"]);
    expect(await saver.save()).toEqual({ skipped: "hands-on", saved: [], held: [] });
    world.mode = "hands-off";
    world.rules = [];
    saver.changed(["notes.md"]);
    expect(await saver.save()).toEqual({ skipped: "rule-off", saved: [], held: [] });
    world.rules = [VERSION];
    await saver.save();
    expect(world.tried).toEqual([]);
    saver.stop();
});

test("never saves while a main-tree turn runs, and saves a quiet window after it settles", async () => {
    const { world, saver } = harness();
    world.turn = true;
    saver.changed(["notes.md"]);
    await advanceTimersByTimeAsync(QUIET_SAVE_MS);
    expect(world.tried).toEqual([]);

    world.turn = false;
    saver.turnSettled();
    await advanceTimersByTimeAsync(QUIET_SAVE_MS - 1);
    expect(world.tried).toEqual([]);
    await advanceTimersByTimeAsync(1);
    expect(world.tried).toEqual(["root"]);
    saver.stop();
});

test("a turn that begins partway stops the save there, and the repos it did not reach wait for the turn", async () => {
    const { world, saver } = harness();
    world.answer = () => {
        world.turn = true;
        return { kind: "saved" };
    };
    saver.changed(["site/index.html", "notes.md"]);
    expect(await saver.save()).toEqual({ skipped: "turn-running", saved: ["site"], held: [] });
    world.turn = false;
    world.answer = () => ({ kind: "saved" });
    saver.turnSettled();
    await advanceTimersByTimeAsync(QUIET_SAVE_MS);
    expect(world.tried).toEqual(["site", "root"]);
    saver.stop();
});

test("a repo halted mid-merge is skipped, and tried again at the next quiet moment", async () => {
    const { world, saver } = harness();
    world.answer = (repo) => (repo === "root" ? { kind: "operation-open", operation: "merge" } : { kind: "saved" });
    saver.changed(["notes.md"]);
    expect(await saver.save()).toEqual({ saved: [], held: [{ repo: "root", reason: "operation-open" }] });

    world.answer = () => ({ kind: "saved" });
    saver.changed(["site/index.html"]);
    await advanceTimersByTimeAsync(QUIET_SAVE_MS);
    expect(world.tried.toSorted()).toEqual(["root", "root", "site"]);
    saver.stop();
});

test("a repo a land still owes its version commit in waits for that commit, then for a quiet window", async () => {
    const { world, saver } = harness();
    const { promise: committed, resolve: commit } = Promise.withResolvers<void>();
    world.answer = () => ({ kind: "land-pending", settled: committed });
    saver.changed(["notes.md"]);
    await advanceTimersByTimeAsync(QUIET_SAVE_MS);
    expect(world.tried).toEqual(["root"]);

    // Nothing more is tried until the land's commit is made.
    world.answer = () => ({ kind: "saved" });
    await advanceTimersByTimeAsync(QUIET_SAVE_MS * 3);
    expect(world.tried).toEqual(["root"]);
    commit();
    await advanceTimersByTimeAsync(QUIET_SAVE_MS);
    expect(world.tried).toEqual(["root", "root"]);
    saver.stop();
});
