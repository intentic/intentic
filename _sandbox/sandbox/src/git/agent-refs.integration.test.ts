import { join } from "node:path";
import { defaultGit, gitCommandLabel, type GitRunner, observeGitCommands } from "@intentic/base/git";
import { agentBranchTips, branchSha, branchTips, carriedRef, dropAgentRef, droppedRef, liveBranchExists, parkAgentRefs, parkedAgentRefs, undoneRef, unparkAgentRef } from "./agent-refs.js";
import { commit, newRepo, sh, tempDir } from "./git.testing.js";

// The daemon's reads of its conversations' branches come off the ref files and spawn nothing; the writes ask git only of
// refs that are there. A runner of a caller's own is answered by that runner, and both say the same.

const asked: GitRunner = (dir, args) => defaultGit(dir, args);

let dir = "";
let ran: string[] = [];
beforeEach(async () => {
    dir = await newRepo(await tempDir());
    ran = [];
    observeGitCommands((seen) => void (seen.dir === dir && ran.push(gitCommandLabel(seen.args))));
});

test("tips, one branch and every branch are read with no git, as git reads them, packed or not", async () => {
    await sh(dir, "branch", "agent/live");
    await sh(dir, "update-ref", "refs/agent/parked", "HEAD");
    await sh(dir, "pack-refs", "--all");
    await commit(dir);
    await sh(dir, "update-ref", "refs/heads/agent/both", "HEAD~1");
    await sh(dir, "update-ref", "refs/agent/both", "HEAD");
    await sh(dir, "branch", "-f", "agent/live");
    const read = await agentBranchTips(dir, defaultGit);
    const shas = await Promise.all(["agent/live", "agent/parked", "agent/both", "agent/none"].map(async (branch) => [branch, read.get(branch), await branchSha(dir, branch, defaultGit)]));
    const tips = (await branchTips(dir, defaultGit)).toSorted();
    expect([await liveBranchExists(dir, "agent/live", defaultGit), await liveBranchExists(dir, "agent/parked", defaultGit)]).toEqual([true, false]);
    expect(ran).toEqual([]);

    const told = await agentBranchTips(dir, asked);
    for (const [branch = "", tip, sha] of shas) {
        expect([branch, tip, sha]).toEqual([branch, told.get(branch), await branchSha(dir, branch, asked)]);
    }
    expect(tips).toEqual((await branchTips(dir, asked)).toSorted());
    const head = await sh(dir, "rev-parse", "HEAD");
    expect([read.get("agent/live"), read.get("agent/both")]).toEqual([head, head]);
});

test("parking moves the named branches alone, and a branch checked out somewhere stays", async () => {
    await sh(dir, "branch", "agent/a");
    await sh(dir, "branch", "agent/b");
    await sh(dir, "worktree", "add", "-q", "-b", "agent/held", join(dir, "held"));
    expect(await parkAgentRefs(dir, new Set(["a", "held", "never"]), defaultGit)).toEqual(["a"]);
    expect(await sh(dir, "for-each-ref", "--format=%(refname)", "refs/heads/agent", "refs/agent")).toBe("refs/agent/a\nrefs/heads/agent/b\nrefs/heads/agent/held");
    expect([...(await parkedAgentRefs(dir, defaultGit))]).toEqual([["a", await sh(dir, "rev-parse", "HEAD")]]);
    expect([...(await parkedAgentRefs(dir, asked, ["b"]))]).toEqual([]);
    await unparkAgentRef(dir, "agent/b", defaultGit);
    await unparkAgentRef(dir, "agent/a", defaultGit);
    expect(await sh(dir, "for-each-ref", "--format=%(refname)", "refs/agent")).toBe("");
    expect(await liveBranchExists(dir, "agent/a", defaultGit)).toBe(true);
});

test("dropping a conversation's refs takes every spelling and marker of it, and asks git only of the ones that are there", async () => {
    await sh(dir, "update-ref", "refs/agent/a", "HEAD");
    await dropAgentRef(dir, "agent/a", defaultGit);
    expect(ran).toEqual(["update-ref -d refs/agent/a"]);
    await sh(dir, "branch", "agent/b");
    for (const ref of ["refs/agent/b", carriedRef("agent/b"), droppedRef("agent/b"), undoneRef("agent/b")]) {
        await sh(dir, "update-ref", ref, "HEAD");
    }
    await sh(dir, "pack-refs", "--all");
    await dropAgentRef(dir, "agent/b", defaultGit);
    expect(await sh(dir, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
});
