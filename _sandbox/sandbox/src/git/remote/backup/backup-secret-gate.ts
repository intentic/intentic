import { spawn } from "node:child_process";
import type { Logger } from "pino";
import { defaultGit, GIT_GLOBAL_ARGS, type GitRunner } from "@intentic/base/git";
import { untranslatedEnv } from "@intentic/base/process";
import type { SecretFinding } from "@intentic/sandbox-contract/schemas/git/backup";
import { COMMIT_MARK, findSecrets, parsePatch, SKIPPED_EXTENSIONS, SKIPPED_NAMES } from "./backup-secrets.js";
import type { BackupGate, BackupGateContext, BackupGateProblem } from "./backup-send.js";

/* THE SECRET CHECK, a gate on every automatic push and every push while hands-off (backup-send.ts): before anything
   goes, the lines the push would add are read out of git and looked over (backup-secrets.ts), and a push that would send
   something that looks like a password, token or key is held as a `secret` problem with where each one is, never what.

   What is read is what the remote has not got: every commit reachable from the tip and from none of the remote's
   branches as last fetched, nor from the upstream's tip, nor from what a person let go ("it's not a secret", backupAllow:
   BackupGateContext.allowedThrough). A commit made after that is read again. Each commit is read on its own, as a
   patch of added lines only, so a credential added and taken out again before the push is still found: its commit
   would carry it to the remote all the same.

   Kept fast, since it runs on every push: git prints only added lines, leaves lockfiles, bundles and snapshots out by
   pathspec, prints a file past MAX_FILE_BYTES as binary (core.bigFileThreshold), and stops after MAX_COMMITS commits;
   reading stops at MAX_PATCH_BYTES or READ_TIMEOUT_MS and what was read is judged. A push too large to read whole goes
   with what was read found clean: the check is there to catch the token an agent pasted, not to audit a history. */

const MAX_PATCH_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_COMMITS = 500;
const READ_TIMEOUT_MS = 30_000;
// Enough of git's complaint to say why it failed.
const STDERR_CHARS = 2048;

export interface SecretReadLimits {
    readonly maxBytes: number;
    readonly maxFileBytes: number;
    readonly maxCommits: number;
    readonly timeoutMs: number;
}

const DEFAULT_LIMITS: SecretReadLimits = { maxBytes: MAX_PATCH_BYTES, maxFileBytes: MAX_FILE_BYTES, maxCommits: MAX_COMMITS, timeoutMs: READ_TIMEOUT_MS };

/** What the outgoing commits hold, and whether reading stopped at a limit before git was done. */
export interface OutgoingSecrets {
    readonly findings: readonly SecretFinding[];
    readonly truncated: boolean;
}

// What git printed up to `maxBytes` (cut back to the last whole line), and whether it had more to say.
const readCapped = (dir: string, args: readonly string[], limits: SecretReadLimits): Promise<{ text: string; truncated: boolean }> =>
    new Promise((resolve, reject) => {
        // allow(process-tiers): read as git writes it and stopped at the byte cap, which exec's buffered stdout cannot do.
        const child = spawn("git", [...GIT_GLOBAL_ARGS, "-C", dir, ...args], { env: untranslatedEnv(process.env), stdio: ["ignore", "pipe", "pipe"] });
        const chunks: Buffer[] = [];
        let bytes = 0;
        let truncated = false;
        let stderr = "";
        const stop = (): void => {
            truncated = true;
            child.kill();
        };
        const timer = setTimeout(stop, limits.timeoutMs);
        child.stdout.on("data", (chunk: Buffer) => {
            if (truncated) {
                return;
            }
            const room = limits.maxBytes - bytes;
            chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
            bytes += Math.min(chunk.length, room);
            if (chunk.length >= room) {
                stop();
            }
        });
        child.stderr.on("data", (chunk: Buffer) => {
            stderr = (stderr + chunk.toString("utf8")).slice(0, STDERR_CHARS);
        });
        child.on("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            if (!truncated && code !== 0) {
                reject(new Error(`reading what would be sent failed: ${stderr.trim() || `git exited ${String(code)}`}`));
                return;
            }
            const text = Buffer.concat(chunks).toString("utf8");
            resolve({ text: truncated ? text.slice(0, text.lastIndexOf("\n") + 1) : text, truncated });
        });
    });

// Whether a sha names a commit here: an allowance for a commit history no longer holds lets nothing through.
const isCommit = async (dir: string, sha: string, git: GitRunner): Promise<boolean> => {
    try {
        return (await git(dir, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`])).stdout.trim() !== "";
    } catch {
        // allow(silent-catch): `--verify --quiet` fails, silently, exactly when the sha names no commit.
        return false;
    }
};

// Lockfiles, bundles and snapshots (backup-secrets.ts SKIPPED_*), left out by git so their bytes are never printed.
const PATHSPECS: readonly string[] = [
    ".",
    ...SKIPPED_NAMES.map((name) => `:(exclude,glob)**/${name}`),
    ...SKIPPED_EXTENSIONS.map((extension) => `:(exclude,glob)**/*${extension}`),
];

// `git log` printing, per outgoing commit, its sha after COMMIT_MARK and then only the lines it adds. `--full-history`
// so a side branch merged in is read even where the merge's tree matches its first parent's; merges print no diff of
// their own, their commits do. Deletions print nothing to read.
const logArgs = (to: string, excluded: readonly string[], limits: SecretReadLimits): string[] => [
    "-c",
    `core.bigFileThreshold=${String(limits.maxFileBytes)}`,
    "-c",
    "core.quotePath=false",
    "log",
    "-p",
    "-U0",
    "-M",
    "--full-history",
    "--diff-filter=d",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    `--format=${COMMIT_MARK}%H`,
    `--max-count=${String(limits.maxCommits)}`,
    to,
    "--not",
    ...excluded,
    "--remotes",
    "--",
    ...PATHSPECS,
];

/** Looks over what a push from `from` to `to` would send that `allowedThrough` does not cover. */
export const outgoingSecrets = async (
    dir: string,
    range: Pick<BackupGateContext, "from" | "to" | "allowedThrough">,
    limits: Partial<SecretReadLimits> = {},
    git: GitRunner = defaultGit,
): Promise<OutgoingSecrets> => {
    const allowed = range.allowedThrough !== undefined && (await isCommit(dir, range.allowedThrough, git)) ? range.allowedThrough : undefined;
    const excluded = [range.from, allowed].filter((sha): sha is string => sha !== undefined);
    const read = await readCapped(dir, logArgs(range.to, excluded, { ...DEFAULT_LIMITS, ...limits }), { ...DEFAULT_LIMITS, ...limits });
    return { findings: findSecrets(parsePatch(read.text)), truncated: read.truncated };
};

const whereOf = (finding: SecretFinding): string => (finding.line === undefined ? finding.path : `${finding.path} line ${String(finding.line)}`);

/** The held push as the status says it: the reason names no value, only where and what kind. */
const secretProblem = (findings: readonly SecretFinding[]): BackupGateProblem => {
    const paths = [...new Set(findings.map((finding) => finding.path))];
    const [only] = findings;
    const reason =
        findings.length === 1 && only !== undefined
            ? `the secret check found what looks like a password, token or key: ${only.rule} in ${whereOf(only)}`
            : `the secret check found ${String(findings.length)} places that look like a password, token or key, in ${String(paths.length)} ${paths.length === 1 ? "file" : "files"}`;
    return { kind: "secret", reason, findings, paths };
};

export interface SecretGateDeps {
    // Told when a push was too large to read whole, so what went unread is on record.
    readonly logger?: Pick<Logger, "warn">;
    readonly limits?: Partial<SecretReadLimits>;
}

/** The gate the backup engine asks before every push it sends (Backup.registerGate). */
export const createSecretGate =
    (deps: SecretGateDeps = {}): BackupGate =>
    async (context) => {
        const read = await outgoingSecrets(context.dir, context, deps.limits);
        if (read.truncated) {
            deps.logger?.warn({ repo: context.repo, to: context.to }, "backup: the secret check read only part of what would be sent");
        }
        return read.findings.length === 0 ? undefined : secretProblem(read.findings);
    };
