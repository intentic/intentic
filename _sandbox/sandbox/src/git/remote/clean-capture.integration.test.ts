import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { gitCommandLabel, observeGitCommands } from "@intentic/base/git";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { MAIN_BRANCH_CONFIG } from "../main-line-lock.js";
import { captureWorktreeRemainder } from "./root-repo.js";

// A capture of a checkout that holds nothing asks git once; everything a capture would commit still gets there, what
// `git status` cannot say included.

// A project repository of a workspace and a conversation's checkout of it.
const setup = async () => {
    const base = await tempDir();
    const main = await newRepo(join(base, "work", "app"), { "a.txt": "a\n", "src/run.sh": "#!/bin/sh\n" });
    await sh(main, "config", "core.fileMode", "false");
    await sh(main, "config", MAIN_BRANCH_CONFIG, "main");
    const copy = join(base, "copy", "app");
    await sh(main, "worktree", "add", "-q", "-b", "agent/c1", copy);
    const capture = () => captureWorktreeRemainder("app", copy, "Agent: one", join(base, "work"));
    // What the capture committed, the next one finding nothing left.
    const taken = async (): Promise<string> => {
        expect(await capture()).toBe("committed");
        expect(await capture()).toBe("clean");
        return sh(copy, "show", "--format=", "--name-status", "HEAD");
    };
    return { copy, capture, taken };
};

test("a checkout nothing was written in is found clean by one status", async () => {
    const { copy, capture } = await setup();
    expect(await capture()).toBe("clean");
    // The commit's gitlinks are read the first time a commit is met, and never again.
    const ran: string[] = [];
    observeGitCommands(({ dir, args }) => {
        if (dir.startsWith(copy)) {
            ran.push(gitCommandLabel(args).split(" ")[0] ?? "");
        }
    });
    expect(await capture()).toBe("clean");
    expect(ran).toEqual(["status"]);
});

test("a write after a clean capture is taken by the next one, whatever kind it is", async () => {
    const { copy, capture, taken } = await setup();
    expect(await capture()).toBe("clean");
    await write(copy, { "a.txt": "b\n", "new/file.txt": "new\n" });
    expect(await taken()).toBe("M\ta.txt\nA\tnew/file.txt");
    // Staged and then put back in the tree: only the index differs from HEAD, and the capture puts it back too.
    await write(copy, { "a.txt": "staged\n" });
    await sh(copy, "add", "a.txt");
    await write(copy, { "a.txt": "b\n" });
    expect(await capture()).toBe("kept");
    expect(await sh(copy, "status", "--porcelain")).toBe("");
    await write(copy, { "a.txt": undefined });
    expect(await taken()).toBe("D\ta.txt");
    // An executable bit gained and nothing else, which core.fileMode=false hides from a status.
    await chmod(join(copy, "src", "run.sh"), 0o755);
    expect(await taken()).toBe("M\tsrc/run.sh");
    expect(await sh(copy, "ls-tree", "HEAD", "src/run.sh")).toStartWith("100755 ");
    // Written outside the folders a narrowed checkout holds.
    await sh(copy, "sparse-checkout", "set", "--cone", "docs");
    expect(await capture()).toBe("clean");
    await write(copy, { "src/outside.ts": "export {};\n" });
    expect(await taken()).toBe("A\tsrc/outside.ts");
});

test("a checkout an older save recorded as a gitlink is taken out though the status reads clean", async () => {
    const { copy, capture } = await setup();
    await newRepo(join(copy, "vendor"));
    await commit(copy, {}, "an older save");
    expect(await sh(copy, "status", "--porcelain")).toBe("");
    expect(await capture()).toBe("committed");
    expect(await sh(copy, "show", "--format=", "--name-status", "HEAD")).toBe("D\tvendor");
});

test("scratch alone stays in the tree and is not called clean", async () => {
    const { copy, capture } = await setup();
    await write(copy, { "debug.log": "noise\n" });
    expect(await capture()).toBe("kept");
    expect(await sh(copy, "status", "--porcelain")).toBe("?? debug.log");
});
