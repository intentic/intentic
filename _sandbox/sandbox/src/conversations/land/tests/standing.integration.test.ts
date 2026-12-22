import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { defaultGit, type GitRunner, observeGitCommands } from "@intentic/base/git";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { noIsolation } from "../../worktrees/isolation.testing.js";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { landAgent } from "../land.js";
import { createLandStandings } from "../standing.js";
import { useCheckoutFeed } from "../../../git/feed/checkout-feed.js";
import { syncConversation } from "../sync.js";
import { createAgentWorktrees, type AgentWorktrees, type ConversationWorktree } from "../../worktrees/worktrees.js";

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const commit = (cwd: string, message: string): Promise<string> => sh(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const perf = createPerfTracker(logger);
const tempDirs: string[] = [];
afterEach(async () => {
    useCheckoutFeed(undefined);
    observeGitCommands(() => undefined);
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const setup = async (): Promise<{ work: string; worktrees: AgentWorktrees; conversation: ConversationWorktree }> => {
    const base = await mkdtemp(join(tmpdir(), "intentic-standing-"));
    tempDirs.push(base);
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    await mkdir(work, { recursive: true });
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(work, "app.ts"), "line one\nline two\nline three\n");
    await sh(work, "add", "-A");
    await commit(work, "baseline");
    const worktrees = createAgentWorktrees({
        workspace,
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: noIsolation(work, historyRoot),
        logger,
        perf,
    });
    return { work, worktrees, conversation: await worktrees.ensure("c1", []) };
};

// One conflict report shaped like a refused land's; only whether the standing lets it speak matters here.
const report = [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" as const }], clean: 0 }];

const standingOf = async (worktrees: AgentWorktrees, entry: IsolatedAgent): Promise<string> => {
    const standings = createLandStandings(worktrees);
    await standings.refresh([entry]);
    return standings.of(entry.id);
};

test("an agent with nothing on its branch is idle; one whose work landed reads landed", async () => {
    const { worktrees, conversation } = await setup();
    expect(await standingOf(worktrees, isolatedAgent(conversation.repos))).toBe("idle");

    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    expect(await standingOf(worktrees, isolatedAgent(landed.repos))).toBe("landed");
});

test("work held on the branch reads ready, and a refused land makes the same delta a conflict", async () => {
    const { worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");

    expect(await standingOf(worktrees, isolatedAgent(conversation.repos))).toBe("ready");
    // Same delta: only the entry's stored refusal differs between `ready` and `conflict` here.
    expect(await standingOf(worktrees, isolatedAgent(conversation.repos, { landing: { conflicts: report } }))).toBe("conflict");
});

// Derived, the stale-conflict case cannot arise: `conflict` has a premise, an outstanding delta, and merging the branch
// removes it whatever the stored report still says.
test("a conflict report cannot outlive its delta: work merged into main by hand reads landed", async () => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    const stranded = isolatedAgent(conversation.repos, { landing: { conflicts: report } });
    expect(await standingOf(worktrees, stranded)).toBe("conflict");

    // The daemon sees none of this; the entry still carries the report and no landedTip.
    await sh(work, "merge", "--ff-only", "agent/c1");

    expect(await standingOf(worktrees, stranded)).toBe("landed");
});

// 2026-10-20: a parent brought a held child's work in with `git apply -3` onto a main line other work had moved, and
// landed; main's tree was nobody's tip, so the child read `conflict` for good and held its parent's card with it.
test("work brought in by hand onto a main line that moved on reads landed, while work only partly there stays a conflict", async () => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    const stranded = isolatedAgent(conversation.repos, { landing: { conflicts: report } });
    expect(await standingOf(worktrees, stranded)).toBe("conflict");

    // Somebody else's work moves main first, so main's tree is never the branch's.
    await writeFile(join(work, "other.ts"), "another agent's file\n");
    await sh(work, "add", "-A");
    await commit(work, "other work");
    expect(await standingOf(worktrees, stranded)).toBe("conflict");

    // Half of it by hand: still a conflict, since merging the branch would still change main.
    await writeFile(join(work, "app.ts"), "line one EDITED\nline two\nline three\nline four\n");
    await sh(work, "add", "-A");
    await commit(work, "half of it, and more");
    await writeFile(join(conversation.cwd, "second.ts"), "only on the branch\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "more agent work");
    expect(await standingOf(worktrees, stranded)).toBe("conflict");

    // The rest by hand, the way the parent did it: the branch's diff applied onto main.
    const patch = await sh(work, "diff", "--binary", conversation.repos[0]?.base ?? "", "agent/c1", "--", "second.ts");
    await writeFile(join(work, "rest.patch"), `${patch}\n`);
    await sh(work, "apply", "rest.patch");
    await rm(join(work, "rest.patch"));
    await sh(work, "add", "-A");
    await commit(work, "the rest by hand");
    expect(await standingOf(worktrees, stranded)).toBe("landed");
});

test("a standing is re-derived when either the branch or the main tree moves", async () => {
    const { work, worktrees, conversation } = await setup();
    const standings = createLandStandings(worktrees);
    const entry = isolatedAgent(conversation.repos);
    await standings.refresh([entry]);
    expect(standings.of("c1")).toBe("idle");

    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    expect(await standings.refresh([entry])).toBe(true);
    expect(standings.of("c1")).toBe("ready");

    // Main moving is the other half: the sha the anchor is measured against.
    await sh(work, "merge", "--ff-only", "agent/c1");
    expect(await standings.refresh([entry])).toBe(true);
    expect(standings.of("c1")).toBe("landed");

    // A pass over unchanged shas costs nothing and reports nothing to publish.
    expect(await standings.refresh([entry])).toBe(false);
});

// A land moves neither HEAD nor the tip, only the entry's `landedTip`, the rung `checkpointOf` measures from; a cache keyed
// on the two shas alone would still serve the pre-land answer.
test("a land re-derives on the spot, even though neither sha moved", async () => {
    const { worktrees, conversation } = await setup();
    const standings = createLandStandings(worktrees);
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    const entry = isolatedAgent(conversation.repos);
    await standings.refresh([entry]);
    expect(standings.of("c1")).toBe("ready");

    const landed = await landAgent(worktrees, entry);
    expect(landed.landed).toBe(true);

    expect(await standings.refresh([isolatedAgent(landed.repos)])).toBe(true);
    expect(standings.of("c1")).toBe("landed");
});

// A refusal changes nothing but the stored report; the shas underneath stay exactly what they were.
test("a refused land arms the conflict against the same shas", async () => {
    const { work, worktrees, conversation } = await setup();
    const standings = createLandStandings(worktrees);
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    const entry = isolatedAgent(conversation.repos);
    await standings.refresh([entry]);
    expect(standings.of("c1")).toBe("ready");

    // The user edits the same lines the agent did, so the delta no longer applies.
    await writeFile(join(work, "app.ts"), "line one MINE\nline two\nline three\n");
    const refused = await landAgent(worktrees, entry);
    expect(refused.landed).toBe(false);

    expect(await standings.refresh([isolatedAgent(refused.repos, { landing: { conflicts: refused.conflicts } })])).toBe(true);
    expect(standings.of("c1")).toBe("conflict");
});

// 2026-10-30: work landed, was discarded, another session's land moved main over the same lines, and Land again was
// refused. Nothing is outstanding past the landed tip, so the refusal sat on a Finished card offering the same Land again.
test("a refused Land again over discarded work is a conflict while that work is still missing", async () => {
    const { work, worktrees, conversation } = await setup();
    const standings = createLandStandings(worktrees);
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    expect(landed.landed).toBe(true);

    await sh(work, "checkout", "--", "app.ts");
    await writeFile(join(work, "app.ts"), "line one THEIRS\nline two\nline three\n");
    await sh(work, "add", "-A");
    await commit(work, "another session");
    const refused = await landAgent(worktrees, isolatedAgent(landed.repos), "check", "cumulative");
    expect(refused.landed).toBe(false);
    const entry = isolatedAgent(refused.repos, { landing: { conflicts: refused.conflicts } });

    await standings.refresh([entry], () => true);
    expect(standings.of("c1")).toBe("conflict");
    expect(standings.causesOf("c1")).toEqual(["diverged"]);

    // The work back in the tree ends the premise; the same report then explains nothing.
    expect(await standings.refresh([entry], () => false)).toBe(true);
    expect(standings.of("c1")).toBe("landed");
});

// What the conflict's Resolve asks for: the agent rebases onto main, and the land that follows its turn (the default
// span) carries the whole of the work again, not only what the rebase added.
test("after the agent rebases a refused Land again, the next land puts the whole of it back", async () => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await writeFile(join(conversation.cwd, "extra.ts"), "agent's own file\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    await sh(work, "checkout", "--", "app.ts");
    await rm(join(work, "extra.ts"));
    await writeFile(join(work, "app.ts"), "line one THEIRS\nline two\nline three\n");
    await sh(work, "add", "-A");
    await commit(work, "another session");
    const refused = await landAgent(worktrees, isolatedAgent(landed.repos), "check", "cumulative");
    expect(refused.landed).toBe(false);

    const main = await sh(work, "rev-parse", "--abbrev-ref", "HEAD");
    await exec("git", ["-C", conversation.cwd, "rebase", main]).catch(() => undefined);
    await writeFile(join(conversation.cwd, "app.ts"), "line one THEIRS EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await exec("git", ["-C", conversation.cwd, "-c", "core.editor=true", "-c", "user.name=t", "-c", "user.email=t@t", "rebase", "--continue"]);

    const resolved = isolatedAgent(refused.repos, { landing: { conflicts: refused.conflicts } });
    const again = await landAgent(worktrees, resolved);
    expect(again.landed).toBe(true);
    expect(await readFile(join(work, "app.ts"), "utf8")).toBe("line one THEIRS EDITED\nline two\nline three\n");
    expect(await readFile(join(work, "extra.ts"), "utf8")).toBe("agent's own file\n");
});

// The one refusal whose premise this file's header could not cover: `workspace` is caused by the user's own uncommitted
// edits, which move no sha and touch no stored report, so nothing else here notices when they go. Doing exactly what the
// report asked has to clear the card by itself — no second land, no press.
test("clearing the uncommitted edit a refusal named puts the card back to ready, with nothing re-landed", async () => {
    const { work, worktrees, conversation } = await setup();
    const standings = createLandStandings(worktrees);
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");

    await writeFile(join(work, "app.ts"), "line one MINE\nline two\nline three\n");
    const refused = await landAgent(worktrees, isolatedAgent(conversation.repos));
    expect(refused.conflicts?.[0]?.paths).toEqual([{ path: "app.ts", reason: "workspace" }]);
    const entry = isolatedAgent(refused.repos, { landing: { conflicts: refused.conflicts } });
    await standings.refresh([entry]);
    expect(standings.of("c1")).toBe("conflict");
    // Named, not just counted: the board offers a press per cause, and this is the one only the user can make.
    expect(standings.causesOf("c1")).toEqual(["workspace"]);

    // The user does what the report asked and nothing else: no commit, no land, not a sha moves.
    await sh(work, "checkout", "--", "app.ts");

    expect(await standings.refresh([entry])).toBe(true);
    expect(standings.of("c1")).toBe("ready");
    expect(standings.causesOf("c1")).toEqual([]);
});

// A folder in the way is named in git's status by its files, never by itself: read by its own path alone the refusal's
// premise looked gone at once, and the card offered the same Land now for every press (2026-12-22).
test("a refusal by the owner's untracked folder stands until the folder goes", async () => {
    const { work, worktrees, conversation } = await setup();
    const standings = createLandStandings(worktrees);
    await symlink("app.ts", join(conversation.cwd, "vendor"));
    await mkdir(join(work, "vendor"));
    await writeFile(join(work, "vendor", "mine.ts"), "mine\n");

    const refused = await landAgent(worktrees, isolatedAgent(conversation.repos));

    expect(refused.conflicts?.[0]?.paths).toEqual([{ path: "vendor", reason: "workspace" }]);
    const entry = isolatedAgent(refused.repos, { landing: { conflicts: refused.conflicts } });
    await standings.refresh([entry]);
    expect({ standing: standings.of("c1"), causes: standings.causesOf("c1") }).toEqual({ standing: "conflict", causes: ["workspace"] });
    await rm(join(work, "vendor"), { recursive: true });
    await standings.refresh([entry]);
    expect(standings.of("c1")).toBe("ready");
});

// Every roster read probes every live agent, and the probe's own reads (main's HEAD, the agent tips, the user's edits a
// `workspace` blocker names) are kept per generation of the main checkout: a pass over a checkout netd counted as
// untouched spawns none of them and answers exactly as the pass before, and once the count moves the next pass reads
// git again and sees what changed.
test("a pass over a main checkout whose count stood still reads no git of its own and answers as the last did", async () => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    await writeFile(join(work, "app.ts"), "line one MINE\nline two\nline three\n");
    const refused = await landAgent(worktrees, isolatedAgent(conversation.repos));
    const entry = isolatedAgent(refused.repos, { landing: { conflicts: refused.conflicts } });

    const generations = new Map([[work, 1]]);
    useCheckoutFeed({ generation: async (dir) => generations.get(dir) });
    const probeReads: string[] = [];
    observeGitCommands(({ dir, args }) => {
        if (dir === work) {
            probeReads.push(args.join(" "));
        }
    });
    const standings = createLandStandings(worktrees);
    const passOf = async (): Promise<{ standing: string; causes: readonly string[] }> => {
        await standings.refresh([entry]);
        return { standing: standings.of("c1"), causes: standings.causesOf("c1") };
    };

    const first = await passOf();
    expect(first).toEqual({ standing: "conflict", causes: ["workspace"] });
    const read = probeReads.length;
    expect(read).toBeGreaterThan(0);
    // The verdict is keyed on those reads, so with all three answered from memory the pass spawns no git at all.
    expect(await passOf()).toEqual(first);
    expect(probeReads).toHaveLength(read);

    // The user clears their edit; netd counts the write, and the next pass reads the tree again.
    await sh(work, "checkout", "--", "app.ts");
    generations.set(work, 2);
    expect(await passOf()).toEqual({ standing: "ready", causes: [] });
    expect(probeReads.length).toBeGreaterThan(read);
});

// A repo with nothing outstanding is kept by its shas: an agent re-derived for any other reason (here, forgotten)
// answers that repo from memory, so a main line moving in one repo no longer re-reads every other repo it composes.
// Only the "nothing" is kept: a yes may be a git read that failed, so it is asked again.
test("re-deriving an agent whose repo shas stood still reads no anchor or trees again", async () => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    const entry = isolatedAgent(landed.repos);
    const standings = createLandStandings(worktrees);
    await standings.refresh([entry]);
    expect(standings.of(entry.id)).toBe("landed");

    const reads: string[] = [];
    observeGitCommands(({ dir, args }) => {
        if (dir === work) {
            reads.push(args.join(" "));
        }
    });
    standings.forget([entry.id]);
    await standings.refresh([entry]);
    expect(standings.of(entry.id)).toBe("landed");
    expect(reads.filter((read) => read.startsWith("merge-base") || read.includes("^{tree}"))).toEqual([]);

    // The main line moves: that repo's half is read again.
    await writeFile(join(work, "other.ts"), "new\n");
    await sh(work, "add", "-A");
    await commit(work, "main moves");
    await standings.refresh([entry]);
    expect(reads.some((read) => read.startsWith("merge-base"))).toBe(true);
});

// The conservative half of the same reading: a tidy tree is evidence about `workspace` blockers and nothing else, so a
// committed divergence keeps refusing until a land re-judges it.
test("a refusal the workspace never caused survives a tidy tree", async () => {
    const { work, worktrees, conversation } = await setup();
    const standings = createLandStandings(worktrees);
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    const entry = isolatedAgent(conversation.repos, { landing: { conflicts: report } });
    await standings.refresh([entry]);
    expect(standings.of("c1")).toBe("conflict");
    expect(standings.causesOf("c1")).toEqual(["diverged"]);

    // Unrelated edits of the user's, made and unmade: the tree is as clean as it was, and so is the verdict.
    await writeFile(join(work, "notes.md"), "mine\n");
    await standings.refresh([entry]);
    await rm(join(work, "notes.md"));

    await standings.refresh([entry]);
    expect(standings.of("c1")).toBe("conflict");
    expect(standings.causesOf("c1")).toEqual(["diverged"]);
});

// Per-cause, not all-or-nothing: clearing your own half of a mixed refusal narrows what is left rather than clearing it,
// which is what lets the card swap "commit yours" for "have the agent resolve it" at exactly the right moment.
test("clearing the user's half of a mixed refusal leaves the agent's half standing", async () => {
    const { work, worktrees, conversation } = await setup();
    const standings = createLandStandings(worktrees);
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    await writeFile(join(work, "mine.ts"), "mine\n");
    const mixed = [
        {
            repo: "root",
            paths: [
                { path: "mine.ts", reason: "workspace" as const },
                { path: "app.ts", reason: "diverged" as const },
            ],
            clean: 0,
        },
    ];
    const entry = isolatedAgent(conversation.repos, { landing: { conflicts: mixed } });
    await standings.refresh([entry]);
    expect(standings.causesOf("c1")).toEqual(["workspace", "diverged"]);

    await rm(join(work, "mine.ts"));

    expect(await standings.refresh([entry])).toBe(true);
    expect(standings.of("c1")).toBe("conflict");
    expect(standings.causesOf("c1")).toEqual(["diverged"]);
});

// Commits are dropped one by one, only when each is empty on its own, so a pair that cancels out survives a rebase and
// leaves the branch ahead with nothing real in it.
test("a branch ahead by commits that cancel out is landed, not ready", async () => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    expect(landed.landed).toBe(true);

    // Cancelling each other out: a generated file regenerated, then put back.
    await writeFile(join(conversation.cwd, "lock.json"), "regenerated\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "chore: regenerate the lock");
    await rm(join(conversation.cwd, "lock.json"));
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "chore: put the lock back");

    // Sync rebases onto the user's commit, dropping the agent's work commit but keeping the cancelling pair.
    await sh(work, "add", "-A");
    await commit(work, "user reviews and commits");
    await syncConversation(worktrees, "c1", conversation.repos, "Warm pool");
    expect(await sh(conversation.cwd, "rev-parse", "HEAD^^")).toBe(await sh(work, "rev-parse", "HEAD"));

    // Nothing to land: the entry's landedTip is the sha rebase orphaned, the anchor a sha-only reading used to trust.
    const rebased = isolatedAgent(landed.repos);
    expect(await standingOf(worktrees, rebased)).toBe("landed");

    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three MORE\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "more agent work");
    expect(await standingOf(worktrees, rebased)).toBe("ready");
});

test("forget drops an agent's standing, and an unprobed one reads idle", async () => {
    const { worktrees, conversation } = await setup();
    const standings = createLandStandings(worktrees);
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    await standings.refresh([isolatedAgent(conversation.repos)]);
    expect(standings.of("c1")).toBe("ready");

    standings.forget(["c1"]);
    // The resting answer, so a discarded agent never flashes through Attention on its way off the board.
    expect(standings.of("c1")).toBe("idle");
});

// A deleted branch is not an outstanding delta; reporting one would offer a land with nothing behind it.
test("a repo whose branch has been deleted contributes nothing outstanding", async () => {
    const { worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    const entry = isolatedAgent(conversation.repos, { landing: { conflicts: report } });
    expect(await standingOf(worktrees, entry)).toBe("conflict");

    await worktrees.remove("c1", conversation.repos);
    expect(await standingOf(worktrees, entry)).toBe("idle");
});

// Same reading as a deleted branch: nothing of this agent's is in that repo any more, and it must not fail the rest of
// a multi-repo composition.
test("a repo deleted from the workspace contributes nothing, and cannot fail the pass", async () => {
    const { worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");

    const withDeleted = [...conversation.repos, { repo: "deleted", base: "0".repeat(40) }];
    expect(await standingOf(worktrees, isolatedAgent(withDeleted))).toBe("ready");
    // A composition that is entirely that one deleted repo is idle rather than an exception.
    expect(await standingOf(worktrees, isolatedAgent([{ repo: "deleted", base: "0".repeat(40) }]))).toBe("idle");
});

// The incident this guards: a push forced main onto a rebased copy of the same work, and every agent branch parked on
// the old tip read as ready again — same tree as main, a merge-base dragged back behind it, a whole commit re-offered.
test("main rewritten onto an equal tree leaves the branches that held it landed, not ready", async () => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    await sh(work, "merge", "--ff-only", "agent/c1");
    const entry = isolatedAgent(conversation.repos);
    expect(await standingOf(worktrees, entry)).toBe("landed");

    // What a rebase-and-push does to main: a new sha over the same tree, so the branch is no longer an ancestor and the
    // merge-base falls back to the commit before the work.
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--amend", "-m", "agent work, rebased");
    expect(await sh(work, "rev-parse", "HEAD^{tree}")).toBe(await sh(work, "rev-parse", "agent/c1^{tree}"));
    expect(await sh(work, "merge-base", "HEAD", "agent/c1")).not.toBe(await sh(work, "rev-parse", "agent/c1"));

    expect(await standingOf(worktrees, entry)).toBe("landed");
});

// The other half of the same rewrite: work the agent never landed is still outstanding, so the guard reads trees rather
// than taking any rewritten main for one that absorbed everything.
test("a rewritten main does not swallow work the branch alone carries", async () => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");

    // Main moves on its own and is then rewritten, keeping the shared root: merge-base sits behind a tip main never held.
    await writeFile(join(work, "notes.md"), "mine\n");
    await sh(work, "add", "-A");
    await commit(work, "user work");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--amend", "-m", "user work, rebased");

    expect(await standingOf(worktrees, isolatedAgent(conversation.repos))).toBe("ready");
});

// The incident this guards: an owner's `git reset --hard origin/main` dropped two local commits every finished
// conversation's branch had synced onto, the merge-base fell back behind them, and each of those conversations read
// ready with the dropped commits as its own delta, offering to land them back. `base`, where the branch last synced,
// still says where its own work begins.
test("main reset behind the commit a branch synced onto does not hand the dropped commit to the branch", async () => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(work, "pin.json"), "local pin\n");
    await sh(work, "add", "-A");
    await commit(work, "owner's local commit");
    const synced = await syncConversation(worktrees, "c1", conversation.repos, undefined);
    const repos = conversation.repos.map((repo) => ({ ...repo, base: synced.find((moved) => moved.repo === repo.repo)?.onto ?? repo.base }));
    expect(await standingOf(worktrees, isolatedAgent(repos))).toBe("idle");

    // Dropped, and main moves on without it.
    await sh(work, "reset", "-q", "--hard", "HEAD~1");
    await writeFile(join(work, "upstream.md"), "merged upstream\n");
    await sh(work, "add", "-A");
    await commit(work, "upstream work");
    expect(await standingOf(worktrees, isolatedAgent(repos))).toBe("idle");

    // Work of its own still reads ready, and the next sync replays only that, never the dropped commit.
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "agent work");
    expect(await standingOf(worktrees, isolatedAgent(repos))).toBe("ready");
    const resynced = await syncConversation(worktrees, "c1", repos, undefined);
    expect(resynced.map((moved) => moved.blocked)).toEqual([undefined]);
    expect(await sh(conversation.cwd, "ls-files", "pin.json")).toBe("");
    expect(await sh(conversation.cwd, "log", "--format=%s", "HEAD")).not.toContain("owner's local commit");

    // And a land puts the agent's file in the tree, not the dropped one.
    await landAgent(worktrees, isolatedAgent(repos.map((repo) => ({ ...repo, base: resynced[0]?.onto ?? repo.base }))));
    const status = await sh(work, "status", "--porcelain");
    expect(status).toContain("app.ts");
    expect(status).not.toContain("pin.json");
});

// A land answers on its own card's reading while a pass over the board that began before it is still at git: that pass
// read the card as it stood before the land, and must not put "ready" back over work that has just landed.
test("a pass that began before a card was read again does not put its older reading back", async () => {
    const { worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one EDITED\nline two\nline three\n");
    const before = isolatedAgent(conversation.repos);
    const landed = await landAgent(worktrees, before);
    const held = Promise.withResolvers<void>();
    let gate: Promise<void> | undefined = held.promise;
    const git: GitRunner = async (...asked) => {
        await gate;
        return defaultGit(...asked);
    };
    const standings = createLandStandings(worktrees, git);
    const board = standings.refresh([before]);
    gate = undefined;
    await standings.refresh([isolatedAgent(landed.repos)]);
    expect(standings.of(before.id)).toBe("landed");
    held.resolve();
    await board;
    expect(standings.of(before.id)).toBe("landed");
});
