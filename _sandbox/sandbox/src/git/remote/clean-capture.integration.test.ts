import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitCommandLabel, observeGitCommands } from "@intentic/base/git";
import { MAIN_BRANCH_CONFIG } from "../main-line-lock.js";
import { captureWorktreeRemainder } from "./root-repo.js";

// A capture of a checkout that holds nothing asks git once; everything a capture would commit still gets there, what
// `git status` cannot say included.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> =>
    (await exec("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args])).stdout.trim();

const bases: string[] = [];
let ran: string[] = [];
beforeEach(() => {
    ran = [];
    observeGitCommands(({ dir, args }) => {
        if (bases.some((base) => dir.startsWith(base))) {
            ran.push(gitCommandLabel(args).split(" ")[0] ?? "");
        }
    });
});
afterEach(async () => {
    for (const base of bases.splice(0)) {
        await rm(base, { recursive: true, force: true });
    }
});

// A project repository of a workspace and a conversation's checkout of it.
const setup = async (): Promise<{ work: string; main: string; copy: string }> => {
    const base = await mkdtemp(join(tmpdir(), "intentic-clean-capture-"));
    bases.push(base);
    const work = join(base, "work");
    const main = join(work, "app");
    const copy = join(base, "copy", "app");
    await mkdir(join(main, "src"), { recursive: true });
    await exec("git", ["init", "-q", "-b", "main", main]);
    await sh(main, "config", "core.fileMode", "false");
    await sh(main, "config", MAIN_BRANCH_CONFIG, "main");
    await writeFile(join(main, "a.txt"), "a\n");
    await writeFile(join(main, "src", "run.sh"), "#!/bin/sh\n");
    await sh(main, "add", "-A");
    await sh(main, "commit", "-q", "-m", "baseline");
    await sh(main, "worktree", "add", "-q", "-b", "agent/c1", copy);
    return { work, main, copy };
};

const capture = (work: string, copy: string) => captureWorktreeRemainder("app", copy, "Agent: one", work);

test("a checkout nothing was written in is found clean by one status", async () => {
    const { work, copy } = await setup();
    expect(await capture(work, copy)).toBe("clean");
    // The commit's gitlinks are read the first time a commit is met, and never again.
    ran = [];
    expect(await capture(work, copy)).toBe("clean");
    expect(ran).toEqual(["status"]);
});

test("a write after a clean capture is taken by the next one, whatever kind it is", async () => {
    const { work, copy } = await setup();
    const taken = async (): Promise<string> => {
        expect(await capture(work, copy)).toBe("committed");
        expect(await capture(work, copy)).toBe("clean");
        return sh(copy, "show", "--format=", "--name-status", "HEAD");
    };
    expect(await capture(work, copy)).toBe("clean");
    await writeFile(join(copy, "a.txt"), "b\n");
    expect(await taken()).toBe("M\ta.txt");
    await mkdir(join(copy, "new"));
    await writeFile(join(copy, "new", "file.txt"), "new\n");
    expect(await taken()).toBe("A\tnew/file.txt");
    // Staged and then put back in the tree: only the index differs from HEAD, and the capture puts it back too.
    await writeFile(join(copy, "a.txt"), "staged\n");
    await sh(copy, "add", "a.txt");
    await writeFile(join(copy, "a.txt"), "b\n");
    expect(await capture(work, copy)).toBe("kept");
    expect(await sh(copy, "status", "--porcelain")).toBe("");
    await rm(join(copy, "a.txt"));
    expect(await taken()).toBe("D\ta.txt");
});

test("an executable bit gained and nothing else is still recorded", async () => {
    const { work, copy } = await setup();
    expect(await capture(work, copy)).toBe("clean");
    await chmod(join(copy, "src", "run.sh"), 0o755);
    expect(await sh(copy, "status", "--porcelain")).toBe("");
    expect(await capture(work, copy)).toBe("committed");
    expect(await sh(copy, "ls-tree", "HEAD", "src/run.sh")).toStartWith("100755 ");
    expect(await capture(work, copy)).toBe("clean");
});

test("a checkout an older save recorded as a gitlink is taken out though the status reads clean", async () => {
    const { work, copy } = await setup();
    const inner = join(copy, "vendor");
    await exec("git", ["init", "-q", inner]);
    await writeFile(join(inner, "x.txt"), "x\n");
    await sh(inner, "add", "-A");
    await sh(inner, "commit", "-q", "-m", "inner");
    await sh(copy, "add", "vendor");
    await sh(copy, "commit", "-q", "-m", "an older save");
    expect(await sh(copy, "status", "--porcelain")).toBe("");
    expect(await capture(work, copy)).toBe("committed");
    expect(await sh(copy, "ls-files")).toBe("a.txt\nsrc/run.sh");
});

test("scratch alone stays in the tree and is not called clean", async () => {
    const { work, copy } = await setup();
    await writeFile(join(copy, "debug.log"), "noise\n");
    expect(await capture(work, copy)).toBe("kept");
    expect(await sh(copy, "status", "--porcelain")).toBe("?? debug.log");
});

test("a file written outside a narrowed checkout's folders is taken", async () => {
    const { work, copy } = await setup();
    await sh(copy, "sparse-checkout", "set", "--cone", "docs");
    expect(await capture(work, copy)).toBe("clean");
    await mkdir(join(copy, "src"), { recursive: true });
    await writeFile(join(copy, "src", "outside.ts"), "export {};\n");
    expect(await capture(work, copy)).toBe("committed");
    expect(await sh(copy, "show", "--format=", "--name-status", "HEAD")).toBe("A\tsrc/outside.ts");
});
