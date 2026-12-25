import { recordingLogger } from "../../harness/route-fakes.testing.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { tempDir, write } from "../git.testing.js";
import { type GitGcDeps, gitGcChore, runGitGc } from "./git-gc.js";

// A workspace root with one nested repository, whose gits are recorded.
const setup = async (over: Partial<GitGcDeps> = {}) => {
    const work = await tempDir();
    await write(work, { "intent/.git": "gitdir: /nonexistent/gits/intent\n" });
    const ran: string[] = [];
    const { lines, logger } = recordingLogger();
    const deps: GitGcDeps = {
        workspace: workspacePaths(work),
        logger,
        conversations: { liveSessionIds: () => [] },
        gitRunning: async () => false,
        pollMs: 1,
        git: async (dir, args) => {
            ran.push(`${dir === work ? "root" : "intent"}: ${args.join(" ")}`);
            return { stdout: "", stderr: "" };
        },
        ...over,
    };
    return { work, ran, lines, deps };
};
// Through maintenance's own lock, and whatever a repository's config says, two weeks before anything unreachable goes.
const GC = "-c gc.pruneExpire=2.weeks.ago maintenance run --task=gc --quiet";

test("gc runs once per repo, keeping unreachable objects two weeks, also where /proc cannot say whether git runs", async () => {
    for (const gitRunning of [async () => false, async () => undefined]) {
        const { deps, ran } = await setup({ gitRunning });
        await runGitGc(deps);
        expect(ran).toEqual([`root: ${GC}`, `intent: ${GC}`]);
    }
});

test("a live turn holds it, one that starts stops the pass before the next repo, and a git that keeps running leaves the repo", async () => {
    const live = jest.fn<() => string[]>(() => ["session-1"]);
    const { deps, ran } = await setup({ conversations: { liveSessionIds: live } });
    expect(gitGcChore(deps).when?.()).toBe(false);
    live.mockReturnValueOnce([]);
    await runGitGc(deps);
    expect(ran).toEqual([`root: ${GC}`]);

    const busy = await setup({ gitRunning: async () => true });
    await runGitGc(busy.deps);
    expect(busy.ran).toEqual([]);
});

test("a gc that fails costs only its own repo, and says so", async () => {
    const git = jest.fn(async () => ({ stdout: "", stderr: "" }));
    git.mockRejectedValueOnce(new Error("fatal: gc is already running on machine"));
    const { deps, lines } = await setup({ git });
    await runGitGc(deps);
    expect(git).toHaveBeenCalledTimes(2);
    expect(lines.filter((line) => line["level"] === "warn")).toEqual([expect.objectContaining({ message: "git gc: failed", repo: "root" })]);
});
