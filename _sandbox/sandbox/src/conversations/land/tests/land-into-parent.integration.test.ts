import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { childActor } from "../../../auth/principal.js";
import { droppedRef } from "../../../git/agent-refs.js";
import type { IsolatedAgent, RepoRecord } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { landAgent } from "../land.js";
import { createLandStandings } from "../standing.js";
import { syncBeforeLand, syncConversation } from "../sync.js";
import { commitAll, commitFiles, headOf, landWorkspace, lines, read, sh, write } from "./land-workspace.testing.js";

// A spawned child cut from its parent's checkout works for the parent as the parent's in-process subagents do: its own
// work, and only its own, goes into the parent's checkout, never into the main tree, and a clash with what the parent
// has written holds it off whole.

const CHECKOUT = "export const checkout = true;\n";

// A workspace, a parent conversation that has committed work of its own, and a child cut from that commit.
const family = async (files?: Parameters<typeof landWorkspace>[0]) => {
    const { work, worktrees } = await landWorkspace(files);
    const { cwd: parent, repos: parentRepos } = await worktrees.ensure("p1", []);
    const cut = await commitFiles(parent, { "app.ts": lines({ 2: "PARENT" }) }, "Agent: before starting c1");
    const child = (await worktrees.ensure("c1", [], [{ repo: "root", base: cut }])).cwd;
    const land = (entry: IsolatedAgent, mode: "check" | "merge" | "measure" = "check", git?: GitRunner) => landAgent(worktrees, entry, mode, "outstanding", "p1", undefined, git);
    const syncChild = (repo: Partial<RepoRecord>) => syncConversation(worktrees, "c1", [{ repo: "root", base: cut, ...repo }], "port checkout", { kind: "parent", parent: "p1" });
    return { work, worktrees, parent, parentEntry: isolatedAgent(parentRepos, { id: "p1" }), child, cut, entry: childEntry([{ repo: "root", base: cut }]), land, syncChild };
};

// The child's registry entry as the daemon files it: cut from its parent (placement.parent), standing on the cut.
const childEntry = (repos: readonly RepoRecord[], conflicts?: IsolatedAgent["landing"]["conflicts"]): IsolatedAgent => {
    const agent = isolatedAgent(repos, { id: "c1", identity: { startedBy: childActor("p1") }, landing: { conflicts } });
    return { ...agent, placement: { ...agent.placement, parent: "p1" } };
};

const pathsOf = (result: Awaited<ReturnType<typeof landAgent>>) => result.conflicts?.flatMap(({ paths }) => paths);

test("lands a child's own work alone, uncommitted: into its parent's checkout and not the main tree, or into the main tree without the parent's", async () => {
    const { work, worktrees, parent, child, cut, entry, land } = await family();
    await write(child, { "checkout.ts": CHECKOUT });

    const landed = await land(entry);
    expect({ landed: landed.landed, changed: landed.changed, into: landed.into, tip: landed.repos[0]?.landedTip }).toEqual({ landed: true, changed: true, into: "p1", tip: await headOf(child) });
    expect([await headOf(parent), await sh(parent, "status", "--porcelain")]).toEqual([cut, "?? checkout.ts"]);
    expect(existsSync(join(work, "checkout.ts"))).toBe(false);

    // Measured from the parent commit it was cut from, never from the main line, even with its parent gone.
    expect((await landAgent(worktrees, entry)).landed).toBe(true);
    expect([await read(work, "checkout.ts"), await read(work, "app.ts")]).toEqual([CHECKOUT, lines()]);
});

// A home conversation judges its children's work before it takes any (land-target.ts holdsChildren): the work waits on
// their branches until the home merges it.
test("a child held for its parent writes nothing into the parent's checkout until the parent merges it", async () => {
    const { parent, child, entry, land } = await family();
    await write(child, { "checkout.ts": CHECKOUT });
    const held = await land(entry, "measure");
    expect({ landed: held.landed, held: held.held, changed: held.changed, into: held.into, files: held.diff.files }).toEqual({ landed: false, held: true, changed: true, into: "p1", files: 1 });
    expect(existsSync(join(parent, "checkout.ts"))).toBe(false);
    expect((await land(childEntry(held.repos), "merge")).landed).toBe(true);
    expect(await read(parent, "checkout.ts")).toBe(CHECKOUT);
});

// 2026-12-07: a child's land clashed with its parent's uncommitted edits and was filed as the owner's own edits
// (`workspace`). The standing probe read those paths in the owner's main tree, found them clean there and called the
// refusal cleared: the card offered Land now, every press met the same clash, and no Resolve was offered.
test("holds the whole land off the parent's checkout where it clashes with the parent's edits, a conflict the child can resolve", async () => {
    const { worktrees, parent, parentEntry, child, entry, land } = await family();
    const again = lines({ 2: "PARENT AGAIN" });
    await write(parent, { "app.ts": again });
    await write(child, { "app.ts": lines({ 2: "CHILD" }), "checkout.ts": CHECKOUT });

    const held = await land(entry);
    expect({ landed: held.landed, into: held.into, paths: pathsOf(held) }).toEqual({ landed: false, into: "p1", paths: [{ path: "app.ts", reason: "diverged" }] });
    // Not even the file that would have applied.
    expect([existsSync(join(parent, "checkout.ts")), await read(parent, "app.ts")]).toEqual([false, again]);

    const standings = createLandStandings(worktrees);
    await standings.refresh([parentEntry, childEntry(held.repos, held.conflicts)]);
    expect([standings.of("c1"), ...standings.causesOf("c1")]).toEqual(["conflict", "diverged"]);
});

// 2026-12-22 (falcon-zj7q): the merge was in the parent's checkout, markers and all, and the parent was told "Nothing was
// written". The daemon's git leaves a file's mode alone (core.fileMode=false), so the script the child had added as
// executable read back as a plain file, which the read-back took for a write that never happened.
test("a merge that brings an executable file beside a clash is landed with its markers, not called unwritten", async () => {
    const { parent, child, entry, land } = await family();
    await write(parent, { "app.ts": lines({ 2: "PARENT AGAIN" }) });
    await write(child, { "app.ts": lines({ 2: "CHILD" }), "run.mjs": "#!/usr/bin/env node\n" });
    await sh(child, "add", "--chmod=+x", "run.mjs");

    const merged = await land(entry, "merge");
    expect({ landed: merged.landed, conflicts: merged.conflicts, resolving: merged.resolving }).toEqual({ landed: true, conflicts: undefined, resolving: [{ repo: "root", paths: ["app.ts"] }] });
    expect(await read(parent, "app.ts")).toContain("<<<<<<<");
    expect((await stat(join(parent, "run.mjs"))).mode & 0o111).not.toBe(0);
});

// 2026-12-02: a child's land into its parent clashed and was held. The parent ported the work by hand (`git diff` into
// `git apply --3way`), kept editing the same files, never called `settle`, and was landed. The child read `conflict` and
// called the owner for good. Its standing now reads the parent's branch, so the parent's land clears it with no settle,
// while work the parent kept back still calls.
test("a held child its parent ported by hand and edited on top reads landed once the parent lands, with no settle", async () => {
    const { worktrees, parent, parentEntry, child, entry, land } = await family();
    const checkout = ["export const checkout = true;", "export const total = 1;", "export const tax = 0;", "export const items = [];", "export const open = false;"];
    // The parent's own line where the child adds one, committed as a sync commits it.
    const noted = (...notes: readonly string[]): string => lines({ 2: ["PARENT", ...notes].join("\n") });
    await commitFiles(parent, { "app.ts": noted("parent's note") });
    await commitFiles(child, { "app.ts": noted("child's note"), "checkout.ts": `${checkout.join("\n")}\n` });
    const held = await land(entry);
    expect(pathsOf(held)).toEqual([{ path: "app.ts", reason: "diverged" }]);
    const standings = createLandStandings(worktrees);
    const standingWith = async (parentNow: IsolatedAgent): Promise<string> => {
        await standings.refresh([parentNow, childEntry(held.repos, held.conflicts)]);
        return standings.of("c1");
    };
    expect(await standingWith(parentEntry)).toBe("conflict");

    // Half of it: the parent keeps its own app.ts. What the child changed there is still only on its branch.
    await commitFiles(parent, { "checkout.ts": `${checkout.join("\n")}\n` });
    expect(await standingWith(parentEntry)).toBe("conflict");

    // The rest: both notes kept, and the child's file edited on top. Then the parent lands, and nobody says settle.
    // Main's HEAD never holds any of it: the landed work waits in the tree, uncommitted, for the owner.
    await write(parent, { "app.ts": noted("parent's note", "child's note"), "checkout.ts": `${checkout.with(2, "export const tax = 0.23;").join("\n")}\nexport const currency = "EUR";\n` });
    const landed = await landAgent(worktrees, parentEntry);
    expect(landed.landed).toBe(true);
    expect(await standingWith(isolatedAgent(landed.repos, { id: "p1" }))).toBe("landed");
});

// Before each turn and each land a child follows its parent: what the parent has written since is committed there
// first, and only the child's own commits are replayed onto it, so its delta stays its own.
test("syncs a child onto its parent's newest work, committing the parent's remainder and replaying only the child's commits", async () => {
    const { worktrees, parent, child, cut, land, syncChild } = await family();
    const tip = await commitFiles(child, { "checkout.ts": CHECKOUT }, "Agent: the child's turn");
    // The parent carries on: one committed step and one still in its tree.
    await commitFiles(parent, { "pricing.ts": "export const plans = [];\n" });
    await write(parent, { "notes.md": "still writing\n" });
    // Rebased onto main for want of an upstream, it would carry its parent's work.
    expect(await syncConversation(worktrees, "c1", [{ repo: "root", base: cut }], "port checkout", { kind: "none" })).toEqual([]);
    expect(await headOf(child)).toBe(tip);

    const [synced] = await syncChild({});
    const parentTip = await headOf(parent);
    expect({ onto: synced?.onto, blocked: synced?.blocked }).toEqual({ onto: parentTip, blocked: undefined });
    expect(await sh(parent, "status", "--porcelain")).toBe("");
    expect(await sh(child, "log", "--format=%s", `${parentTip}..HEAD`)).toBe("Agent: the child's turn");
    expect(await read(child, "notes.md")).toBe("still writing\n");

    expect((await land(childEntry([{ repo: "root", base: parentTip }]))).landed).toBe(true);
    expect(await sh(parent, "status", "--porcelain")).toBe("?? checkout.ts");
});

// 2026-12-25: told to catch up, a child rebased itself onto its parent's commit, and its record kept the base it was cut
// from. Each later sync then replayed the parent's own commits and clashed, and its land was refused over files it never
// touched: 985 of them, where it had written 193.
test("a child that rebased itself onto its parent's work owes only its own, whether or not the parent has moved on since", async () => {
    const { worktrees, parent, child, cut, land } = await family();
    await commitFiles(child, { "checkout.ts": CHECKOUT }, "Agent: the child's turn");
    const caughtUp = await commitFiles(parent, { "pricing.ts": lines({ 3: "FIRST" }) }, "Agent: the parent's pricing");
    await sh(child, "rebase", "-q", caughtUp);

    const recorded: RepoRecord[][] = [];
    const sync = (base: string) =>
        syncBeforeLand(worktrees, { id: "c1", repos: [{ repo: "root", base }] }, async (_id, repos) => void recorded.push([...repos]), { kind: "parent", parent: "p1" });
    expect(await sync(cut)).toEqual([{ repo: "root", base: caughtUp }]);

    // The parent rewrites the very lines the child now carries from it.
    const moved = await commitFiles(parent, { "pricing.ts": lines({ 3: "SECOND" }) }, "Agent: the parent's pricing again");
    const repos = await sync(cut);
    expect(repos).toEqual([{ repo: "root", base: moved }]);
    expect(recorded).toEqual([[{ repo: "root", base: caughtUp }], [{ repo: "root", base: moved }]]);

    expect((await land(childEntry(repos))).landed).toBe(true);
    expect([await sh(parent, "status", "--porcelain"), await read(parent, "pricing.ts")]).toEqual(["?? checkout.ts", lines({ 3: "SECOND" })]);
});

test("a child's own clash after such a rebase names its own file alone", async () => {
    const { worktrees, parent, child, cut, land } = await family();
    const caughtUp = await commitFiles(parent, { "pricing.ts": lines({ 3: "FIRST" }) }, "Agent: the parent's pricing");
    await sh(child, "rebase", "-q", caughtUp);
    await commitFiles(child, { "app.ts": lines({ 2: "CHILD" }) }, "Agent: the child's turn");
    await commitFiles(parent, { "app.ts": lines({ 2: "PARENT AGAIN" }), "pricing.ts": lines({ 3: "SECOND" }) }, "Agent: the parent carries on");

    const repos = await syncBeforeLand(worktrees, { id: "c1", repos: [{ repo: "root", base: cut }] }, async () => undefined, { kind: "parent", parent: "p1" });
    expect(repos).toEqual([{ repo: "root", base: caughtUp }]);
    expect(pathsOf(await land(childEntry(repos)))).toEqual([{ path: "app.ts", reason: "diverged" }]);
});

// THE 2026-10-20 INCIDENT, end to end: the parent renamed a file the child then edited, and the child also moved a file
// the repository derives. A `merge` reported "conflict markers to resolve" and wrote nothing, the child read landed, and
// its next catch-up rebased every commit away. Each step is now held to what the tree actually holds.
const FRAMES = "src/run/error-frames.ts";
const RENAMED = "src/run/frames/error-frames.ts";
const lock = (v: number) => ({ "lock.json": `{ "v": ${v} }\n` });

// A family over a derived lock and the file about to be renamed. The child edits both; the parent renames the file, and,
// where asked, edits the same line. The child's tip is what is handed back with it.
const renameFamily = async (parentLine?: string) => {
    const kin = await family({ "app.ts": lines(), ".gitattributes": "lock.json merge=derived\n", ...lock(1), [FRAMES]: lines() });
    await sh(kin.work, "config", "merge.derived.driver", "true");
    const tip = await commitFiles(kin.child, { [FRAMES]: lines({ 5: "CHILD" }), ...lock(2) }, "Agent: the child's turn");
    await write(kin.parent, { "src/run/frames/.gitkeep": "" });
    await sh(kin.parent, "mv", FRAMES, RENAMED);
    await write(kin.parent, { ...(parentLine === undefined ? {} : { [RENAMED]: lines({ 5: parentLine }) }), ...lock(3) });
    return { ...kin, tip };
};

test("a child that edited a file its parent renamed is held with nothing written, and merged as markers in the file under its new name, never the derived lock", async () => {
    const { parent, tip, entry, land } = await renameFamily("PARENT");
    await commitAll(parent, "Agent: the parent renames");

    const held = await land(entry);
    expect({ landed: held.landed, paths: pathsOf(held), tip: held.repos[0]?.landedTip }).toEqual({ landed: false, paths: [{ path: FRAMES, reason: "diverged" }], tip: undefined });
    expect(await sh(parent, "status", "--porcelain")).toBe("");

    const merged = await land(entry, "merge");
    expect({ landed: merged.landed, resolving: merged.resolving, tip: merged.repos[0]?.landedTip }).toEqual({ landed: true, resolving: [{ repo: "root", paths: [RENAMED] }], tip });
    expect(await read(parent, RENAMED)).toMatch(/<<<<<<<[^]*PARENT[^]*CHILD/u);
    expect([existsSync(join(parent, FRAMES)), await read(parent, "lock.json")]).toEqual([false, lock(3)["lock.json"]]);

    // Merged again, nothing is outstanding and nothing is written: never "in your checkout now" twice.
    const again = await land(childEntry(merged.repos), "merge");
    expect({ landed: again.landed, changed: again.changed, resolving: again.resolving }).toEqual({ landed: true, changed: false, resolving: undefined });
});

test("a merge follows a rename the parent has not committed, through its uncommitted edits, with no markers where nothing clashes", async () => {
    const { parent, entry, land } = await renameFamily();
    const merged = await land(entry, "merge");
    expect({ landed: merged.landed, resolving: merged.resolving }).toEqual({ landed: true, resolving: undefined });
    expect(await read(parent, RENAMED)).toBe(lines({ 5: "CHILD" }));
    // The parent's own staged rename is still what its index holds: the merge writes the working tree alone.
    expect(await sh(parent, "diff", "--cached", "--name-status", "-M")).toContain(RENAMED);
});

// A tree that takes a write and does not hold it afterwards (what `git apply --3way` did with a renamed file) is
// stood in for by a runner whose `apply` writes nothing.
const applyWritesNothing: GitRunner = async (dir, args, env) =>
    args[0] === "apply" && !args.includes("--check") ? { stdout: "", stderr: "" } : defaultGit(dir, args, env);

test.each(["check", "merge"] as const)("a %s land whose write the tree does not hold is a conflict, and its tip does not move", async (mode) => {
    const { parent, child, entry, land } = await family();
    await commitFiles(parent, { "app.ts": lines({ 2: "PARENT AGAIN" }) });
    await write(child, { "checkout.ts": CHECKOUT, ...(mode === "merge" ? { "app.ts": lines({ 2: "CHILD" }) } : {}) });

    const landed = await land(entry, mode, applyWritesNothing);
    expect({ landed: landed.landed, resolving: landed.resolving, repos: landed.repos }).toEqual({ landed: false, resolving: undefined, repos: entry.placement.repos });
    expect(pathsOf(landed)).toContainEqual({ path: "checkout.ts", reason: "diverged" });
});

test("a child's catch-up keeps every commit its parent does not hold, whatever its landed tip says", async () => {
    // The rung the old merge left: the child's whole tip recorded landed, though nothing of it reached the parent.
    const { work, parent, child, tip, syncChild } = await renameFamily();
    const head = await commitAll(parent, "Agent: the parent renames");

    const [root] = await syncChild({ landedTip: tip });
    expect({ onto: root?.onto, blocked: root?.blocked }).toEqual({ onto: head, blocked: undefined });
    // Replayed, not dropped: the child's edit followed the rename onto the parent's newest commit.
    expect(await sh(child, "rev-list", "--count", `${head}..HEAD`)).toBe("1");
    expect(await read(child, RENAMED)).toBe(lines({ 5: "CHILD" }));
    expect(await sh(work, "for-each-ref", droppedRef("c1"))).toBe("");
});

test("a child's catch-up drops what it landed once the parent holds it, pinning the tip it had", async () => {
    const { work, parent, child, entry, land, syncChild } = await family();
    await write(child, { "checkout.ts": CHECKOUT });
    const landed = await land(entry);
    expect(landed.landed).toBe(true);
    const before = await commitFiles(child, { "more.ts": "export const more = true;\n" }, "Agent: the child's next turn");

    const [root] = await syncChild(landed.repos[0] ?? {});
    const head = await headOf(parent);
    expect({ onto: root?.onto, blocked: root?.blocked }).toEqual({ onto: head, blocked: undefined });
    expect(await sh(child, "log", "--format=%s", `${head}..HEAD`)).toBe("Agent: the child's next turn");
    expect(await sh(work, "rev-parse", droppedRef("c1"))).toBe(before);
});
