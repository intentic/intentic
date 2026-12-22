import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { defaultGit, gitCommandLabel, type GitRunner, observeGitCommands } from "@intentic/base/git";
import {
    agentBranchTips,
    branchSha,
    branchTips,
    carriedRef,
    dropAgentRef,
    droppedRef,
    liveBranchExists,
    parkAgentRefs,
    unparkAgentRef,
} from "./agent-refs.js";

// The daemon's reads of its conversations' branches come off the ref files and spawn nothing; the writes ask git only of
// refs that are there. A runner of a caller's own is answered by that runner, and both say the same.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> =>
    (await exec("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args])).stdout.trim();
// Not the daemon's runner, so every read below through it goes to git.
const asked: GitRunner = (dir, args) => exec("git", ["-C", dir, ...args]);

let dir = "";
let ran: string[] = [];
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "intentic-agent-refs-"));
    await exec("git", ["init", "-q", "-b", "main", dir]);
    await sh(dir, "commit", "-q", "--allow-empty", "-m", "one");
    ran = [];
    observeGitCommands((seen) => {
        if (seen.dir === dir) {
            ran.push(gitCommandLabel(seen.args));
        }
    });
});
afterEach(() => rm(dir, { recursive: true, force: true }));

test("tips, one branch and every branch are read with no git, as git reads them", async () => {
    await sh(dir, "branch", "agent/live");
    await sh(dir, "update-ref", "refs/agent/parked", "HEAD");
    await sh(dir, "pack-refs", "--all");
    await sh(dir, "commit", "-q", "--allow-empty", "-m", "two");
    await sh(dir, "update-ref", "refs/heads/agent/both", "HEAD~1");
    await sh(dir, "update-ref", "refs/agent/both", "HEAD");
    const [read, told] = await Promise.all([agentBranchTips(dir, defaultGit), agentBranchTips(dir, asked)]);
    for (const branch of ["agent/live", "agent/parked", "agent/both", "agent/none"]) {
        expect([branch, read.get(branch)]).toEqual([branch, told.get(branch)]);
        expect([branch, await branchSha(dir, branch, defaultGit)]).toEqual([branch, await branchSha(dir, branch, asked)]);
    }
    expect(read.get("agent/both")).toBe(await sh(dir, "rev-parse", "HEAD"));
    expect((await branchTips(dir, defaultGit)).toSorted()).toEqual((await branchTips(dir, asked)).toSorted());
    expect(await liveBranchExists(dir, "agent/live", defaultGit)).toBe(true);
    expect(await liveBranchExists(dir, "agent/parked", defaultGit)).toBe(false);
    expect(ran).toEqual([]);
});

test("a tip that moves is read as it moved, packed or not", async () => {
    await sh(dir, "branch", "agent/live");
    await sh(dir, "pack-refs", "--all");
    const before = (await agentBranchTips(dir, defaultGit)).get("agent/live");
    await sh(dir, "commit", "-q", "--allow-empty", "-m", "two");
    await sh(dir, "update-ref", "refs/heads/agent/live", "HEAD");
    const moved = (await agentBranchTips(dir, defaultGit)).get("agent/live");
    expect(moved).toBe(await sh(dir, "rev-parse", "HEAD"));
    expect(moved).not.toBe(before);
    await sh(dir, "pack-refs", "--all");
    expect((await agentBranchTips(dir, defaultGit)).get("agent/live")).toBe(moved);
    await sh(dir, "branch", "-D", "agent/live");
    expect((await agentBranchTips(dir, defaultGit)).get("agent/live")).toBeUndefined();
});

test("parking moves the named branches alone, and a branch checked out somewhere stays", async () => {
    await sh(dir, "branch", "agent/a");
    await sh(dir, "branch", "agent/b");
    await sh(dir, "worktree", "add", "-q", "-b", "agent/held", join(dir, "held"));
    expect(await parkAgentRefs(dir, new Set(["a", "held", "never"]), defaultGit)).toEqual(["a"]);
    expect(await sh(dir, "for-each-ref", "--format=%(refname)", "refs/heads/agent", "refs/agent")).toBe(
        "refs/agent/a\nrefs/heads/agent/b\nrefs/heads/agent/held",
    );
    ran = [];
    await unparkAgentRef(dir, "agent/b", defaultGit);
    expect(ran).toEqual([]);
    await unparkAgentRef(dir, "agent/a", defaultGit);
    expect(await sh(dir, "for-each-ref", "--format=%(refname)", "refs/agent")).toBe("");
    expect(await liveBranchExists(dir, "agent/a", defaultGit)).toBe(true);
});

test("dropping a conversation's refs asks git of the ones that are there", async () => {
    await sh(dir, "update-ref", "refs/agent/a", "HEAD");
    await dropAgentRef(dir, "agent/a", defaultGit);
    expect(ran).toEqual(["update-ref -d refs/agent/a"]);
    await sh(dir, "branch", "agent/b");
    await sh(dir, "update-ref", "refs/agent/b", "HEAD");
    await sh(dir, "update-ref", carriedRef("agent/b"), "HEAD");
    await sh(dir, "update-ref", droppedRef("agent/b"), "HEAD");
    await sh(dir, "pack-refs", "--all");
    await dropAgentRef(dir, "agent/b", defaultGit);
    expect(await sh(dir, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
});
