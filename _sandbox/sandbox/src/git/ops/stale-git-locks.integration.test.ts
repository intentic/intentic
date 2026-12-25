import { utimes } from "node:fs/promises";
import { join } from "node:path";
import { STALE_LOCK_MS } from "@intentic/base/git";
import { recordingLogger } from "../../harness/route-fakes.testing.js";
import { tempDir, write } from "../git.testing.js";
import { clearStaleGitLocks } from "./stale-git-locks.js";

// What a dead git left is removed only when old enough and only while no git runs; pinned on a temp history root, never
// the live /history.

const NOW = Date.parse("2026-10-05T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const OLD = STALE_LOCK_MS + MINUTE;

// A history root shaped like the daemon's: two repo git dirs (one holding a conversation's worktree admin dir) and a
// history scope, with debris in every place git leaves it, and files that must stay.
const STALE: Record<string, number> = {
    "gits/intentic/objects/maintenance.lock": 4 * DAY,
    "gits/intentic/objects/pack/tmp_pack_mYPaBl": 4 * DAY,
    "gits/intentic/objects/pack/tmp_idx_aB3": 2 * DAY,
    "gits/intentic/objects/info/commit-graphs/commit-graph-chain.lock": OLD,
    "gits/intentic/packed-refs.lock": OLD,
    "gits/intentic/refs/heads/agent/x.lock": OLD,
    "gits/intentic/worktrees/coral-lantern/index.lock": OLD,
    "gits/extensions%2Fx/index.lock": OLD,
    "scopes/intentic.git/refs/snapshots/head.lock": OLD,
};
const KEPT: Record<string, number> = {
    "gits/intentic/index.lock": STALE_LOCK_MS - MINUTE,
    "gits/intentic/HEAD.lock": -OLD,
    // An hour-old temporary pack may be a long repack still writing it.
    "gits/intentic/objects/pack/tmp_pack_live": HOUR,
    "gits/intentic/worktrees/coral-lantern/locked": 30 * DAY,
    "gits/intentic/HEAD": 30 * DAY,
    "gits/intentic/gc.pid": 30 * DAY,
    // Loose-object dirs are not walked, and nothing outside a git dir is touched.
    "gits/intentic/objects/ab/tmp_obj_x.lock": OLD,
    "worktrees/coral-lantern/stray.lock": OLD,
    "scopes/not-a-git-dir/index.lock": OLD,
};

const sweep = async (answers: readonly (boolean | undefined)[]) => {
    const root = await tempDir();
    for (const [path, age] of Object.entries({ ...STALE, ...KEPT })) {
        await write(root, { [path]: "" });
        await utimes(join(root, path), new Date(NOW - age), new Date(NOW - age));
    }
    const { lines, logger } = recordingLogger();
    const gitRunning = jest.fn<() => Promise<boolean | undefined>>(async () => undefined);
    for (const answer of answers) {
        gitRunning.mockResolvedValueOnce(answer);
    }
    const { removed, held } = await clearStaleGitLocks(root, logger, { now: () => NOW, gitRunning, polls: answers.length, pollMs: 1 });
    const left: string[] = [];
    for (const path of Object.keys({ ...STALE, ...KEPT })) {
        if (await Bun.file(join(root, path)).exists()) {
            left.push(path);
        }
    }
    const warned = lines.filter((line) => line["level"] === "warn");
    return { removed: removed.map(({ path }) => path.slice(root.length + 1)).toSorted(), held, left, warned };
};

test("once no git runs, every stale lock and temporary pack goes, each said in the log, and nothing else", async () => {
    const { removed, held, left, warned } = await sweep([true, true, false]);
    expect(held).toBeUndefined();
    expect(removed).toEqual(Object.keys(STALE).toSorted());
    expect(left).toEqual(Object.keys(KEPT));
    expect(warned).toHaveLength(Object.keys(STALE).length);
    expect(warned).toContainEqual(expect.objectContaining({ kind: "tmp-pack", ageMinutes: 4 * 24 * 60 }));
});

test.each([[true, "git-running"], [undefined, "unknown"]] as const)("with git running: %p, everything is left and the log says %s", async (running, why) => {
    const { removed, held, left, warned } = await sweep([running, running]);
    expect({ removed, held }).toEqual({ removed: [], held: why });
    expect(left).toHaveLength(Object.keys({ ...STALE, ...KEPT }).length);
    expect(warned).toEqual([expect.objectContaining({ held: why })]);
});
