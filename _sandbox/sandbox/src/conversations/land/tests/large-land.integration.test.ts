// Large path sets must remain ordinary land outcomes, including when the owner has a new uncommitted tree.
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { landAgent } from "../land.js";
import { commitFiles, type Files, landConversation, lines, read, sh, write } from "./land-workspace.testing.js";

// Shared directories keep the file count modest while the path argv still exceeds Linux ARG_MAX.
const COUNT = 3_100;
const DIR = `${"long-directory-name-".repeat(10)}/${"nested-".repeat(30)}/${"deep-".repeat(40)}/${"extra-".repeat(20)}`;
const pathOf = (i: number): string => `${DIR}/file-${String(i).padStart(5, "0")}.json`;
const PATHS = Array.from({ length: COUNT }, (_, i) => pathOf(i));
const many = (by: string): Files => Object.fromEntries(PATHS.map((path, i) => [path, `${by} ${i}\n`]));

// Assert the boundary even on hosts whose ARG_MAX is larger than Linux's usual 2 MiB.
const boundedGit = (runs: (readonly string[])[]): GitRunner => (dir, args, env) => {
    expect(args.reduce((bytes, arg) => bytes + Buffer.byteLength(arg) + 9, 0)).toBeLessThan(200_000);
    runs.push(args);
    return defaultGit(dir, args, env);
};

test("a large owner overlap is a workspace conflict with its count, without per-file probes", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(work, many("owner"));
    await write(cwd, { ...many("agent"), "app.ts": "agent edit\n" });
    const runs: (readonly string[])[] = [];
    const result = await landAgent(worktrees, entry, "check", "outstanding", undefined, undefined, boundedGit(runs));
    expect(result.landed).toBe(false);
    expect(result.conflicts?.map(({ paths, clean }) => ({ paths, clean }))).toEqual([{ paths: PATHS.map((path) => ({ path, reason: "workspace" as const })), clean: 1 }]);
    expect(runs.length).toBeLessThan(COUNT / 10);
    expect(await read(work, "app.ts")).toBe(lines());
    expect(await read(work, pathOf(0))).toBe("owner 0\n");
});

test("one already-present file leaves a remainder past ARG_MAX that lands in bounded chunks", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, { ...many("agent"), "notes.md": "same\n" });
    await write(work, { "notes.md": "same\n" });
    await rename(join(cwd, "app.ts"), join(cwd, pathOf(COUNT)));
    expect(PATHS.join("\0").length).toBeGreaterThan(2_097_152);
    const runs: (readonly string[])[] = [];
    const result = await landAgent(worktrees, entry, "check", "outstanding", undefined, undefined, boundedGit(runs));
    expect({ landed: result.landed, conflicts: result.conflicts, files: result.diff.files }).toEqual({ landed: true, conflicts: undefined, files: COUNT + 2 });
    // A rename's two paths are never split between chunks: either half alone reads as a delete or an add.
    const halves = runs.filter((args) => args[0] === "diff" && args.includes("--")).map((args) => [args.includes("app.ts"), args.includes(pathOf(COUNT))]);
    expect(halves.every(([from, to]) => from === to)).toBe(true);
    expect(await read(work, pathOf(COUNT))).toBe(lines());
    expect(await read(work, pathOf(0))).toBe("agent 0\n");
    expect(await read(work, pathOf(COUNT - 1))).toBe(`agent ${COUNT - 1}\n`);
});

test("more files than a refusal is read for, all in the tree already, are landed by a measure and by a land", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, many("agent"));
    await commitFiles(work, many("agent"), "the same work, by hand");
    for (const mode of ["measure", "check"] as const) {
        const result = await landAgent(worktrees, entry, mode);
        expect({ landed: result.landed, held: result.held, conflicts: result.conflicts }).toEqual({ landed: true, held: undefined, conflicts: undefined });
    }
    expect(await sh(work, "status", "--porcelain")).toBe("");
});
