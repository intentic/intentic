import { join } from "node:path";
import { recordingLogger } from "../../../harness/route-fakes.testing.js";
import { DAY_MS } from "../../../system/chore-clock.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { carriedRef, droppedRef, parkedRefOf, undoneRef } from "../../../git/agent-refs.js";
import { deleteRefsAtomically, PARKED_REF_RETENTION_MS, parkedRefRetentionChore, runParkedRefRetention } from "../parked-ref-retention.js";
import { sh, tempDir, write } from "./land-workspace.testing.js";

// The daily retention against a real repository: which refs go, which stay, and that a ref that moved since it was read
// is never deleted.

const NOW = Date.parse("2026-10-05T12:00:00Z");
const LONG_AGO = NOW - PARKED_REF_RETENTION_MS - DAY_MS;

// A workspace whose root repo holds parked branches for these conversation ids, one commit each.
const workspaceWith = async (ids: readonly string[]): Promise<{ work: string; tips: Map<string, string> }> => {
    const work = await tempDir();
    await sh(work, "init", "-q", "-b", "main");
    await sh(work, "commit", "-q", "--allow-empty", "-m", "base");
    const tips = new Map<string, string>();
    for (const id of ids) {
        const sha = await sh(work, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", id);
        await sh(work, "update-ref", parkedRefOf(id), sha);
        tips.set(id, sha);
    }
    return { work, tips };
};

const refsIn = async (work: string): Promise<string[]> =>
    (await sh(work, "for-each-ref", "--format=%(refname)", "refs/agent/", "refs/intentic/", "refs/heads/agent/"))
        .split("\n")
        .filter((ref) => ref !== "");

const deps = (work: string, entries: Record<string, { archivedAt?: number }>, live: readonly string[] = []) => {
    const { lines, logger } = recordingLogger();
    const retention: Parameters<typeof runParkedRefRetention>[0] = {
        workspace: workspacePaths(work),
        agents: { entry: (id) => entries[id] },
        agentWorktrees: { mainDir: (repo) => (repo === "root" ? work : join(work, repo)), withRepoLock: (_repo, task) => task() },
        conversations: { liveSessionIds: () => live },
        logger,
        now: () => NOW,
    };
    return { retention, lines };
};

test("deletes the parked refs and markers of conversations archived past the retention, and nothing else", async () => {
    const { work, tips } = await workspaceWith(["ahead", "edge", "live", "old", "recent", "stranger"]);
    // The old conversation's carry and dropped-prefix markers, and a live branch of it that was never parked: only the
    // shelf and its markers are in scope. A recent conversation's marker stays with its shelf.
    await sh(work, "update-ref", carriedRef("agent/old"), tips.get("old") ?? "");
    await sh(work, "update-ref", droppedRef("agent/old"), tips.get("old") ?? "");
    await sh(work, "update-ref", undoneRef("agent/old"), tips.get("old") ?? "");
    await sh(work, "update-ref", droppedRef("agent/recent"), tips.get("recent") ?? "");
    await sh(work, "update-ref", "refs/heads/agent/old", tips.get("old") ?? "");
    const { retention, lines } = deps(work, {
        old: { archivedAt: LONG_AGO },
        recent: { archivedAt: NOW - DAY_MS },
        edge: { archivedAt: NOW - PARKED_REF_RETENTION_MS },
        // Archived by a clock since stepped back.
        ahead: { archivedAt: NOW + DAY_MS },
        live: {},
        // `stranger` is not in the registry: absence is not proof.
    });

    await runParkedRefRetention(retention);

    expect(await refsIn(work)).toEqual([
        ...["ahead", "edge", "live", "recent", "stranger"].map((id) => `refs/agent/${id}`),
        "refs/heads/agent/old",
        "refs/intentic/dropped/recent",
    ]);
    expect(lines.find((line) => line["repo"] === "root")).toMatchObject({ parked: 6, dropped: 1, kept: 4, unknown: 1, failed: 0 });
});

test("a ref that moved after it was read is not deleted, and neither is the rest of its batch", async () => {
    const { work, tips } = await workspaceWith(["a", "b"]);
    const sha = tips.get("b") ?? "";
    await expect(deleteRefsAtomically(work, [parkedRefOf("a"), parkedRefOf("b")].map((ref) => ({ ref, sha })))).rejects.toThrow();
    expect(await sh(work, "rev-parse", parkedRefOf("a"))).toBe(tips.get("a") ?? "");
    expect(await refsIn(work)).toEqual(["refs/agent/a", "refs/agent/b"]);
});

test("a batch that fails is logged and left for tomorrow", async () => {
    const { work } = await workspaceWith(["old"]);
    await write(work, { ".git/refs/agent/old.lock": "" });
    const { retention, lines } = deps(work, { old: { archivedAt: LONG_AGO } });
    await runParkedRefRetention(retention);
    expect(await refsIn(work)).toEqual(["refs/agent/old"]);
    expect(lines.find((line) => line["level"] === "warn")).toMatchObject({ repo: "root", refs: 1 });
    expect(lines.find((line) => line["repo"] === "root" && line["level"] === "info")).toMatchObject({ dropped: 0, failed: 1 });
});

test("a turn that is live holds the deletions", async () => {
    const { work } = await workspaceWith(["old"]);
    const { retention } = deps(work, { old: { archivedAt: LONG_AGO } }, ["session-1"]);
    await runParkedRefRetention(retention);
    expect(await refsIn(work)).toEqual(["refs/agent/old"]);
    expect(parkedRefRetentionChore(retention).when?.()).toBe(false);
});
