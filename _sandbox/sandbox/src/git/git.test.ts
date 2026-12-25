import { missingProgramError } from "@intentic/testing/real-failures";
import { gitFailureReason, pushRefusal, pushRefusalReason } from "./git.js";

// Transcripts copied from real git failures.
const UNREACHABLE =
    "ERROR: Repository not found.\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n";
const PROTECTED =
    "remote: error: GH006: Protected branch update failed for refs/heads/main.\nTo github.com:acme/app.git\n ! [remote rejected] main -> main (protected branch hook declined)\nerror: failed to push some refs to 'github.com:acme/app.git'\n";
const DIVERGED =
    "To /tmp/origin.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to '/tmp/origin.git'\nhint: Updates were rejected because the remote contains work that you do\nhint: not have locally.\n";
const HOOK = "fatal: a test printed this word\nverify-push: tests failed; the push does not go\nerror: failed to push some refs to '/tmp/origin.git'\n";

test.each([
    ["git's verdict rather than the advice under it", UNREACHABLE, "fatal: Could not read from remote repository."],
    ["the verdict rather than a server line above it", PROTECTED, "error: failed to push some refs to 'github.com:acme/app.git'"],
    ["the verdict rather than a hint under it", "fatal: Not possible to fast-forward, aborting.\nhint: its remote counterpart.\n", "fatal: Not possible to fast-forward, aborting."],
    [
        "every rule a commit message broke",
        "⧗   --- input ---\nFix: Something.\n✖   subject may not end with full stop [subject-full-stop]\n✖   type must be lower-case [type-case]\n\n✖   found 2 problems, 0 warnings\nⓘ   Get help: https://github.com/conventional-changelog/commitlint/#what-is-commitlint\n",
        "subject may not end with full stop [subject-full-stop]; type must be lower-case [type-case]",
    ],
])("a failure reads as %s", (_what, stderr, reason) => {
    expect(gitFailureReason({ stderr }, "git failed")).toBe(reason);
});

test("a git that never started reads as its own error, and one that said nothing as the fallback", async () => {
    const missing = await missingProgramError("intentic-no-such-git");
    expect(gitFailureReason(missing, "git failed")).toBe(missing.message);
    expect(gitFailureReason(new Error(""), "git failed")).toBe("git failed");
});

test.each([
    [DIVERGED, 1, "remote", "! [rejected] main -> main (fetch first)"],
    [PROTECTED, 1, "remote", "! [remote rejected] main -> main (protected branch hook declined)"],
    [UNREACHABLE, 128, "transport", "fatal: Could not read from remote repository."],
    // The hook's own output may say fatal; git's last word is what counts.
    [HOOK, 1, "hook", "error: failed to push some refs to '/tmp/origin.git'"],
] as const)("a refused push is filed under who refused it: %j", (output, exitCode, refusedBy, reason) => {
    expect(pushRefusal(output, exitCode)).toBe(refusedBy);
    expect(pushRefusalReason(output, "refused")).toBe(reason);
});
