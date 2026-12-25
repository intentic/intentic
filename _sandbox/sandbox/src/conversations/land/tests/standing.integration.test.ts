import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import { defaultGit, type GitRunner, observeGitCommands } from "@intentic/base/git";
import { useCheckoutFeed } from "../../../git/feed/checkout-feed.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { landAgent } from "../land.js";
import { createLandStandings } from "../standing.js";
import { syncConversation } from "../sync.js";
import { commitAll, commitFiles, headOf, landConversation, lines, read, sh, write } from "./land-workspace.testing.js";

const EDITED = lines({ 1: "EDITED" });
const MINE = lines({ 1: "MINE" });

// One conflict report shaped like a refused land's; only whether the standing lets it speak matters here.
const report = (...paths: LandConflict["paths"]): { landing: IsolatedAgent["landing"] } => ({ landing: { conflicts: [{ repo: "root", paths, clean: 0 }] } });
const DIVERGED = report({ path: "app.ts", reason: "diverged" });

// A conversation with its work committed on its branch, and a reader of its standing kept across the changes a test makes.
const setup = async () => {
    const landing = await landConversation();
    const { worktrees, conversation, entry } = landing;
    const standings = createLandStandings(worktrees);
    const passOf = async (of: IsolatedAgent, missing?: () => boolean) => {
        await standings.refresh([of], missing);
        return [standings.of("c1"), ...standings.causesOf("c1")];
    };
    return { ...landing, standings, passOf, refusedEntry: isolatedAgent(conversation.repos, DIVERGED), entry };
};
const withWork = async () => {
    const at = await setup();
    await commitFiles(at.cwd, { "app.ts": EDITED }, "agent work");
    return at;
};
// The land refused, and the record it leaves: the same shas with the report on it.
const refusedBy = async (worktrees: AgentWorktrees, entry: IsolatedAgent, span: "outstanding" | "cumulative" = "outstanding"): Promise<IsolatedAgent> => {
    const refused = await landAgent(worktrees, entry, "check", span);
    expect(refused.landed).toBe(false);
    return isolatedAgent(refused.repos, { landing: { conflicts: refused.conflicts } });
};

// Every input moves the standing by itself: the branch, the main line, and the entry's own `landedTip`, which a land moves
// while both shas stand still.
test("a standing follows the branch, the land and the main line, and says nothing to publish while they stand still", async () => {
    const { cwd, work, worktrees, standings, passOf, entry } = await setup();
    expect(standings.of("c1")).toBe("idle");
    expect(await passOf(entry)).toEqual(["idle"]);
    await commitFiles(cwd, { "app.ts": EDITED });
    expect(await standings.refresh([entry])).toBe(true);
    expect(standings.of("c1")).toBe("ready");
    expect(await standings.refresh([entry])).toBe(false);

    const landed = isolatedAgent((await landAgent(worktrees, entry)).repos);
    expect(await passOf(landed)).toEqual(["landed"]);
    await commitFiles(cwd, { "more.ts": "more\n" });
    expect(await passOf(landed)).toEqual(["ready"]);
    // Main moving is the other half: the daemon sees a hand merge as no land at all.
    await commitAll(work, "user commits the land");
    await sh(work, "merge", "-q", "agent/c1");
    expect(await passOf(landed)).toEqual(["landed"]);

    standings.forget(["c1"]);
    expect(standings.of("c1")).toBe("idle");
});

// `conflict` has a premise, an outstanding delta, and merging the branch removes it whatever the stored report still says.
test("a conflict report cannot outlive its delta: work merged into main by hand reads landed", async () => {
    const { work, passOf, refusedEntry } = await withWork();
    expect(await passOf(refusedEntry)).toEqual(["conflict", "diverged"]);
    await sh(work, "merge", "--ff-only", "agent/c1");
    expect(await passOf(refusedEntry)).toEqual(["landed"]);
});

// 2026-10-20: a parent brought a held child's work in with `git apply -3` onto a main line other work had moved, and
// landed; main's tree was nobody's tip, so the child read `conflict` for good and held its parent's card with it.
test("work brought in by hand onto a main line that moved on reads landed, while work only partly there stays a conflict", async () => {
    const { work, cwd, passOf, refusedEntry } = await withWork();
    await commitFiles(cwd, { "second.ts": "only on the branch\n" });
    // Half of it, over somebody else's work: merging the branch would still change main.
    await commitFiles(work, { "other.ts": "another agent's file\n", "app.ts": lines({ 1: "EDITED", 12: "AND MORE" }) });
    expect(await passOf(refusedEntry)).toEqual(["conflict", "diverged"]);
    await commitFiles(work, { "second.ts": "only on the branch\n" });
    expect(await passOf(refusedEntry)).toEqual(["landed"]);
});

// 2026-10-30: work landed, was discarded, another session's land moved main over the same lines, and Land again was
// refused. Nothing is outstanding past the landed tip, so the refusal sat on a Finished card offering the same Land again.
// The Resolve it offers instead has the agent rebase, and the land after that carries the whole of the work again.
test("a refused Land again over discarded work is a conflict while that work is missing, and a rebase lands the whole of it", async () => {
    const { work, cwd, worktrees, entry, passOf } = await withWork();
    await commitFiles(cwd, { "extra.ts": "agent's own file\n" });
    const landed = await landAgent(worktrees, entry);
    await rm(join(work, "extra.ts"));
    await commitFiles(work, { "app.ts": MINE }, "another session");
    const refused = await refusedBy(worktrees, isolatedAgent(landed.repos), "cumulative");
    expect(await passOf(refused, () => true)).toEqual(["conflict", "diverged"]);
    // The work back in the tree ends the premise; the same report then explains nothing.
    expect(await passOf(refused, () => false)).toEqual(["landed"]);

    await sh(cwd, "rebase", "main").catch(() => undefined);
    const resolved = lines({ 1: "MINE, EDITED" });
    await write(cwd, { "app.ts": resolved });
    await sh(cwd, "add", "-A");
    await sh(cwd, "rebase", "--continue");
    expect((await landAgent(worktrees, refused)).landed).toBe(true);
    expect([await read(work, "app.ts"), await read(work, "extra.ts")]).toEqual([resolved, "agent's own file\n"]);
});

// `workspace` is caused by the user's own uncommitted edits, which move no sha and touch no stored report: doing what the
// report asked has to clear the card by itself, with no second land and no press.
test("clearing the uncommitted edit a refusal named puts the card back to ready, with nothing re-landed", async () => {
    const { work, worktrees, entry, passOf } = await withWork();
    await write(work, { "app.ts": MINE });
    expect(await passOf(entry)).toEqual(["ready"]);
    const refused = await refusedBy(worktrees, entry);
    expect(await passOf(refused)).toEqual(["conflict", "workspace"]);
    await sh(work, "checkout", "--", "app.ts");
    expect(await passOf(refused)).toEqual(["ready"]);
});

// A folder in the way is named in git's status by its files, never by itself: read by its own path alone the refusal's
// premise looked gone at once, and the card offered the same Land now for every press (2026-12-22).
test("a refusal by the owner's untracked folder stands until the folder goes", async () => {
    const { work, cwd, worktrees, entry, passOf } = await setup();
    await symlink("app.ts", join(cwd, "vendor"));
    await write(work, { "vendor/mine.ts": "mine\n" });
    const refused = await refusedBy(worktrees, entry);
    expect(await passOf(refused)).toEqual(["conflict", "workspace"]);
    await rm(join(work, "vendor"), { recursive: true });
    expect(await passOf(refused)).toEqual(["ready"]);
});

// A tidy tree is evidence about `workspace` blockers and nothing else: the user's half narrows, the agent's half stands.
test("clearing the user's half of a mixed refusal leaves the agent's half standing", async () => {
    const { work, conversation, passOf } = await withWork();
    await write(work, { "mine.ts": "mine\n" });
    const mixed = isolatedAgent(conversation.repos, report({ path: "mine.ts", reason: "workspace" }, { path: "app.ts", reason: "diverged" }));
    expect(await passOf(mixed)).toEqual(["conflict", "workspace", "diverged"]);
    await rm(join(work, "mine.ts"));
    expect(await passOf(mixed)).toEqual(["conflict", "diverged"]);
});

// Every roster read probes every live agent; on a fleet the probes' own git once ran to 40k processes in 13 h.
test("a pass over a main checkout whose count stood still reads no git and answers as the last did", async () => {
    const { work, worktrees, entry, standings, passOf } = await withWork();
    await write(work, { "app.ts": MINE });
    const refused = await refusedBy(worktrees, entry);
    let generation = 1;
    useCheckoutFeed({ generation: async (dir) => (dir === work ? generation : undefined) });
    const reads: string[] = [];
    observeGitCommands(({ dir, args }) => void (dir === work && reads.push(args.join(" "))));

    expect(await passOf(refused)).toEqual(["conflict", "workspace"]);
    expect(reads.length).toBeGreaterThan(0);
    reads.length = 0;
    expect(await passOf(refused)).toEqual(["conflict", "workspace"]);
    expect(reads).toEqual([]);

    // The user clears their edit; netd counts the write, and the next pass reads the tree again.
    await sh(work, "checkout", "--", "app.ts");
    generation = 2;
    expect(await passOf(refused)).toEqual(["ready"]);

    // A repo with nothing outstanding is kept by its shas, so re-deriving its agent reads no anchor or trees again.
    const landed = isolatedAgent((await landAgent(worktrees, entry)).repos);
    expect(await passOf(landed)).toEqual(["landed"]);
    standings.forget(["c1"]);
    reads.length = 0;
    expect(await passOf(landed)).toEqual(["landed"]);
    expect(reads.filter((args) => args.startsWith("merge-base") || args.includes("^{tree}"))).toEqual([]);
});

// Commits are dropped one by one, only when each is empty on its own, so a pair that cancels out survives a rebase and
// leaves the branch ahead with nothing real in it.
test("a branch ahead by commits that cancel out is landed, not ready", async () => {
    const { work, cwd, worktrees, conversation, entry, passOf } = await withWork();
    const landed = await landAgent(worktrees, entry);
    await commitFiles(cwd, { "lock.json": "regenerated\n" });
    await rm(join(cwd, "lock.json"));
    await commitAll(cwd);
    // Sync rebases onto the user's commit, dropping the agent's work commit but keeping the cancelling pair.
    const main = await commitAll(work, "user reviews and commits");
    await syncConversation(worktrees, "c1", conversation.repos, "Warm pool");
    expect(await sh(cwd, "rev-parse", "HEAD^^")).toBe(main);

    // The entry's landedTip is the sha the rebase orphaned.
    const rebased = isolatedAgent(landed.repos);
    expect(await passOf(rebased)).toEqual(["landed"]);
    await commitFiles(cwd, { "app.ts": lines({ 1: "EDITED", 12: "MORE" }) });
    expect(await passOf(rebased)).toEqual(["ready"]);
});

test("a repo whose branch or checkout is gone contributes nothing, and cannot fail the pass", async () => {
    const { worktrees, conversation, passOf, refusedEntry } = await withWork();
    const gone = { repo: "deleted", base: "0".repeat(40) };
    expect(await passOf(isolatedAgent([...conversation.repos, gone]))).toEqual(["ready"]);
    expect(await passOf(isolatedAgent([gone]))).toEqual(["idle"]);
    await worktrees.remove("c1", conversation.repos);
    expect(await passOf(refusedEntry)).toEqual(["idle"]);
});

// A push forced main onto a rebased copy of the same work, and every agent branch parked on the old tip read as ready
// again: same tree as main, a merge-base dragged back behind it, a whole commit re-offered.
test("a rewritten main leaves the branches whose work it holds landed, and swallows none it does not", async () => {
    const { work, cwd, entry, passOf } = await withWork();
    await sh(work, "merge", "--ff-only", "agent/c1");
    await sh(work, "commit", "-q", "--amend", "-m", "agent work, rebased");
    expect(await sh(work, "merge-base", "HEAD", "agent/c1")).not.toBe(await headOf(cwd));
    expect(await passOf(entry)).toEqual(["landed"]);
    await commitFiles(cwd, { "more.ts": "only on the branch\n" });
    expect(await passOf(entry)).toEqual(["ready"]);
});

// An owner's `git reset --hard origin/main` dropped two local commits every finished conversation's branch had synced
// onto, the merge-base fell back behind them, and each of those conversations offered to land the dropped commits back.
test("main reset behind the commit a branch synced onto does not hand the dropped commit to the branch", async () => {
    const { work, cwd, worktrees, conversation, passOf } = await setup();
    const dropped = await commitFiles(work, { "pin.json": "local pin\n" }, "owner's local commit");
    await syncConversation(worktrees, "c1", conversation.repos, undefined);
    const synced = [{ repo: "root", base: dropped }];
    expect(await passOf(isolatedAgent(synced))).toEqual(["idle"]);
    await sh(work, "reset", "-q", "--hard", "HEAD~1");
    const upstream = await commitFiles(work, { "upstream.md": "merged upstream\n" });
    expect(await passOf(isolatedAgent(synced))).toEqual(["idle"]);

    // Work of its own still reads ready, and the next sync and land carry only that.
    await commitFiles(cwd, { "app.ts": EDITED });
    expect(await passOf(isolatedAgent(synced))).toEqual(["ready"]);
    expect(await syncConversation(worktrees, "c1", synced, undefined)).toMatchObject([{ onto: upstream }]);
    expect(await sh(cwd, "rev-parse", "HEAD^")).toBe(upstream);
    await landAgent(worktrees, isolatedAgent([{ repo: "root", base: upstream }]));
    expect(await sh(work, "status", "--porcelain")).toBe("M app.ts");
});

// A land answers on its own card's reading while a pass over the board that began before it is still at git: that pass
// read the card as it stood before the land, and must not put "ready" back over work that has just landed.
test("a pass that began before a card was read again does not put its older reading back", async () => {
    const { worktrees, entry } = await withWork();
    const landed = await landAgent(worktrees, entry);
    const held = Promise.withResolvers<void>();
    let gate: Promise<void> | undefined = held.promise;
    const git: GitRunner = async (...asked) => {
        await gate;
        return defaultGit(...asked);
    };
    const standings = createLandStandings(worktrees, git);
    const board = standings.refresh([entry]);
    gate = undefined;
    await standings.refresh([isolatedAgent(landed.repos)]);
    held.resolve();
    await board;
    expect(standings.of("c1")).toBe("landed");
});
