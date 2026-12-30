import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage, stderrOf } from "@intentic/base/errors";
import { copyIndex, type GitRunner, indexPathOf } from "@intentic/base/git";
import type { PushRefusal } from "@intentic/sandbox-contract/schemas/git/push-refusal";
import type { CommitSigner } from "../git-identity.js";

// The `-c user.*` prefix that makes `signer` the committer of the commit a command creates (panel commits,
// publish-file.ts, sequence ops), and its author too unless `signer.author` names the person behind it (`author.*`).
// A cherry-pick or rebase keeps each commit's own author whatever this says.
export const identity = (signer: CommitSigner): string[] => [
    "-c",
    `user.name=${signer.name}`,
    "-c",
    `user.email=${signer.email}`,
    ...(signer.author === undefined ? [] : ["-c", `author.name=${signer.author.name}`, "-c", `author.email=${signer.author.email}`]),
];

// Runs `task` with an empty index of its own (`env`, for every git call it makes), so what the repository has staged stays
// as it is and out of what the task writes.
export const withPrivateIndex = async <T>(task: (env: { readonly GIT_INDEX_FILE: string }) => Promise<T>): Promise<T> => {
    const scratch = await mkdtemp(join(tmpdir(), "intentic-index-"));
    try {
        return await task({ GIT_INDEX_FILE: join(scratch, "index") });
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
};

// An entry of `ls-files -v` marked assume-unchanged (a lowercase tag), skip-worktree (`S`), or both (`s`).
const MARKED = /^[a-zS] /m;

/**
 * Reads `commit` into the private index `env` names, starting from a copy of the checkout's own, so every entry that is the
 * commit's already keeps the time and size git knows its file by. For a command that looks at the whole checkout next
 * (`commit`, `add -A`): from nothing it reads and hashes every tracked file, 9 s for one commit of this repository
 * whose files had left the page cache (median of a day, 2026-12-30), its lock held.
 */
export const readTreeOnCopy = async (git: GitRunner, dir: string, commit: string, env: { readonly GIT_INDEX_FILE: string }): Promise<void> => {
    try {
        await copyIndex(await indexPathOf(git, dir), env.GIT_INDEX_FILE);
        // The copy would keep a mark too, and git looks past a marked entry's file: its edit would be left out unsaid.
        if (!MARKED.test((await git(dir, ["ls-files", "-v"], env)).stdout)) {
            // Not `-m`, which refuses the unmerged entries a stash pop or a pick can leave. No `-u`: no file is written.
            await git(dir, ["read-tree", "--reset", commit], env);
            return;
        }
    } catch {
        // No index yet, or one git cannot read.
    }
    // From nothing, which carries no mark.
    await git(dir, ["read-tree", commit], env);
};

// Matches git's verdict prefixes (fatal/error/ERROR/warning/remote:); advice and hint lines carry none.
const VERDICT = /^(?:fatal|error|warning|remote):/i;

// Matches a commitlint finding (`✖ <text> [rule-name]`); the bracket separates it from the summary.
const COMMITLINT_FINDING = /^✖\s+(.+\[[a-z-]+\])$/;

// One line for the panel: prefers git's own stderr over execFile's message, then the last verdict line (not the last
// line, which can be a wrapped advice fragment) or the last non-empty line.
export const gitFailureReason = (error: unknown, fallback: string): string => {
    const stderr = stderrOf(error);
    return gitVerdictLine(stderr !== undefined && stderr.trim() !== "" ? stderr : errorMessage(error), fallback);
};

// The same reading for text with no exception object: the combined stdout/stderr tail a terminal run hands back
// (git/push-run.ts).
const gitVerdictLine = (text: string, fallback: string): string => {
    const lines = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
    // Every finding, not just the last: a message can break two commitlint rules at once.
    const findings = lines.map((line) => COMMITLINT_FINDING.exec(line)?.[1]).filter((finding) => finding !== undefined);
    if (findings.length > 0) {
        return findings.join("; ");
    }
    return lines.findLast((line) => VERDICT.test(line)) ?? lines.at(-1) ?? fallback;
};

// Which of three things refused a push (PushRefusalSchema), read off git's transcript:
// - remote: a rejected ref status line (`! [rejected] ...` or `! [remote rejected] ...`), exit 1
// - transport: a `fatal:` before any ref is discussed, exit 128
// - hook: whatever the hook printed, then git's own `error: failed to push some refs to '…'`, exit 1
const REJECTED_REF = /^\s*(!\s+\[(?:remote )?rejected\].*)$/m;
const FATAL_EXIT = 128;
export const pushRefusal = (output: string, exitCode: number | undefined): PushRefusal => {
    if (REJECTED_REF.test(output)) {
        return "remote";
    }
    if (exitCode === FATAL_EXIT || /^fatal:/i.test(gitVerdictLine(output, ""))) {
        return "transport";
    }
    return "hook";
};

// The one line worth showing: for a remote-rejected ref, the ref status line (which names the reason in brackets);
// otherwise the same verdict line gitVerdictLine already reads.
export const pushRefusalReason = (output: string, fallback: string): string => {
    const rejected = REJECTED_REF.exec(output)?.[1];
    return rejected === undefined ? gitVerdictLine(output, fallback) : rejected.replaceAll(/\s+/g, " ").trim();
};
