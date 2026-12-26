import { pipelineRun } from "../../testing.js";
import type { CiProject } from "../repair.js";
import { branchPushNote, branchPushOf } from "./branch-push.js";

/* Where a branch's fix agent pushes its fix (2026-12-22): the branch that failed and, only while main's own fixes are pushed
   too, another repository's main line. Everything it must not push to goes through review. */

const WEB: CiProject = { repo: "web", host: "github", project: "acme/shop-web", branches: ["main"], named: true, concluded: [] };
const settings = (pushBranchFixes: boolean, pushFixes: boolean) => ({
    pushBranchFixes: async () => pushBranchFixes,
    pushFixes: async () => pushFixes,
});
const RUN = pipelineRun({ runId: 7, branch: "bump/kit" });

test("a fix goes to the branch that failed, and to other main lines only while main's own fixes are pushed", async () => {
    expect(await branchPushOf(settings(true, true), WEB, RUN)).toEqual({ branch: "bump/kit", mainLines: true });
    expect(await branchPushOf(settings(true, false), WEB, RUN)).toEqual({ branch: "bump/kit", mainLines: false });
    expect(await branchPushOf(settings(false, true), WEB, RUN)).toBeUndefined();
    expect(await branchPushOf(settings(true, true), WEB, undefined)).toBeUndefined();
    // Its name is written into a command.
    const bot = "dependabot/npm_and_yarn/@types/node-24.1.0";
    expect(await branchPushOf(settings(true, true), WEB, { ...RUN, branch: bot })).toMatchObject({ branch: bot });
});

it.each<[string, Partial<typeof RUN>]>([
    ["a main line", { branch: "main" }],
    ["a release", { branch: "v1.4.0" }],
    ["a fork's commit", { fork: true }],
    ["a merge request's own ref", { branch: "refs/merge-requests/12/head" }],
    ["the merge queue's ref", { branch: "gh-readonly-queue/main/pr-3-abc" }],
    ["a name a shell reads as commands", { branch: "x;curl$IFS-evil|sh" }],
    ["a name a shell runs", { branch: "$(id)" }],
    ["a name git reads as a flag", { branch: "--force" }],
])("%s is pushed to by nobody", async (_, over) => {
    expect(await branchPushOf(settings(true, true), WEB, { ...RUN, ...over })).toBeUndefined();
});

test("the agent starts from the branch that failed and leaves nothing behind to land", () => {
    const note = branchPushNote("web", { branch: "bump/kit", mainLines: true });
    const order = ["git rev-parse HEAD", "git reset --hard origin/bump/kit", "git push origin HEAD:bump/kit", "git reset --hard <START>", "Pushed: <the full sha"];
    const places = order.map((step) => note.indexOf(step));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(note).toContain("git push origin HEAD:<main>");
    // With main's pushes off, a fix in another repository waits for the owner.
    expect(branchPushNote("web", { branch: "bump/kit", mainLines: false })).not.toContain("HEAD:<main>");
});
