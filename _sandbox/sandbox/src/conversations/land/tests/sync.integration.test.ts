import { rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { landAgent } from "../land.js";
import { syncBeforeLand, syncConversation } from "../sync.js";
import { commitAll, commitFiles, headOf, landConversation, lines, read, sh, write } from "./land-workspace.testing.js";

// Two files: `app.ts` is what both sides fight over, `other.ts` is what the main line moves without the agent noticing.
const setup = async () => {
    const landing = await landConversation({ "app.ts": lines(), "other.ts": "untouched\n" });
    return { ...landing, base: await headOf(landing.work) };
};
const sync = (worktrees: AgentWorktrees, landedTip?: string, base?: string): ReturnType<typeof syncConversation> =>
    syncConversation(worktrees, "c1", [{ repo: "root", landedTip, base }], "fix the thing");
// The mid-turn catch-up's sync (agent/run/main-catch-up.ts).
const clearSync = (worktrees: AgentWorktrees, upstream: Parameters<typeof syncConversation>[4] = { kind: "main" }): ReturnType<typeof syncConversation> =>
    syncConversation(worktrees, "c1", [{ repo: "root" }], "fix the thing", upstream, undefined, "clear");
// A file the turn wrote a while ago, rather than the one it is on now.
const leftAlone = (cwd: string, path: string): Promise<void> => utimes(join(cwd, path), new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
const status = (dir: string): Promise<string> => sh(dir, "status", "--porcelain", "--untracked-files=all");
// What the branch adds on top of the main line as it stands.
const ahead = async (cwd: string, work: string): Promise<string> => sh(cwd, "log", "--format=%s", `${await headOf(work)}..HEAD`);

// One turn's work committed on the branch, and landed: what the registry then holds of it.
const landTurn = async ({ cwd, worktrees, base }: Awaited<ReturnType<typeof setup>>, files: Parameters<typeof write>[1], landedTip?: string): Promise<string | undefined> => {
    await commitFiles(cwd, files, "agent work");
    const result = await landAgent(worktrees, isolatedAgent([{ repo: "root", base, ...(landedTip === undefined ? {} : { landedTip }) }]));
    expect(result.landed).toBe(true);
    return result.repos[0]?.landedTip;
};

test("each sync replays the agent's commits onto a main line that moved, reports only what moved since the last, and leaves only its own work to land", async () => {
    const { work, worktrees, cwd, base } = await setup();
    expect(await sync(worktrees)).toEqual([]);

    await commitFiles(cwd, { "app.ts": lines({ 12: "AGENT" }) }, "agent work");
    await commitFiles(work, { "app.ts": lines({ 1: "USER" }) });
    await commitFiles(work, { "other.ts": "moved\n" });
    expect(await sync(worktrees)).toEqual([{ repo: "root", onto: await headOf(work), commits: 2, moved: ["app.ts", "other.ts"], overlap: ["app.ts"] }]);
    expect(await read(cwd, "app.ts")).toBe(lines({ 1: "USER", 12: "AGENT" }));
    expect(await ahead(cwd, work)).toBe("agent work");

    // The main line moves again while the agent sits on a question.
    await commitFiles(work, { "other.ts": "moved again\n" });
    expect(await sync(worktrees)).toEqual([{ repo: "root", onto: await headOf(work), commits: 1, moved: ["other.ts"], overlap: [] }]);
    expect(await ahead(cwd, work)).toBe("agent work");
    expect(await sync(worktrees)).toEqual([]);

    // From the base the branch was cut at, the main line's own files would count as the agent's.
    const landed = await landAgent(worktrees, isolatedAgent([{ repo: "root", base }]));
    expect({ landed: landed.landed, files: landed.diff.files }).toEqual({ landed: true, files: 1 });
    expect(await read(work, "app.ts")).toBe(lines({ 1: "USER", 12: "AGENT" }));
});

test("commits the worktree's dirty remainder first, as the daemon's own commit, and counts it in the overlap", async () => {
    const { work, worktrees, cwd } = await setup();
    await write(cwd, { "app.ts": lines({ 12: "AGENT" }), "new.ts": "brand new\n" });
    await commitFiles(work, { "app.ts": lines({ 1: "USER" }) });

    expect(await sync(worktrees)).toMatchObject([{ overlap: ["app.ts"] }]);
    expect(await status(cwd)).toBe("");
    expect([await read(cwd, "app.ts"), await read(cwd, "new.ts")]).toEqual([lines({ 1: "USER", 12: "AGENT" }), "brand new\n"]);
    expect(await sh(cwd, "log", "-1", "--format=%s%n%an")).toBe("Agent: fix the thing\nintentic");
});

// Committed first, the edits a turn had open were gone from its own `git status`, and the capture and the rebase were six
// git runs for a branch with nothing to replay.
test("a branch with no commit of its own goes forward in place, its open edits left open", async () => {
    const { work, worktrees, cwd } = await setup();
    await write(cwd, { "app.ts": lines({ 12: "AGENT" }), "new.ts": "brand new\n" });
    await commitFiles(work, { "other.ts": "moved\n" });

    expect(await sync(worktrees)).toEqual([{ repo: "root", onto: await headOf(work), commits: 1, moved: ["other.ts"], overlap: [] }]);
    expect(await headOf(cwd)).toBe(await headOf(work));
    expect(await status(cwd)).toBe("M app.ts\n?? new.ts");
    expect([await read(cwd, "other.ts"), await read(cwd, "app.ts")]).toEqual(["moved\n", lines({ 12: "AGENT" })]);
    expect(await sh(cwd, "symbolic-ref", "--short", "HEAD")).toBe("agent/c1");
});

test("an untracked file the main line now holds stops the way forward, and the rebase says so with the file kept", async () => {
    const { work, worktrees, cwd } = await setup();
    await write(cwd, { "same.ts": "the agent's\n" });
    await commitFiles(work, { "same.ts": "main's\n" });

    expect(await sync(worktrees)).toMatchObject([{ blocked: true, overlap: ["same.ts"] }]);
    expect(await read(cwd, "same.ts")).toBe("the agent's\n");
    expect(await ahead(cwd, work)).toBe("Agent: fix the thing");
});

// A copy moved to a branch of its own (a pull request it was asked to work on) must not be rebased onto the owner's
// HEAD: that branch would then carry the owner's unpushed commits, plus an "Agent:" commit of whatever was uncommitted.
test("a copy standing on a branch of its own is left exactly where it stands", async () => {
    const { work, worktrees, cwd } = await setup();
    await sh(cwd, "checkout", "-q", "-b", "feature");
    const tip = await commitFiles(cwd, { "app.ts": lines({ 12: "FEATURE" }) });
    await write(cwd, { "other.ts": "not committed yet\n" });
    await commitFiles(work, { "app.ts": lines({ 1: "OWNER" }) }, "owner's unpushed work");

    expect(await sync(worktrees)).toEqual([]);
    expect([await headOf(cwd), await status(cwd)]).toEqual([tip, "M other.ts"]);
});

// `--name-only` reports a rename only at its destination: main renaming a file the agent edits makes two path lists
// that can't intersect, naming nothing on the file about to be replayed onto a gone path.
test("a main-line rename of a file the agent edited is reported as an overlap", async () => {
    const { work, worktrees, cwd } = await setup();
    await commitFiles(cwd, { "app.ts": lines({ 12: "AGENT" }) });
    await sh(work, "mv", "app.ts", "renamed.ts");
    await commitAll(work);
    expect(await sync(worktrees)).toMatchObject([{ moved: ["app.ts", "renamed.ts"], overlap: ["app.ts"] }]);
});

test("rolls a conflicting rebase back, and a landedTip the branch does not descend from drops nothing", async () => {
    const { work, worktrees, cwd } = await setup();
    const tip = await commitFiles(cwd, { "app.ts": lines({ 3: "AGENT" }) });
    // A sha off another line entirely: real, resolvable, and not an ancestor of anything here.
    const elsewhere = await commitFiles(work, { "app.ts": lines({ 3: "USER" }) });
    for (const landedTip of [undefined, elsewhere]) {
        expect(await sync(worktrees, landedTip)).toMatchObject([{ blocked: true, commits: 1, overlap: ["app.ts"] }]);
        expect([await headOf(cwd), await status(cwd)]).toEqual([tip, ""]);
    }
});

describe("a branch whose earlier work landed", () => {
    // One user commit can cover more than one agent commit, since a land leaves its delta uncommitted and a second stacks
    // onto the same tree: replaying an earlier agent commit alone then pits it against a later one over the same line.
    test("moves onto the main line where the user committed all of it", async () => {
        const at = await setup();
        const first = await landTurn(at, { "app.ts": lines({ 12: "AGENT-a" }) });
        const second = await landTurn(at, { "app.ts": lines({ 12: "AGENT-b" }) }, first);
        const main = await commitAll(at.work, "user reviews and commits");

        expect((await sync(at.worktrees, second))[0]?.blocked).toBeUndefined();
        expect(await headOf(at.cwd)).toBe(main);
    });

    // The user tidied the landed line before committing, which is what makes a plain rebase refuse delivered content.
    test("keeps everything done since the last land where main holds it tidied", async () => {
        const at = await setup();
        const landedTip = await landTurn(at, { "app.ts": lines({ 12: "AGENT" }) });
        const main = await commitFiles(at.work, { "app.ts": lines({ 12: "AGENT, tidied" }) });
        await commitFiles(at.cwd, { "new.ts": "outstanding\n" });

        expect((await sync(at.worktrees, landedTip))[0]?.blocked).toBeUndefined();
        expect(await sh(at.cwd, "rev-parse", "HEAD^")).toBe(main);
        expect([await read(at.cwd, "new.ts"), await read(at.cwd, "app.ts")]).toEqual(["outstanding\n", lines({ 12: "AGENT, tidied" })]);
    });

    test("still refuses when the conflict is in work that has not landed", async () => {
        const at = await setup();
        const landedTip = await landTurn(at, { "other.ts": "agent touched this\n" });
        await commitAll(at.work, "user commits the landed work");
        const tip = await commitFiles(at.cwd, { "app.ts": lines({ 3: "AGENT" }) });
        await commitFiles(at.work, { "app.ts": lines({ 3: "USER" }) });

        expect(await sync(at.worktrees, landedTip)).toMatchObject([{ blocked: true, overlap: ["app.ts", "other.ts"] }]);
        expect([await headOf(at.cwd), await status(at.cwd)]).toEqual([tip, ""]);
    });

    // The rung records that a land happened, never that it is still there: discarding landed files moves no sha at all.
    // Dropping the prefix on the record alone deleted a finished conversation's whole delta.
    test("refuses instead of dropping landed work the user has discarded", async () => {
        const at = await setup();
        const landedTip = await landTurn(at, { "app.ts": lines({ 12: "AGENT" }), "new.ts": "the agent's own file\n" });
        const tip = await headOf(at.cwd);
        await rm(join(at.work, "new.ts"));
        await commitFiles(at.work, { "app.ts": lines({ 12: "ANOTHER" }) }, "user lands another agent");

        expect(await sync(at.worktrees, landedTip)).toMatchObject([{ blocked: true, overlap: ["app.ts"] }]);
        expect([await headOf(at.cwd), await status(at.cwd)]).toEqual([tip, ""]);
        expect(await read(at.cwd, "new.ts")).toBe("the agent's own file\n");
    });

    // A land's new files sit untracked in the main tree, which every diff misses; read as a vanished land, they would refuse
    // every ordinary sync after one. GitHub issue #76: the drop took the folder's `.gitignore` out of the checkout, and the
    // next checkpoint committed the 24,892 build files it had hidden.
    test("drops landed work whose new files sit untracked in the main tree, and leaves what its ignore file hid hidden", async () => {
        const at = await setup();
        await write(at.cwd, { "x/target/debug/x.o": "object\n" });
        const landedTip = await landTurn(at, { "app.ts": lines({ 12: "AGENT" }), "x/.gitignore": "/target\n", "x/src/main.rs": "fn main() {}\n" });
        await write(at.work, { "app.ts": lines({ 12: "AGENT, tidied" }) });
        await sh(at.work, "commit", "-q", "-m", "user commits, with a tweak", "app.ts");

        expect((await sync(at.worktrees, landedTip))[0]?.blocked).toBeUndefined();
        expect([await headOf(at.cwd), await status(at.cwd)]).toEqual([await headOf(at.work), ""]);
        expect(await read(at.cwd, "x/target/debug/x.o")).toBe("object\n");
    });
});

test("leaves a retired checkout alone", async () => {
    const { work, worktrees, base } = await setup();
    await worktrees.retire("c1", [{ repo: "root", base }], "fix the thing");
    await commitFiles(work, { "other.ts": "moved\n" });
    expect(await sync(worktrees)).toEqual([]);
});

// Between two tool calls: about fifteen agents met an empty `git status` where their edits had been a call earlier, and
// checks given the files it lists checked nothing (2026-12-21).
test("a mid-turn catch-up leaves what was uncommitted uncommitted, on the main line it took in", async () => {
    const { work, worktrees, cwd } = await setup();
    await commitFiles(cwd, { "own.ts": "committed by the agent\n" }, "agent work");
    await write(cwd, { "app.ts": lines({ 12: "AGENT" }), "new.ts": "not committed\n" });
    await commitFiles(work, { "other.ts": "moved\n" });
    const before = await status(cwd);
    // A parent's checkout moves with work in flight, not lands: nothing to catch up with between two calls.
    expect(await clearSync(worktrees, { kind: "parent", parent: "p1" })).toEqual([]);

    expect(await clearSync(worktrees)).toEqual([{ repo: "root", onto: await headOf(work), commits: 1, moved: ["other.ts"], overlap: [] }]);
    expect([await status(cwd), await ahead(cwd, work)]).toEqual([before, "agent work"]);
    expect([await read(cwd, "other.ts"), await read(cwd, "app.ts"), await read(cwd, "new.ts")]).toEqual(["moved\n", lines({ 12: "AGENT" }), "not committed\n"]);
});

test("a mid-turn catch-up holds back, touching nothing, when the main line moved a file the turn is still editing", async () => {
    const { work, worktrees, cwd, base } = await setup();
    await write(cwd, { "app.ts": lines({ 12: "AGENT" }) });
    await commitFiles(work, { "app.ts": lines({ 1: "USER" }), "other.ts": "moved\n" });

    expect(await clearSync(worktrees)).toMatchObject([{ held: true, overlap: ["app.ts"] }]);
    expect([await headOf(cwd), await status(cwd)]).toEqual([base, "M app.ts"]);
});

// A quarter of main's commits touch the message catalogs, so holding a turn back for any file in common held every
// interface turn until its Stop (2026-12-25).
test("a mid-turn catch-up takes in a file both changed once the turn has left it alone and the two merge clean", async () => {
    const { work, worktrees, cwd, base } = await setup();
    await write(cwd, { "app.ts": lines({ 12: "AGENT" }) });
    await leftAlone(cwd, "app.ts");
    await commitFiles(work, { "app.ts": lines({ 1: "USER" }), "other.ts": "moved\n" });
    const stashes = await sh(work, "stash", "list");

    expect(await clearSync(worktrees)).toEqual([{ repo: "root", onto: await headOf(work), commits: 1, moved: ["app.ts", "other.ts"], overlap: ["app.ts"] }]);
    expect(await read(cwd, "app.ts")).toBe(lines({ 1: "USER", 12: "AGENT" }));
    // Still open, as the turn left it, and nothing of the asking is kept.
    expect([await status(cwd), await sh(work, "stash", "list")]).toEqual(["M app.ts", stashes]);
    expect(await headOf(cwd)).not.toBe(base);
});

test("a mid-turn catch-up holds back from a file left alone too, where the two clash, git does not track the turn's, or its merge keeps one side", async () => {
    const clash = await setup();
    await write(clash.cwd, { "app.ts": lines({ 12: "AGENT" }) });
    await leftAlone(clash.cwd, "app.ts");
    await commitFiles(clash.work, { "app.ts": lines({ 12: "USER" }) });
    expect(await clearSync(clash.worktrees)).toMatchObject([{ held: true, overlap: ["app.ts"] }]);
    expect([await headOf(clash.cwd), await status(clash.cwd)]).toEqual([clash.base, "M app.ts"]);

    const untracked = await setup();
    await write(untracked.cwd, { "new.ts": "the turn's\n" });
    await leftAlone(untracked.cwd, "new.ts");
    await commitFiles(untracked.work, { "new.ts": "main's\n" });
    expect(await clearSync(untracked.worktrees)).toMatchObject([{ held: true, overlap: ["new.ts"] }]);

    const derived = await landConversation({ ".gitattributes": "lock.json merge=derived\n", "lock.json": lines() });
    await sh(derived.work, "config", "merge.derived.driver", "true");
    await write(derived.cwd, { "lock.json": lines({ 12: "AGENT" }) });
    await leftAlone(derived.cwd, "lock.json");
    await commitFiles(derived.work, { "lock.json": lines({ 1: "USER" }) });
    expect(await clearSync(derived.worktrees)).toMatchObject([{ held: true, overlap: ["lock.json"] }]);
    expect(await read(derived.cwd, "lock.json")).toBe(lines({ 12: "AGENT" }));
});

// A long turn leaves time for main to move again before the land, so the land's `apply --check` sees a patch whose
// context no longer matches, though nothing about the work itself conflicts.
test("a land the main line moved under refuses as diverged, and lands both edits after the last-moment sync", async () => {
    const { work, worktrees, cwd, entry } = await setup();
    const recorded: unknown[] = [];
    const latest = () => syncBeforeLand(worktrees, { id: "c1", title: "t", repos: entry.placement.repos }, async (id, repos) => void recorded.push({ id, repos }));
    expect([await latest(), recorded]).toEqual([entry.placement.repos, []]);

    await commitFiles(cwd, { "app.ts": lines({ 5: "AGENT" }) });
    const main = await commitFiles(work, { "app.ts": lines({ 3: "USER" }) });
    expect((await landAgent(worktrees, entry)).conflicts?.[0]?.paths).toEqual([{ path: "app.ts", reason: "diverged" }]);
    expect(await read(work, "app.ts")).toBe(lines({ 3: "USER" }));

    const repos = await latest();
    expect(repos[0]?.base).toBe(main);
    expect(recorded).toEqual([{ id: "c1", repos }]);
    expect((await landAgent(worktrees, isolatedAgent([...repos]))).landed).toBe(true);
    expect(await read(work, "app.ts")).toBe(lines({ 3: "USER", 5: "AGENT" }));
});

test("a checkout a turn re-initialised is re-linked before the sync, and its work lands", async () => {
    const { work, worktrees, cwd, entry } = await setup();
    await write(cwd, { "app.ts": lines({ 12: "AGENT" }) });
    await rm(join(cwd, ".git"));
    await sh(cwd, "init", "-q");
    await commitFiles(work, { "other.ts": "moved\n" });

    expect(await sync(worktrees)).toMatchObject([{ repo: "root", commits: 1 }]);
    expect((await landAgent(worktrees, entry)).landed).toBe(true);
    expect(await read(work, "app.ts")).toBe(lines({ 12: "AGENT" }));
});

test("a checkout that cannot be re-linked stops the sync and the land with a plain reason, not a git error", async () => {
    const { work, worktrees, cwd, entry } = await setup();
    await rm(join(cwd, ".git"));
    await sh(work, "worktree", "prune");
    await sh(work, "branch", "-D", "agent/c1");
    await sh(cwd, "init", "-q");
    await expect(sync(worktrees)).rejects.toThrow("lost its link to your workspace");
    await expect(landAgent(worktrees, entry)).rejects.toThrow("Pressing Continue will stop here again.");
});
