import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, symlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { stagePaths } from "../../../git/changes/changes-index.js";
import { includeProducedFiles } from "../../produced-files.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { agentRepoReview } from "../agent-changes.js";
import { landAgent } from "../land.js";
import { outstandingConflicts } from "../patch/outstanding-conflicts.js";
import { commitAll, commitFiles, headOf, landConversation, landWorkspace, lines, read, sh, write } from "./land-workspace.testing.js";

// One path of root refused, as a land reports it.
const refusedRoot = (path: string, reason: string, clean = 0) => [{ repo: "root", paths: [{ path, reason }], clean, mainBranch: "main" }];

test("a land is uncommitted changes in the main tree, each turn's on top of the last, and the diffstat is of them all", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    const head = await headOf(work);
    const nothing = await landAgent(worktrees, entry);
    expect(nothing).toMatchObject({ landed: true, changed: false, diff: { files: 0, insertions: 0, deletions: 0 } });

    await write(cwd, { "app.ts": lines({ 1: "AGENT" }), "added.ts": "new file\nsecond line\n" });
    const first = await landAgent(worktrees, entry);
    expect(first).toMatchObject({ landed: true, changed: true, diff: { files: 2, insertions: 3, deletions: 1 } });
    expect(await read(work, "app.ts")).toBe(lines({ 1: "AGENT" }));
    expect(await read(work, "added.ts")).toBe("new file\nsecond line\n");
    expect(await headOf(work)).toBe(head);
    expect(first.repos[0]?.landedTip).toBe(await headOf(cwd));

    // The owner's own uncommitted edit elsewhere in the file is no conflict: a patch applies by context, not by path.
    await write(work, { "app.ts": lines({ 1: "AGENT", 12: "OWNER" }) });
    await write(cwd, { "app.ts": lines({ 1: "AGENT", 5: "AGENT" }) });
    const second = await landAgent(worktrees, isolatedAgent(first.repos));
    expect(second).toMatchObject({ landed: true, diff: { files: 2, insertions: 4, deletions: 2 } });
    expect(await read(work, "app.ts")).toBe(lines({ 1: "AGENT", 5: "AGENT", 12: "OWNER" }));
});

// A refusal's stored report is a snapshot; its cause goes away, or turns from the owner's edit into history, with no land
// to observe it, so what is outstanding is derived afresh.
test("a clash refuses the whole land, naming the path and who holds it, and is re-derived as the main tree moves", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }), "added.ts": "brand new\n" });
    await write(work, { "app.ts": lines({ 1: "OWNER" }) });

    const refused = await landAgent(worktrees, entry);
    expect(refused).toMatchObject({ landed: false, changed: true, conflicts: refusedRoot("app.ts", "workspace", 1) });
    expect(await read(work, "app.ts")).toBe(lines({ 1: "OWNER" }));
    expect(existsSync(join(work, "added.ts"))).toBe(false);
    expect(await outstandingConflicts(worktrees, entry)).toEqual(refused.conflicts ?? []);

    await write(work, { "app.ts": lines() });
    expect(await outstandingConflicts(worktrees, entry)).toEqual([]);

    await commitFiles(work, { "app.ts": lines({ 1: "OWNER" }) });
    const diverged = refusedRoot("app.ts", "diverged", 1);
    expect(await outstandingConflicts(worktrees, entry)).toMatchObject(diverged);
    expect((await landAgent(worktrees, entry)).conflicts).toMatchObject(diverged);
});

// With auto-land off every turn ends in a measure, so it is a verdict: held work that would refuse is never "ready".
test("a measure writes nothing, holds what would land, and says what would refuse before anyone presses Land", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }), "added.ts": "new file\n" });

    const held = await landAgent(worktrees, entry, "measure");
    expect(held).toMatchObject({ landed: false, changed: true, held: true, diff: { files: 2, insertions: 2, deletions: 1 } });
    expect(held.conflicts).toBeUndefined();
    expect(held.repos[0]?.landedTip).toBeUndefined();
    expect(await sh(work, "status", "--porcelain")).toBe("");
    // The turn's work is safe on the branch all the same.
    expect(await sh(cwd, "status", "--porcelain")).toBe("");

    await write(work, { "app.ts": lines({ 1: "OWNER" }) });
    const clashing = await landAgent(worktrees, entry, "measure");
    expect(clashing.conflicts).toMatchObject(refusedRoot("app.ts", "workspace", 1));
    expect(clashing.held).toBeUndefined();
    expect(await sh(work, "status", "--porcelain")).toBe("M app.ts");

    // The cause gone, the stored refusal is retired by the next measure, and the land carries the same delta.
    await write(work, { "app.ts": lines() });
    const stored = isolatedAgent(entry.placement.repos, { landing: { conflicts: clashing.conflicts } });
    const settled = await landAgent(worktrees, stored, "measure");
    expect(settled).toMatchObject({ landed: false, held: true });
    expect(settled.conflicts).toBeUndefined();
    expect(await landAgent(worktrees, stored)).toMatchObject({ landed: true });
    expect(await read(work, "app.ts")).toBe(lines({ 1: "AGENT" }));
});

// GitHub issue #76: a checkpoint taken while the checkout lacked a folder's ignore file committed its build output, and
// every one of those files refused against the main tree's own build of it, holding the card on "resolve" forever.
test("new files the main tree ignores never hold a land, nor read as landed when they are all there is", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(work, { "x/.gitignore": "/target\n", "x/target/x.o": "the main tree's build\n" });
    await write(cwd, { "x/target/x.o": "the checkout's build\n" });
    const ignoredOnly = await landAgent(worktrees, entry);
    expect(ignoredOnly).toMatchObject({ landed: true, changed: false, advanced: true });
    expect(ignoredOnly.repos[0]?.landedTip).toBe(await headOf(cwd));

    await write(cwd, { "notes.md": "real work\n" });
    const result = await landAgent(worktrees, entry);
    expect(result).toMatchObject({ landed: true, changed: true });
    expect(result.conflicts).toBeUndefined();
    expect(await read(work, "notes.md")).toBe("real work\n");
    expect(await read(work, "x/target/x.o")).toBe("the main tree's build\n");
    expect(await outstandingConflicts(worktrees, entry)).toEqual([]);
});

// Content that reached main as a commit of its own looks unmerged to the merge-base, so every path would refuse to apply.
// The reverse probe finds it already there; the tip advances regardless, or every later land re-offers the delta forever.
test.each(["check", "measure"] as const)("work already on the main line by another commit is landed by a %s, not refused or held", async (mode) => {
    const { work, worktrees, cwd, entry } = await landConversation();
    const files = { "agent.ts": "agent work\n", "app.ts": lines({ 1: "AGENT" }) };
    const tip = await commitFiles(cwd, files);
    await commitFiles(work, files, "the same work, by hand");

    const result = await landAgent(worktrees, entry, mode);

    expect(result.landed).toBe(true);
    expect(result.conflicts).toBeUndefined();
    expect(result.held).toBeUndefined();
    expect(result.repos[0]?.landedTip).toBe(tip);
    expect(await sh(work, "status", "--porcelain")).toBe("");
});

// `changed` stays false: a door reads it as "it is in the tree now". `advanced` has every caller keep the tip, or the
// review counts the files as unlanded forever.
test.each([
    ["merged into main by hand", async (work: string, cwd: string) => void (await sh(work, "merge", "-q", "--no-ff", "-m", "land it", await commitFiles(cwd, { "agent.ts": "x\n" })))],
    ["that takes back its own edit", async (_work: string, cwd: string) => {
        await commitFiles(cwd, { "app.ts": lines({ 1: "AGENT" }) });
        await write(cwd, { "app.ts": lines() });
    }],
])("a branch %s advances the books and announces nothing", async (_case, arrange) => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await arrange(work, cwd);

    const result = await landAgent(worktrees, entry);

    expect(result).toMatchObject({ landed: true, changed: false, advanced: true });
    expect(result.conflicts).toBeUndefined();
    expect(result.repos[0]?.landedTip).toBe(await headOf(cwd));
    expect(await sh(work, "status", "--porcelain")).toBe("");
    expect((await landAgent(worktrees, isolatedAgent(result.repos))).changed).toBe(false);
});

// The subset is a patch over a pathspec, which can decline to express a removal: `--name-only` names a rename only at its
// destination, and a bare creation left the old path in the tree.
test("a delta half in main already lands its remainder: additions, both ends of a rename, a deletion and the folder it empties", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "app.ts": lines(), "src/old/doomed.ts": "delete me\n" });
    await sh(cwd, "mv", "app.ts", "moved.ts");
    await rm(join(cwd, "src/old/doomed.ts"));
    await write(cwd, { "already.ts": "already on main\n", "outstanding.ts": "still to land\n" });
    await commitFiles(work, { "already.ts": "already on main\n" }, "part of it, by hand");

    const result = await landAgent(worktrees, entry);

    expect(result.landed).toBe(true);
    expect(result.conflicts).toBeUndefined();
    expect(await read(work, "outstanding.ts")).toBe("still to land\n");
    expect(await read(work, "moved.ts")).toBe(lines());
    expect([existsSync(join(work, "app.ts")), existsSync(join(work, "src"))]).toEqual([false, false]);
});

// The merge is made against a snapshot of the tree as it stands (patch/three-way.ts), so an uncommitted edit is one side.
test.each(["committed", "uncommitted"])("merge mode lands the clean paths and leaves markers over an owner's %s edit, the index as it was", async (owner) => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }), "added.ts": "brand new\n" });
    await write(work, { "app.ts": lines({ 1: "OWNER" }) });
    if (owner === "committed") {
        await commitAll(work);
    }

    const result = await landAgent(worktrees, entry, "merge");

    expect(result).toMatchObject({ landed: true, resolving: [{ repo: "root", paths: ["app.ts"] }] });
    expect(result.conflicts).toBeUndefined();
    expect(await read(work, "added.ts")).toBe("brand new\n");
    expect(await read(work, "app.ts")).toMatch(/<<<<<<<[^]*OWNER[^]*=======[^]*AGENT[^]*>>>>>>>/);
    expect(await sh(work, "diff", "--cached", "--name-only")).toBe("");
});

// One second for the file, the index and the edit, as a fast writer leaves them; `trustctime` is what no test can set back.
test("merge mode sees an owner's edit of the same size made in the second the index was written", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    const second = 1_700_000_000;
    await sh(work, "config", "core.trustctime", "false");
    await utimes(join(work, "app.ts"), second, second);
    await sh(work, "update-index", "--refresh");
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }) });
    await write(work, { "app.ts": lines({ 1: "OWNER1" }) });
    const index = await sh(work, "rev-parse", "--path-format=absolute", "--git-path", "index");
    await Promise.all([join(work, "app.ts"), index].map((path) => utimes(path, second, second)));

    expect(await landAgent(worktrees, entry, "merge")).toMatchObject({ landed: true, resolving: [{ repo: "root", paths: ["app.ts"] }] });
    expect(await read(work, "app.ts")).toMatch(/<<<<<<<[^]*OWNER1[^]*=======[^]*AGENT[^]*>>>>>>>/);
});

test("a conflict in one repository refuses the whole composition, and no landed tip moves until all of it lands", async () => {
    const { work, worktrees } = await landWorkspace();
    const inner = join(work, "inner");
    await mkdir(inner);
    await sh(inner, "init", "-q", "--initial-branch=main");
    await commitFiles(inner, { "lib.ts": lines() });
    const { cwd: root, repos } = await worktrees.ensure("c1", []);
    const nested = worktrees.worktreeDir("c1", "inner");
    await write(root, { "app.ts": lines({ 1: "AGENT" }) });
    await write(nested, { "lib.ts": lines({ 1: "AGENT" }) });
    await write(inner, { "lib.ts": lines({ 1: "OWNER" }) });
    const tips = (landed: Awaited<ReturnType<typeof landAgent>>) => landed.repos.map(({ repo, landedTip }) => [repo, landedTip]);

    const refused = await landAgent(worktrees, isolatedAgent(repos));
    expect(refused).toMatchObject({ landed: false, conflicts: [{ repo: "inner", paths: [{ path: "lib.ts", reason: "workspace" }] }] });
    expect(await read(work, "app.ts")).toBe(lines());
    expect(await read(inner, "lib.ts")).toBe(lines({ 1: "OWNER" }));
    expect(tips(refused)).toEqual([["root", undefined], ["inner", undefined]]);

    await write(inner, { "lib.ts": lines() });
    const landed = await landAgent(worktrees, isolatedAgent(refused.repos));
    expect(landed.landed).toBe(true);
    expect([await read(work, "app.ts"), await read(inner, "lib.ts")]).toEqual([lines({ 1: "AGENT" }), lines({ 1: "AGENT" })]);
    expect(tips(landed)).toEqual([["root", await headOf(root)], ["inner", await headOf(nested)]]);
});

// A retired checkout still holds the branch's full work in the shared object store, so it is not "nothing to land".
test("a retired checkout lands from its branch, and once landed is a no-op that still reports its output", async () => {
    const { work, worktrees, cwd, entry, conversation } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }), "added.ts": "new file\n" });
    await worktrees.retire("c1", conversation.repos, "fix the thing");
    expect(existsSync(cwd)).toBe(false);

    const result = await landAgent(worktrees, entry);
    expect(result).toMatchObject({ landed: true, changed: true, diff: { files: 2 } });
    expect(await read(work, "added.ts")).toBe("new file\n");
    expect(result.repos[0]?.landedTip).toBe(await sh(work, "rev-parse", "agent/c1"));
    expect(await landAgent(worktrees, isolatedAgent(result.repos))).toMatchObject({ landed: true, changed: false, diff: { files: 2 } });
});

// A turn that cuts a branch of its own (a CI branch to push) leaves the checkout on it; the work is still on agent/<id>.
test("a checkout the turn left on a branch of its own still lands what agent/<id> holds", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    const tip = await commitFiles(cwd, { "app.ts": lines({ 1: "AGENT" }) });
    await sh(cwd, "checkout", "-q", "-b", "ci/push-me", "HEAD~1");

    const result = await landAgent(worktrees, entry);

    expect(result).toMatchObject({ landed: true, changed: true });
    expect(await read(work, "app.ts")).toBe(lines({ 1: "AGENT" }));
    expect(result.repos[0]?.landedTip).toBe(tip);
});

test("a discard fired during an in-flight land queues behind the repo lock: land finishes first", async () => {
    const { work, worktrees, cwd, entry, conversation } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }) });
    const paused = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const pausingGit: typeof defaultGit = async (dir, args) => {
        if (args[0] === "apply" && args[1] === "--check") {
            paused.resolve();
            await gate.promise;
        }
        return defaultGit(dir, args);
    };

    const landing = landAgent(worktrees, entry, "check", "outstanding", undefined, undefined, pausingGit);
    await paused.promise;
    const removing = worktrees.remove("c1", conversation.repos);
    // A discard past the lock ends this wait by itself, long before the timer: a slow machine can only make it lenient.
    await Promise.race([removing, new Promise((resolve) => setTimeout(resolve, 100))]);
    expect(existsSync(cwd)).toBe(true);

    gate.resolve();
    expect((await landing).landed).toBe(true);
    await removing;
    expect(await read(work, "app.ts")).toBe(lines({ 1: "AGENT" }));
    expect(existsSync(cwd)).toBe(false);
});

test("renames and deletions land, folders they empty pruned; a refused land keeps the tip its recovery measures from", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "app.ts": lines(), "src/old/deep/legacy.ts": "old\n" });
    await sh(cwd, "mv", "app.ts", "renamed.ts");
    await rm(join(cwd, "src/old/deep/legacy.ts"));
    const landed = await landAgent(worktrees, entry);
    expect(landed.landed).toBe(true);
    expect([existsSync(join(work, "app.ts")), existsSync(join(work, "src"))]).toEqual([false, false]);
    expect(await read(work, "renamed.ts")).toBe(lines());

    await write(cwd, { "renamed.ts": lines({ 1: "AGENT" }) });
    await write(work, { "renamed.ts": lines({ 1: "OWNER" }) });
    const refused = await landAgent(worktrees, isolatedAgent(landed.repos));
    expect(refused.landed).toBe(false);
    expect(refused.repos[0]?.landedTip).toBe(landed.repos[0]?.landedTip);
    await write(work, { "renamed.ts": lines() });
    expect((await landAgent(worktrees, isolatedAgent(refused.repos))).landed).toBe(true);
    expect(await read(work, "renamed.ts")).toBe(lines({ 1: "AGENT" }));
});

// Probed at its destination alone, a rename with edits looks like a bare creation, which applies against anything.
test("a user edit under a rename-with-edits is a conflict at the new name, with no half of the rename written", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await sh(cwd, "mv", "app.ts", "moved.ts");
    await write(cwd, { "moved.ts": lines({ 1: "AGENT" }) });
    await write(work, { "app.ts": lines({ 1: "OWNER" }) });

    expect(await landAgent(worktrees, entry)).toMatchObject({ landed: false, conflicts: refusedRoot("moved.ts", "workspace") });
    expect(await read(work, "app.ts")).toBe(lines({ 1: "OWNER" }));
    expect(existsSync(join(work, "moved.ts"))).toBe(false);
});

// A patch spanned from the landed tip can carry pre-images main has moved past, a conflict the merge already reconciled.
test("after merging main into the branch, land measures from the merge-base, not the stale landedTip", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }) });
    const first = await landAgent(worktrees, entry);
    await commitAll(work, "commit landed work");
    const others = await commitFiles(work, { "app.ts": lines({ 1: "AGENT", 7: "OTHERS" }) });
    await sh(cwd, "merge", "-q", "-m", "sync", others);
    // Its hunk's context reaches the line someone else changed.
    await write(cwd, { "app.ts": lines({ 1: "AGENT", 4: "AGAIN", 7: "OTHERS" }) });

    const second = await landAgent(worktrees, isolatedAgent(first.repos));

    expect(second.landed).toBe(true);
    expect(second.conflicts).toBeUndefined();
    expect(await read(work, "app.ts")).toBe(lines({ 1: "AGENT", 4: "AGAIN", 7: "OTHERS" }));
});

// Incompressible on purpose: a compressible blob would deflate under the git runner's 16 MiB stdout ceiling.
test("a delta whose patch is larger than the runner's 16 MiB stdout ceiling still lands", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    const size = 18 * 1024 * 1024;
    await write(cwd, { "big.bin": randomBytes(size) });
    expect((await landAgent(worktrees, entry)).landed).toBe(true);
    expect((await stat(join(work, "big.bin"))).size).toBe(size);
});

test("a binary file both sides changed conflicts as `binary`, not `workspace`", async () => {
    const png = (...rest: number[]): Uint8Array => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, ...rest]);
    const { work, worktrees, cwd, entry } = await landConversation({ "logo.png": png(1, 2) });
    await write(cwd, { "logo.png": png(0xaa) });
    await write(work, { "logo.png": png(0xcc) });
    expect((await landAgent(worktrees, entry)).conflicts).toMatchObject(refusedRoot("logo.png", "binary"));
});

// `git apply --check` passes a symlink over a directory (a directory may stand where a file will go) and the write then
// refuses: reported as this repo's conflict at the path, rather than thrown as an error naming nothing.
test("a write the tree refuses after a clean preflight reports the path as a conflict instead of throwing", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "pkg/index.ts": "export {};\n" });
    // Untracked, so no diff sees it, and not a folder a checkout mirrors itself (node_modules, dist).
    await write(work, { "pkg/vendor/dep/index.js": "module.exports = {};\n" });
    await symlink("../shared", join(cwd, "pkg", "vendor"));
    await write(cwd, { "pkg/index.ts": "export const x = 1;\n" });

    const result = await landAgent(worktrees, entry);

    expect(result).toMatchObject({ landed: false, conflicts: refusedRoot("pkg/vendor", "workspace", 1) });
    expect(existsSync(join(work, "pkg", "vendor", "dep", "index.js"))).toBe(true);
    // Refused before any tip moved: the next land carries the same delta.
    expect(result.repos[0]?.landedTip).toBeUndefined();
});

// What reached main once as `.trun/` and `.bench/`. Staging a scratch file is somebody's decision to include it.
test("scratch stays behind, listed apart in the review, until it is staged in the checkout", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, { ".bench/out/run.out": "12 passed\n", "debug.log": "trace\n", "feature.ts": "export {};\n" });

    expect(await landAgent(worktrees, entry)).toMatchObject({ landed: true, diff: { files: 1, insertions: 1, deletions: 0 } });
    expect([".bench", "debug.log", "feature.ts"].map((path) => existsSync(join(work, path)))).toEqual([false, false, true]);
    const review = await agentRepoReview(worktrees, entry, entry.placement.repos[0]!);
    expect(review.changes.map((change) => change.path)).toEqual(["feature.ts"]);
    expect(review.scratch).toEqual([
        { path: ".bench/", reason: "hidden", files: 1, bytes: 10 },
        { path: "debug.log", reason: "byproduct", files: 1, bytes: 6 },
    ]);

    await stagePaths(cwd, ["debug.log"]);
    await landAgent(worktrees, entry);
    expect(await read(work, "debug.log")).toBe("trace\n");
});

test("an ignored document the turn is recorded as making lands byte for byte with the rest", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    const bytes = Uint8Array.from([80, 75, 3, 4, 0, 255, 13, 10]);
    await write(cwd, { ".gitignore": "*.odt\n", "letter.odt": bytes });
    const transcripts = unstubbed<Services["transcripts"]>("transcripts", {
        read: async () => [{ role: "assistant", text: "Done", tools: [{ id: "made", name: "Bash", category: "execute", status: "completed", locations: [{ path: "letter.odt" }] }] }],
    });
    await includeProducedFiles({ transcripts, agentWorktrees: worktrees }, entry);
    expect((await landAgent(worktrees, entry)).landed).toBe(true);
    expect(new Uint8Array(await readFile(join(work, "letter.odt")))).toEqual(bytes);
});
