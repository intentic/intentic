import { execFile } from "node:child_process";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { refsFromFiles } from "./ref-listing.js";

// The listing off the files against git's own, through every state a ref goes: loose, packed, both, moved after a pack,
// deleted, symbolic. One it cannot read as git would is git's to answer, never a shorter list.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> =>
    (await exec("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args])).stdout.trim();

const dirs: string[] = [];
afterEach(async () => {
    for (const dir of dirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const repository = async (...init: string[]): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-ref-files-"));
    dirs.push(dir);
    await exec("git", ["init", "-q", "-b", "main", ...init, dir]);
    await sh(dir, "commit", "-q", "--allow-empty", "-m", "one");
    return dir;
};

const PREFIXES = ["refs/heads/", "refs/agent/", "refs/remotes/"];

const asGit = async (dir: string, prefixes: readonly string[] = PREFIXES): Promise<Record<string, string>> => {
    const listed = await sh(dir, "for-each-ref", "--format=%(refname) %(objectname)", ...prefixes);
    return Object.fromEntries(
        listed
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split(" ")),
    );
};

const asRead = async (dir: string, prefixes: readonly string[] = PREFIXES): Promise<Record<string, string> | undefined> => {
    const listed = await refsFromFiles(dir, prefixes);
    return listed === undefined ? undefined : Object.fromEntries(listed.entries());
};

test("the listing reads as git's through a ref's whole life", async () => {
    const dir = await repository();
    const one = await sh(dir, "rev-parse", "HEAD");
    const same = async (): Promise<void> => {
        const read = await asRead(dir);
        expect(read).toEqual(await asGit(dir));
    };
    await sh(dir, "branch", "agent/a");
    await sh(dir, "update-ref", "refs/agent/b", one);
    await same();
    await sh(dir, "pack-refs", "--all");
    await same();
    // Moved after it was packed: the loose file wins over the line packed-refs still has.
    await sh(dir, "commit", "-q", "--allow-empty", "-m", "two");
    const two = await sh(dir, "rev-parse", "HEAD");
    await sh(dir, "update-ref", "refs/agent/b", two);
    expect((await refsFromFiles(dir, ["refs/agent/"]))?.get("refs/agent/b")).toBe(two);
    await same();
    // Deleted out of packed-refs, which git writes anew: the parse kept of the old file is not served again.
    await sh(dir, "branch", "-D", "agent/a");
    expect((await refsFromFiles(dir, PREFIXES))?.get("refs/heads/agent/a")).toBeUndefined();
    await same();
    await sh(dir, "tag", "-a", "-m", "tagged", "v1");
    await sh(dir, "pack-refs", "--all");
    await sh(dir, "branch", "agent/a");
    await same();
});

test("only what the asked prefixes hold is listed, and a linked checkout reads its repository's", async () => {
    const dir = await repository();
    await sh(dir, "update-ref", "refs/agent/b", "HEAD");
    await sh(dir, "pack-refs", "--all");
    const linked = join(dir, "linked");
    await sh(dir, "worktree", "add", "-q", "-b", "agent/c", linked);
    const listed = await refsFromFiles(linked, ["refs/heads/agent/", "refs/agent/"]);
    expect([...(listed?.entries() ?? [])].map(([name]) => name).toSorted()).toEqual(["refs/agent/b", "refs/heads/agent/c"]);
    expect(listed?.get("refs/heads/main")).toBeUndefined();
});

test("a remote's HEAD reads as the branch it names, and as nothing once that is gone", async () => {
    const dir = await repository();
    await sh(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    await sh(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    expect(await asRead(dir)).toEqual(await asGit(dir));
    await sh(dir, "update-ref", "-d", "refs/remotes/origin/main");
    expect(await asRead(dir)).toEqual(await asGit(dir));
    // A name outside the listing is git's to follow.
    await sh(dir, "symbolic-ref", "refs/agent/alias", "refs/heads/main");
    expect(await asRead(dir, ["refs/agent/"])).toBeUndefined();
});

test("a lock beside a ref is no ref, and a torn one leaves the answer to git", async () => {
    const dir = await repository();
    await sh(dir, "update-ref", "refs/agent/b", "HEAD");
    await writeFile(join(dir, ".git", "refs", "agent", "c.lock"), "");
    expect(Object.keys((await asRead(dir, ["refs/agent/"])) ?? {})).toEqual(["refs/agent/b"]);
    await writeFile(join(dir, ".git", "refs", "agent", "d"), "");
    expect(await asRead(dir, ["refs/agent/"])).toBeUndefined();
});

test("no repository, and a store of another format, are git's to answer", async () => {
    const plain = await mkdtemp(join(tmpdir(), "intentic-ref-files-"));
    dirs.push(plain);
    expect(await refsFromFiles(plain, PREFIXES)).toBeUndefined();
    const tables = await repository("--ref-format=reftable");
    expect(await refsFromFiles(tables, PREFIXES)).toBeUndefined();
});

test("an annotated tag packed with the commit it peels to reads as the tag, and as nothing else", async () => {
    const dir = await repository();
    await sh(dir, "tag", "-a", "v1", "-m", "v1");
    await sh(dir, "pack-refs", "--all");
    const tagged = [...PREFIXES, "refs/tags/"];
    expect(await asRead(dir, tagged)).toEqual(await asGit(dir, tagged));
});

// A name or a sha cut from the file's text is a slice of it: one kept from each rewrite would keep every rewrite's text.
test("a sha and a name kept from each rewrite of packed-refs do not keep the texts they were read from", async () => {
    const dir = await repository();
    const sha = await sh(dir, "rev-parse", "HEAD");
    await sh(dir, "pack-refs", "--all");
    const path = join(dir, ".git", "packed-refs");
    const others = Array.from({ length: 5_000 }, (_, at) => `${sha} refs/heads/z${String(at).padStart(20, "0")}\n`).join("");
    const heldBytes = async (rewrites: number): Promise<number> => {
        Bun.gc(true);
        const before = process.memoryUsage().heapUsed;
        const kept: (readonly [string, string])[] = [];
        for (let rewrite = 0; rewrite < rewrites; rewrite += 1) {
            await writeFile(`${path}.new`, `${sha} refs/heads/main\n${others}`);
            await rename(`${path}.new`, path);
            const [first] = (await refsFromFiles(dir, ["refs/heads/"]))?.entries() ?? [];
            kept.push(first ?? ["", ""]);
        }
        Bun.gc(true);
        const after = process.memoryUsage().heapUsed;
        expect(new Set(kept.flat())).toEqual(new Set(["refs/heads/main", sha]));
        return after - before;
    };
    await heldBytes(2);
    expect(await heldBytes(60)).toBeLessThan(10 * others.length);
});
