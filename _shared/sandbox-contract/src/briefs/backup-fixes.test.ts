import { BackupProblemKindSchema } from "../schemas/git/backup.js";
import { backupFixBrief, backupFixGoal, backupFixTitle, handedToAgent, LEVEL_WITH_UPSTREAM, REMOTE_CLASH_GOAL, TOO_LARGE_GOAL } from "./backup-fixes.js";

test("only the problems an agent can settle by itself are handed to one", () => {
    const handed = BackupProblemKindSchema.options.filter(handedToAgent);
    expect(handed.toSorted()).toEqual(["hook", "other", "remote-ahead", "remote-clash", "too-large"]);
});

test("a clash is brought level with both sides kept, checked, then pushed", () => {
    expect(REMOTE_CLASH_GOAL).toContain(LEVEL_WITH_UPSTREAM);
    expect(REMOTE_CLASH_GOAL).toMatch(/Then push\.$/u);
});

test("an oversized file leaves only the commits the remote has not got, and nothing is force-pushed", () => {
    expect(TOO_LARGE_GOAL).toContain("Git LFS if this repository already uses it");
    expect(TOO_LARGE_GOAL).toContain("Rewrite only the commits that are not on the remote yet");
    expect(TOO_LARGE_GOAL).toContain("never force-push");
});

test("a problem with no push behind it is asked about what keeps the work from going, not about a refused push", () => {
    expect(backupFixGoal({ kind: "other" })).toContain("detached HEAD");
    expect(backupFixGoal({ kind: "other", command: "git push origin main" })).toContain("Find out why the push was refused");
});

test("the title says what stopped the backup in plain words, naming the repository unless it is the workspace's own", () => {
    expect(backupFixTitle("root", "remote-clash")).toBe("Fix backup: the remote has clashing changes");
    expect(backupFixTitle("site", "too-large")).toBe("Fix backup: a file is too large to back up (site)");
    expect(backupFixTitle("a".repeat(120), "hook").length).toBe(80);
});

test("the brief carries the problem's facts, its goal and the rules of an unwatched turn in the owner's checkout", () => {
    const brief = backupFixBrief("site", {
        kind: "remote-clash",
        reason: "the remote has changes that clash with yours in a.ts",
        command: "git merge origin/main",
        output: "CONFLICT (content): Merge conflict in a.ts",
        paths: ["a.ts"],
    });
    expect(brief).toContain("Repository: `site`");
    expect(brief).toContain("Command: `git merge origin/main`");
    expect(brief).toContain("Files it is about: `a.ts`");
    expect(brief).toContain("What it said:");
    expect(brief).toContain("CONFLICT (content)");
    expect(brief).toContain(REMOTE_CLASH_GOAL);
    expect(brief).toContain("`backup now --repo site --wait`");
    expect(brief).toContain("Nobody is watching this turn");
});
