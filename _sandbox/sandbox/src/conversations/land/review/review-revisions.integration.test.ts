import { execFile } from "node:child_process";
import { mkdtemp, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { GitRunner } from "@intentic/base/git";
import { defaultGit } from "@intentic/base/git";
import { changesAgainstBase, changesBetweenRefs } from "../../../git/changes/changes.js";
import { MAX_FILE_DIFF_BYTES } from "../../../git/changes/diff-partial.js";
import { parseRawZ, revisionsOf } from "./review-revisions.js";

// Against a real repo: a revision has to move on any edit to either side of a row's diff, the reword that keeps both
// line counts above all, and hold still across re-reads, across a capture that commits the same bytes, and for every
// other row.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const commit = (cwd: string, message: string): Promise<string> => sh(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const LINES = ["const a = 1;", "const b = 2;", "const c = 3;"];
const text = (lines: readonly string[]): string => `${lines.join("\n")}\n`;

// A repo whose first commit is the anchor every case measures from; answers the anchor's sha.
const tempRepo = async (): Promise<{ dir: string; base: string }> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-revisions-"));
    tempDirs.push(dir);
    await sh(dir, "init", "-q");
    await writeFile(join(dir, "a.ts"), text(LINES));
    await writeFile(join(dir, "b.ts"), text(LINES));
    await writeFile(join(dir, "gone.ts"), text(LINES));
    await sh(dir, "add", "-A");
    await commit(dir, "anchor");
    return { dir, base: await sh(dir, "rev-parse", "HEAD") };
};

// What the review reads for the checkout: each row's path, its +/-, and its revision.
const read = async (dir: string, base: string, git: GitRunner = defaultGit) => {
    const rows = await changesAgainstBase(dir, base, [], git);
    const revisions = await revisionsOf(dir, [base], rows, git);
    return new Map(rows.map((row, index) => [row.path, { additions: row.additions, deletions: row.deletions, revision: revisions[index] }]));
};

test("a reword that keeps both line counts moves the row's revision and no other row's", async () => {
    const { dir, base } = await tempRepo();
    await writeFile(join(dir, "a.ts"), text(["const a = 10;", ...LINES.slice(1)]));
    await writeFile(join(dir, "b.ts"), text(["const b = 20;", ...LINES.slice(1)]));
    await writeFile(join(dir, "new.ts"), "export {};\n");
    const first = await read(dir, base);

    await writeFile(join(dir, "a.ts"), text(["const a = 11;", ...LINES.slice(1)]));
    const second = await read(dir, base);

    expect(second.get("a.ts")).toMatchObject({ additions: 1, deletions: 1 });
    expect(first.get("a.ts")).toMatchObject({ additions: 1, deletions: 1 });
    expect(second.get("a.ts")?.revision).not.toBe(first.get("a.ts")?.revision);
    expect(second.get("b.ts")?.revision).toBe(first.get("b.ts")?.revision);
    expect(second.get("new.ts")?.revision).toBe(first.get("new.ts")?.revision);
});

test("an untracked file's revision moves with a same-size rewrite and holds when nothing was written", async () => {
    const { dir, base } = await tempRepo();
    await writeFile(join(dir, "new.ts"), "export const x = 1;\n");
    const first = await read(dir, base);
    expect((await read(dir, base)).get("new.ts")?.revision).toBe(first.get("new.ts")?.revision);

    await writeFile(join(dir, "new.ts"), "export const y = 1;\n");

    expect((await read(dir, base)).get("new.ts")?.revision).not.toBe(first.get("new.ts")?.revision);
});

test("a re-read hashes only what was written since, and touching a file without changing it moves nothing", async () => {
    const { dir, base } = await tempRepo();
    await writeFile(join(dir, "a.ts"), text(["const a = 10;", ...LINES.slice(1)]));
    await writeFile(join(dir, "new.ts"), "export {};\n");
    const hashedPaths: string[][] = [];
    const counting: GitRunner = (cwd, args, env) => {
        if (args[0] === "hash-object") {
            hashedPaths.push(args.slice(2));
        }
        return defaultGit(cwd, args, env);
    };
    const first = await read(dir, base, counting);
    expect(hashedPaths).toEqual([["a.ts", "new.ts"]]);

    await read(dir, base, counting);
    expect(hashedPaths).toHaveLength(1);

    const later = new Date(Date.now() + 60_000);
    await utimes(join(dir, "a.ts"), later, later);
    const touched = await read(dir, base, counting);
    expect(hashedPaths.at(-1)).toEqual(["a.ts"]);
    expect(touched.get("a.ts")?.revision).toBe(first.get("a.ts")?.revision);
});

test("committing the same bytes, as a turn's capture does, keeps every revision", async () => {
    const { dir, base } = await tempRepo();
    await writeFile(join(dir, "a.ts"), text(["const a = 10;", ...LINES.slice(1)]));
    await writeFile(join(dir, "new.ts"), "export {};\n");
    await unlink(join(dir, "gone.ts"));
    const dirty = await read(dir, base);

    await sh(dir, "add", "-A");
    await commit(dir, "capture");

    const captured = await read(dir, base);
    expect([...captured.keys()].sort()).toEqual(["a.ts", "gone.ts", "new.ts"]);
    for (const path of captured.keys()) {
        expect(captured.get(path)?.revision).toBe(dirty.get(path)?.revision);
    }
});

test("a retired copy's rows, read between two commits, carry the revisions its checkout gave", async () => {
    const { dir, base } = await tempRepo();
    await writeFile(join(dir, "a.ts"), text(["const a = 10;", ...LINES.slice(1)]));
    await writeFile(join(dir, "new.ts"), "export {};\n");
    const live = await read(dir, base);
    await sh(dir, "add", "-A");
    await commit(dir, "capture");
    const tip = await sh(dir, "rev-parse", "HEAD");

    const rows = await changesBetweenRefs(dir, base, tip);
    const revisions = await revisionsOf(dir, [base, tip], rows);

    expect(rows.map((row, index) => [row.path, revisions[index]])).toEqual(rows.map((row) => [row.path, live.get(row.path)?.revision]));
});

test("a file past the diff cap is named by its stat fields, never hashed, and still moves when rewritten", async () => {
    const { dir, base } = await tempRepo();
    const big = "x".repeat(MAX_FILE_DIFF_BYTES + 1);
    await writeFile(join(dir, "big.txt"), big);
    const hashedPaths: string[] = [];
    const counting: GitRunner = (cwd, args, env) => {
        if (args[0] === "hash-object") {
            hashedPaths.push(...args.slice(2));
        }
        return defaultGit(cwd, args, env);
    };
    const first = await read(dir, base, counting);

    await writeFile(join(dir, "big.txt"), `${big}y`);

    expect(hashedPaths).not.toContain("big.txt");
    expect((await read(dir, base, counting)).get("big.txt")?.revision).not.toBe(first.get("big.txt")?.revision);
});

test("a renamed row is found under the path it carries", async () => {
    const { dir, base } = await tempRepo();
    await sh(dir, "mv", "b.ts", "moved.ts");
    const first = await read(dir, base);
    await writeFile(join(dir, "moved.ts"), text(["const a = 1;", "const b = 22;", "const c = 3;"]));

    const second = await read(dir, base);

    expect(second.get("moved.ts")?.revision).toEqual(expect.any(String));
    expect(second.get("moved.ts")?.revision).not.toBe(first.get("moved.ts")?.revision);
});

test("raw records parse both sides, the zeros git prints for a side it did not name, and a rename's two paths", () => {
    const sha = (digit: string): string => digit.repeat(40);
    const raw = [`:100644 100644 ${sha("a")} ${sha("0")} M`, "a.ts", `:100644 100644 ${sha("b")} ${sha("c")} R087`, "old.ts", "new.ts", `:000000 100644 ${sha("0")} ${sha("d")} A`, "added.ts", ""].join("\0");

    expect(Object.fromEntries(parseRawZ(raw))).toEqual({
        "a.ts": { before: sha("a"), after: undefined },
        "new.ts": { before: sha("b"), after: sha("c") },
        "added.ts": { before: undefined, after: sha("d") },
    });
});
