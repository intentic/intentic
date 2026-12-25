import { BackupProblemKindSchema } from "../schemas/git/backup.js";
import { backupFixBrief, backupFixTitle, handedToAgent } from "./backup-fixes.js";

// An unwatched agent works in the owner's own checkout on what it is handed, so a problem only a person can settle (an
// account, a secret, a protected branch) never reaches one.
test("only the problems an agent can settle by itself are handed to one", () => {
    const handed = BackupProblemKindSchema.options.filter(handedToAgent);
    expect(handed.toSorted()).toEqual(["hook", "other", "remote-ahead", "remote-clash", "too-large"]);
});

test("a title fits the longest a conversation keeps, and the brief fences output that quotes markdown", () => {
    expect(backupFixTitle("a".repeat(120), "hook")).toHaveLength(80);
    const brief = backupFixBrief("site", { kind: "hook", reason: "", output: "see:\n```\nlint failed\n```" });
    expect(brief).toContain("````\nsee:\n```\nlint failed\n```\n````");
});
