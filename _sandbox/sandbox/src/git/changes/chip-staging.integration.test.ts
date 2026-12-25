import { existsSync } from "node:fs";
import { join } from "node:path";
import { DISCARDABLE_SIDES, discardOutcome, scopedPaths } from "@intentic/sandbox-contract/schemas/git/git-scope";
import { UNATTRIBUTED_ORIGIN } from "@intentic/sandbox-contract/schemas/git/git";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { SETTLES, waitFor } from "@intentic/testing/bun";

import { createApp } from "../../app.js";
import { clientFor } from "../../harness/route-client.testing.js";
import { tempWorkspace } from "../../harness/route-fakes.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { isolatedAgent } from "../../conversations/registry/agents-store.testing.js";
import { commit, newRepo, sh, write } from "../git.testing.js";
import { changedFiles } from "./changes.js";
import { commitIndex, discardPaths, stagePaths, unstagePaths } from "./changes-index.js";
import { indexEntries, writeIndexEntries } from "./chip-staging.js";

// The Changes panel's origin chips over the daemon's routes against a real repository, so what git ends up holding is
// what is asserted: a chip's on/off is exactly reversible, and a scoped discard touches what the panel's question names.

// A workspace whose root is a real repo with one commit of `files`, and a client whose git verbs are the real ones.
const realRoot = async (files: Record<string, string>, origins: Record<string, readonly string[]>, over: Parameters<typeof services>[0] = {}) => {
    const workspace = tempWorkspace([]);
    const git = { ...services().git, changedFiles, stagePaths, unstagePaths, discardPaths, commitIndex, indexEntries, writeIndexEntries };
    const agentOrigins = { forRepo: async () => origins, identify: () => ({}), metrics: () => ({}) };
    return { dir: await newRepo(workspace.root, files), client: clientFor(createApp(services({ workspace, git, agentOrigins, ...over }))) };
};

const stagedPaths = async (dir: string): Promise<string[]> => (await changedFiles(dir)).staged.map((change) => change.path).toSorted();
// The index's own copy of a file, which is what the next commit records.
const indexCopy = (dir: string, path: string): Promise<string> => sh(dir, "show", `:${path}`);

test("lighting then clearing the You chip leaves the owner's own staging as it was, a partial one included", async () => {
    const { dir, client } = await realRoot({ "mine.ts": "m1\n", "notes.ts": "a\nb\nc\nd\ne\nf\ng\nh\n", "agent.ts": "x\n" }, {
        "agent.ts": ["a1"],
    });
    // The owner's own work: mine.ts staged whole, notes.ts staged at an intermediate version (what `git add -p` leaves).
    await write(dir, { "mine.ts": "m2\n" });
    await sh(dir, "add", "mine.ts");
    await write(dir, { "notes.ts": "A\nb\nc\nd\ne\nf\ng\nh\n" });
    await sh(dir, "add", "notes.ts");
    await write(dir, { "notes.ts": "A\nb\nc\nd\ne\nf\ng\nH-not-ready\n", "agent.ts": "y\n", "also-mine.ts": "new\n" });

    await client.git.stage({ repo: "root", chip: UNATTRIBUTED_ORIGIN });
    // Lit: every one of the owner's unstaged files is staged whole, the agent's left alone.
    expect(await stagedPaths(dir)).toEqual(["also-mine.ts", "mine.ts", "notes.ts"]);
    expect(await indexCopy(dir, "notes.ts")).toBe("A\nb\nc\nd\ne\nf\ng\nH-not-ready");

    await client.git.unstage({ repo: "root", chip: UNATTRIBUTED_ORIGIN });
    // Cleared: the index as it was before the chip, the half-staged notes.ts at its half.
    expect(await stagedPaths(dir)).toEqual(["mine.ts", "notes.ts"]);
    expect(await indexCopy(dir, "notes.ts")).toBe("A\nb\nc\nd\ne\nf\ng\nh");
    expect(await indexCopy(dir, "mine.ts")).toBe("m2");
    // The new file the chip staged is untracked again, not deleted.
    expect((await changedFiles(dir)).unstaged).toContainEqual(expect.objectContaining({ path: "also-mine.ts", status: "added" }));
});

test("one on/off of the You chip mid-merge keeps the incoming branch's staged result and the merge itself", async () => {
    const { dir, client } = await realRoot({ "conflict.ts": "base\n", "incoming.ts": "base\n" }, {});
    await sh(dir, "checkout", "-q", "-b", "side");
    await commit(dir, { "conflict.ts": "theirs\n", "incoming.ts": "from side\n" });
    await sh(dir, "checkout", "-q", "main");
    await commit(dir, { "conflict.ts": "ours\n" });
    await sh(dir, "merge", "side").catch(() => undefined);
    expect(await stagedPaths(dir)).toEqual(["incoming.ts"]);
    await write(dir, { "own-edit.ts": "mine\n" });

    await client.git.stage({ repo: "root", chip: UNATTRIBUTED_ORIGIN });
    // A chip never resolves a conflict for the owner.
    expect((await changedFiles(dir)).conflicted.map((change) => change.path)).toEqual(["conflict.ts"]);
    await client.git.unstage({ repo: "root", chip: UNATTRIBUTED_ORIGIN });

    expect(await stagedPaths(dir)).toEqual(["incoming.ts"]);
    await write(dir, { "conflict.ts": "resolved\n" });
    await sh(dir, "add", "conflict.ts");
    await sh(dir, "commit", "-qm", "merge side");
    expect(await sh(dir, "show", "HEAD:incoming.ts")).toBe("from side");
    expect((await sh(dir, "rev-list", "--parents", "-n", "1", "HEAD")).split(" ")).toHaveLength(3);
});

test("clearing a chip leaves alone a file staged differently since, and everything once a commit took the staging", async () => {
    const { dir, client } = await realRoot({ "a.ts": "a1\n", "b.ts": "b1\n" }, {});
    await write(dir, { "a.ts": "a2\n", "b.ts": "b2\n" });
    await client.git.stage({ repo: "root", chip: UNATTRIBUTED_ORIGIN });
    // The owner restages a.ts at a newer version by hand: that is their decision, which clearing must not undo.
    await write(dir, { "a.ts": "a3\n" });
    await sh(dir, "add", "a.ts");
    await client.git.unstage({ repo: "root", chip: UNATTRIBUTED_ORIGIN });
    expect(await stagedPaths(dir)).toEqual(["a.ts"]);
    expect(await indexCopy(dir, "a.ts")).toBe("a3");

    // Lit again and committed: HEAD moved, so a late clear (a second tab, a stale click) takes nothing out.
    await client.git.stage({ repo: "root", chip: UNATTRIBUTED_ORIGIN });
    await client.git.commit({ repo: "root", message: "chore: take it" });
    await write(dir, { "b.ts": "b3\n" });
    await sh(dir, "add", "b.ts");
    await client.git.unstage({ repo: "root", chip: UNATTRIBUTED_ORIGIN });
    expect(await stagedPaths(dir)).toEqual(["b.ts"]);
});

// The panel builds its discard question from the scanned rows with the contract's scopedPaths and discardOutcome; the
// daemon resolves the scope it is sent with the same two. Read off a real scan, the question's list of files leaving
// the disk is exactly what the discard deletes, the owner's rename out of the agent's file included.
test("a discard under an origin deletes exactly the files the question built from the scan names", async () => {
    const body = Array.from({ length: 10 }, (_, line) => `export const v${line} = ${line};\n`).join("");
    const { dir, client } = await realRoot({ "util.ts": body, "other.ts": "o1\n" }, { "util.ts": ["a1"], "other.ts": ["a1"] });
    await write(dir, { "other.ts": "o2\n" });
    await sh(dir, "mv", "util.ts", "helpers.ts");
    await write(dir, { "helpers.ts": `${body}export const ownersOwnNewWork = true;\n` });
    await sh(dir, "add", "helpers.ts");
    await write(dir, { "mine.ts": "owner's own\n" });

    const scanned = (await client.git.changes()).repos.find((repo) => repo.repo === "root");
    if (scanned === undefined) {
        throw new Error("root not scanned");
    }
    const asked = discardOutcome(scanned, scopedPaths(scanned, DISCARDABLE_SIDES, { origin: "a1" }, scanned.origins ?? {}));
    expect(asked).toEqual({ deletes: ["helpers.ts"], restores: ["util.ts", "other.ts"] });
    // Under "You" the same rename is not the owner's: neither the question nor the scope reaches it.
    const yours = scopedPaths(scanned, DISCARDABLE_SIDES, { origin: UNATTRIBUTED_ORIGIN }, scanned.origins ?? {});
    expect(yours).toEqual(["mine.ts"]);

    await client.git.discard({ repo: "root", scope: { origin: "a1" } });
    expect(existsSync(join(dir, "helpers.ts"))).toBe(false);
    expect(existsSync(join(dir, "util.ts"))).toBe(true);
    expect(existsSync(join(dir, "mine.ts"))).toBe(true);
});

// Land, the chip and Commit pressed in a row, with nobody there for the last two by the time they can be done.
test("a commit queued while the work lands waits for the land, then stages and commits that conversation's files alone", async () => {
    const { agents, conversations } = services();
    const entry = isolatedAgent([{ repo: "root", base: "a".repeat(40) }], { id: "a1" });
    const { dir, client } = await realRoot({ "agent.ts": "x\n", "mine.ts": "m\n" }, { "agent.ts": ["a1"] }, {
        conversations,
        // SAFETY: of the card the queue reads its message, and it has none.
        agents: { ...agents, entry: (id) => (id === "a1" ? entry : undefined), get: (id) => (id === "a1" ? ({ id } as AgentSummary) : undefined) },
    });
    const land = Promise.withResolvers<void>();
    const landing = conversations.withLandLease("a1", async () => {
        await land.promise;
        await write(dir, { "agent.ts": "landed\n" });
    });
    await write(dir, { "mine.ts": "not ready\n" });

    const queued = await client.git.queueLandingCommit({ origin: "a1", message: "feat: landed" });
    expect(queued).toMatchObject({ state: "waiting", landing: true, repos: [] });
    expect(await stagedPaths(dir)).toEqual([]);

    land.resolve();
    await landing;
    await waitFor(async () => {
        const [ended] = (await client.git.queuedCommits({})).commits;
        expect(ended).toMatchObject({ state: "committed", repos: ["root"], message: "feat: landed" });
    }, SETTLES);
    expect(await sh(dir, "show", "--name-only", "--format=%s", "HEAD")).toBe("feat: landed\n\nagent.ts");
    expect((await changedFiles(dir)).unstaged.map((change) => change.path)).toEqual(["mine.ts"]);
});
