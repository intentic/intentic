import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import { gitOut } from "../../harness/route-fakes.testing.js";
import { isolatedAgent } from "../registry/agents-store.testing.js";
import type { ClashedRepo } from "../registry/land-marks.js";
import { clashesAnew } from "./clashes-anew.js";

// Which clash of a resolve turn's own land goes back to it: one the main line made after the turn did its part, read off
// real commits, and nothing that a further resolve would only meet again.

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "clashes-anew-"));
    await gitOut(dir, "init", "-q", "-b", "main");
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const commit = async (path: string, text: string): Promise<string> => {
    await writeFile(join(dir, path), text);
    await gitOut(dir, "add", "-A");
    await gitOut(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", text);
    return gitOut(dir, "rev-parse", "HEAD");
};

const refusedOn = (path: string, reason: "diverged" | "workspace" = "diverged", repo = "root"): LandConflict => ({ repo, paths: [{ path, reason }], clean: 0 });

// The branch as the resolve left it, on `on`, and what the land was refused on, against the clash the turn was sent for.
const anew = async (on: string, before: readonly ClashedRepo[] | undefined, conflicts: readonly LandConflict[], clashed: readonly ClashedRepo[]): Promise<boolean> => {
    await gitOut(dir, "checkout", "-q", "-B", "agent/c", on);
    const entry = isolatedAgent([], { id: "c", ...(before === undefined ? {} : { landMarks: { clashed: [...before] } }) });
    return clashesAnew({ worktreeDir: () => dir }, entry, { conflicts: [...conflicts], clashed });
};

test("a clash is new when the branch holds what it clashed with then and the main line changed the same file since", async () => {
    const base = await commit("app.ts", "base");
    const then = await commit("app.ts", "the first clash");
    const since = await commit("app.ts", "landed since");
    const before = [{ repo: "root", onto: then }];
    const now = [{ repo: "root", onto: since }];
    expect(await anew(then, before, [refusedOn("app.ts")], now)).toBe(true);
    // The resolve never took: the branch is still short of what it was asked to rebase onto.
    expect(await anew(base, before, [refusedOn("app.ts")], now)).toBe(false);
    // Nothing moved, so what refuses it is nothing a rebase reaches.
    expect(await anew(then, before, [refusedOn("app.ts")], before)).toBe(false);
    // Only the person's own uncommitted edits are in the way.
    expect(await anew(then, before, [refusedOn("app.ts", "workspace")], now)).toBe(false);
    // A record from before the mark was kept says nothing of what it clashed with.
    expect(await anew(then, undefined, [refusedOn("app.ts")], now)).toBe(false);
});

test("a main line that moved only elsewhere makes no new clash, and every refused repo has to be a new one", async () => {
    await commit("app.ts", "base");
    const then = await commit("app.ts", "the first clash");
    const since = await commit("other.ts", "landed elsewhere");
    const before = [{ repo: "root", onto: then }];
    const now = [{ repo: "root", onto: since }, { repo: "lib", onto: since }];
    expect(await anew(then, before, [refusedOn("app.ts")], now)).toBe(false);
    // A repo that merged when the turn was sent clashes for the first time; beside one left standing it does not count.
    expect(await anew(then, before, [refusedOn("lib.ts", "diverged", "lib")], now)).toBe(true);
    expect(await anew(then, before, [refusedOn("app.ts"), refusedOn("lib.ts", "diverged", "lib")], now)).toBe(false);
});
