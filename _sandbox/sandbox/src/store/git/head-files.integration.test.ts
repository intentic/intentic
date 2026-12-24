import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { branchSha } from "../../git/agent-refs.js";
import { headBranchFromFiles, headShaFromFiles, refShaFromFiles } from "./head-files.js";

// HEAD read off the files must be git's own answer wherever it gives one: a loose ref, a packed one, a detached HEAD,
// a linked worktree's, and nothing at all where git would have to say (unborn, no checkout).

const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();

const root = mkdtempSync(join(tmpdir(), "head-files-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const repo = join(root, "repo");
git(root, "init", "-q", repo);

test(`an unborn branch is git's to say`, async () => {
    expect(await headShaFromFiles(repo)).toBeUndefined();
});

test(`a loose ref, then the same ref packed, then a detached HEAD each read as git reads them`, async () => {
    git(repo, "commit", "-q", "--allow-empty", "-m", "one");
    expect(await headShaFromFiles(repo)).toBe(git(repo, "rev-parse", "HEAD"));
    git(repo, "pack-refs", "--all");
    git(repo, "commit", "-q", "--allow-empty", "-m", "two");
    // The new commit's loose ref stands over the packed line for the same name.
    expect(await headShaFromFiles(repo)).toBe(git(repo, "rev-parse", "HEAD"));
    git(repo, "pack-refs", "--all");
    expect(await headShaFromFiles(repo)).toBe(git(repo, "rev-parse", "HEAD"));
    git(repo, "checkout", "-q", "--detach", "HEAD~1");
    expect(await headShaFromFiles(repo)).toBe(git(repo, "rev-parse", "HEAD"));
    git(repo, "checkout", "-q", "main");
});

test(`a linked worktree reads its own HEAD and the common dir's refs`, async () => {
    const linked = join(root, "linked");
    git(repo, "worktree", "add", "-q", "-b", "side", linked, "HEAD~1");
    expect(await headShaFromFiles(linked)).toBe(git(linked, "rev-parse", "HEAD"));
    expect(await headShaFromFiles(linked)).not.toBe(await headShaFromFiles(repo));
    git(linked, "commit", "-q", "--allow-empty", "-m", "side");
    expect(await headShaFromFiles(linked)).toBe(git(linked, "rev-parse", "HEAD"));
});

test(`a directory that is no checkout answers nothing`, async () => {
    expect(await headShaFromFiles(join(root, "nowhere"))).toBeUndefined();
});

test(`a branch reads off its loose file or its packed line, and one the files do not hold is git's to look for`, async () => {
    git(repo, "branch", "agent/one");
    expect(await refShaFromFiles(repo, "refs/heads/agent/one")).toBe(git(repo, "rev-parse", "agent/one"));
    git(repo, "update-ref", "refs/agent/two", "HEAD~1");
    git(repo, "pack-refs", "--all");
    expect(await refShaFromFiles(repo, "refs/agent/two")).toBe(git(repo, "rev-parse", "refs/agent/two"));
    expect(await refShaFromFiles(join(root, "linked"), "refs/agent/two")).toBe(git(repo, "rev-parse", "refs/agent/two"));
    expect(await refShaFromFiles(repo, "refs/heads/agent/none")).toBeUndefined();
});

test(`branchSha answers as git's listing does, the parked spelling first`, async () => {
    git(repo, "update-ref", "refs/heads/agent/three", "HEAD");
    expect(await branchSha(repo, "agent/three", defaultGit)).toBe(git(repo, "rev-parse", "HEAD"));
    git(repo, "update-ref", "refs/agent/three", "HEAD~1");
    expect(await branchSha(repo, "agent/three", defaultGit)).toBe(git(repo, "rev-parse", "HEAD~1"));
    expect(await branchSha(repo, "agent/gone", defaultGit)).toBeUndefined();
});

// packed-refs is searched as one text: a name that ends or begins another's must not answer for it.
test(`every packed ref reads as git reads it, the first and the last line and names inside one another among them`, async () => {
    const packed = join(root, "packed");
    git(root, "init", "-q", packed);
    git(packed, "commit", "-q", "--allow-empty", "-m", "one");
    const names = ["refs/heads/a", "refs/heads/agent/a", "refs/heads/agent/a-b", "refs/heads/z", "refs/heads/y/z", "refs/zz/heads/a"];
    for (const name of names) {
        git(packed, "commit", "-q", "--allow-empty", "-m", name);
        git(packed, "update-ref", name, "HEAD");
    }
    git(packed, "tag", "-a", "-m", "peeled", "v1");
    git(packed, "pack-refs", "--all");
    for (const name of [...names, "refs/tags/v1"]) {
        expect(await refShaFromFiles(packed, name)).toBe(git(packed, "rev-parse", name));
    }
    expect(await refShaFromFiles(packed, "refs/heads/agent")).toBeUndefined();
    expect(await refShaFromFiles(packed, "heads/a")).toBeUndefined();
});

test(`the branch HEAD names reads as git has it: born or not, detached, a linked worktree's own`, async () => {
    const named = join(root, "named");
    git(root, "init", "-q", named);
    expect(await headBranchFromFiles(named)).toEqual({ branch: git(named, "branch", "--show-current") });
    git(named, "commit", "-q", "--allow-empty", "-m", "one");
    git(named, "checkout", "-q", "-b", "fix/a.b");
    expect(await headBranchFromFiles(named)).toEqual({ branch: "fix/a.b" });
    const linked = join(root, "named-linked");
    git(named, "worktree", "add", "-q", "-b", "other", linked);
    expect(await headBranchFromFiles(linked)).toEqual({ branch: "other" });
    git(named, "checkout", "-q", "--detach");
    expect(await headBranchFromFiles(named)).toEqual({});
    expect(git(named, "branch", "--show-current")).toBe("");
});

test(`a HEAD that is a symbolic link, and a folder with none, are git's to say`, async () => {
    const linkedHead = join(root, "linked-head");
    git(root, "init", "-q", linkedHead);
    git(linkedHead, "commit", "-q", "--allow-empty", "-m", "one");
    unlinkSync(join(linkedHead, ".git", "HEAD"));
    symlinkSync("refs/heads/main", join(linkedHead, ".git", "HEAD"));
    expect(await headBranchFromFiles(linkedHead)).toBeUndefined();
    renameSync(join(linkedHead, ".git", "HEAD"), join(linkedHead, ".git", "HEAD.away"));
    expect(await headBranchFromFiles(linkedHead)).toBeUndefined();
    expect(await headBranchFromFiles(join(root, "nowhere"))).toBeUndefined();
});

// A sha cut from the file's text is a slice of it, and keeps the whole text alive for as long as the sha is kept.
test(`a packed ref's sha that is kept does not keep the whole of packed-refs`, async () => {
    const busy = join(root, "busy");
    git(root, "init", "-q", busy);
    git(busy, "commit", "-q", "--allow-empty", "-m", "one");
    const sha = git(busy, "rev-parse", "HEAD");
    git(busy, "pack-refs", "--all");
    const others = Array.from({ length: 10_000 }, (_, at) => `${sha} refs/heads/z${String(at).padStart(20, "0")}\n`).join("");
    appendFileSync(join(busy, ".git", "packed-refs"), others);
    const heldBytes = async (reads: number): Promise<number> => {
        Bun.gc(true);
        const before = process.memoryUsage().heapUsed;
        const kept: (string | undefined)[] = [];
        for (let read = 0; read < reads; read += 1) {
            kept.push(await refShaFromFiles(busy, "refs/heads/main"));
        }
        Bun.gc(true);
        const after = process.memoryUsage().heapUsed;
        expect(new Set(kept)).toEqual(new Set([sha]));
        return after - before;
    };
    await heldBytes(2);
    expect(await heldBytes(100)).toBeLessThan(10 * others.length);
});
