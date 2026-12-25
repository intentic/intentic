import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvedBranches } from "./handover-branches.js";

const BRANCH = "agent/abc";

const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" }).trim();

// A repository of one commit, the run's pinned base, with whatever the case does to it after.
const repoAt = (dir: string, then: (dir: string) => void = () => {}): string => {
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "--initial-branch=main", ".");
    git(dir, "commit", "-q", "--allow-empty", "-m", "base");
    const base = git(dir, "rev-parse", "HEAD");
    then(dir);
    return base;
};

const worked = (dir: string): void => {
    git(dir, "checkout", "-q", "-b", BRANCH);
    git(dir, "commit", "-q", "--allow-empty", "-m", "the work");
};

test("a handover names the branch only in the repositories the step left work in, in the given order", async () => {
    const root = mkdtempSync(join(tmpdir(), "handover-"));
    const at = (repo: string): string => join(root, repo);
    const bases: Record<string, string> = {
        root: repoAt(root, worked),
        untouched: repoAt(at("untouched")),
        // `git diff base...branch` succeeds and prints nothing when the branch never moved: the quietest empty review.
        level: repoAt(at("level"), (dir) => void git(dir, "branch", BRANCH)),
        // Archiving moves the ref and not the work.
        "packages/parked": repoAt(at("packages/parked"), (dir) => {
            worked(dir);
            git(dir, "update-ref", "refs/agent/abc", "HEAD");
            git(dir, "checkout", "-q", "main");
            git(dir, "update-ref", "-d", `refs/heads/${BRANCH}`);
        }),
        missing: "1".repeat(40),
    };
    // A base git cannot measure from: the ref already proved the work is there.
    repoAt(at("unmeasured"), worked);
    bases["unmeasured"] = "2".repeat(40);

    const repos = Object.entries(bases).map(([repo, base]) => ({ repo, base }));
    expect(await resolvedBranches(root, repos, BRANCH)).toEqual(
        ["root", "packages/parked", "unmeasured"].map((repo) => ({ repo, base: bases[repo] ?? "", branch: BRANCH })),
    );
});
