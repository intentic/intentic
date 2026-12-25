import { createApp } from "../app.js";
import { clientFor, errorCode } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { runAgentTurn } from "../harness/route-turns.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { newRepo, sh, tempDir } from "./git.testing.js";
import { deleteBranch } from "./ops/branches.js";

// Deleting a branch the daemon keeps a checkout of (conversations/worktrees/branches/branch-checkouts.ts): one only looked at goes
// with its checkout, and one a live conversation was started from stays, since its land goes there (main-line.routes.ts).

test("a branch only looked at goes, its checkout first; one a live conversation was started from stays", async () => {
    const root = await newRepo(await tempDir());
    await sh(root, "branch", "feature");
    await sh(root, "branch", "looked-at");
    const daemon = services({ workspace: workspacePaths(root), git: { ...services().git, deleteBranch } });
    const client = clientFor(createApp(daemon));
    await daemon.branchCheckouts.ensure("root", "looked-at");
    expect(await client.git.deleteBranch({ repo: "root", name: "looked-at" })).toEqual({ ok: true });
    expect(await daemon.branchCheckouts.standing()).toEqual([]);

    await runAgentTurn(client, { prompt: "work on it", conversationId: "from-branch", isolated: true, fromBranch: { repo: "root", branch: "feature" } });
    expect(await errorCode(client.git.deleteBranch({ repo: "root", name: "feature", force: true }))).toBe("PRECONDITION_FAILED");
    expect(await daemon.branchCheckouts.standing()).toEqual([{ repo: "root", branch: "feature" }]);
    expect(await sh(root, "for-each-ref", "--format=%(refname:short)", "refs/heads/feature", "refs/heads/looked-at")).toBe("feature");
});
