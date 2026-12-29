import { errorMessage, exitCodeOf, stderrOf } from "@intentic/base/errors";
import { defaultGit, gitHeaderEnv, narratedGit } from "@intentic/base/git";
import { oneLine } from "@intentic/base/one-line";
import type { RunnerSync, RunnerSyncWork } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { AgentWorktrees } from "../../conversations/worktrees/worktrees.js";
import type { PerfTracker } from "../../system/resources/perf.js";
import type { RunnerIdentity } from "../runner-identity.js";

// The git a runner's sync runs, and the refs it keeps in each repo of its mirror (runner-sync.ts). The token rides in as
// GIT_CONFIG_* env (gitHeaderEnv), not argv (readable in /proc on a shared machine).

// Where each fetched ref parks before anything local moves onto it: moving a checked-out branch straight into refs/heads/
// would desync it from its working tree. Per repo, so no cross-repo collision.
// Read back as a commit before the repo's fetch lock is let go (mirror-fetch.ts): the next fetch parks over it.
export const PARENT_MAIN_REF = "refs/runner-parent/main";
export const PARENT_TURN_REF = "refs/runner-parent/turn";
// The commit of the parent's main line a repo's working dir was last moved to (mirror-tree.ts).
export const MIRRORED_REF = "refs/runner-parent/checked-out";

// What the parent last had of a conversation's branch, per repo: moved by every pull (what came in) and every push (what
// went out). With the parent's own branch, it is how a pull tells work the parent has from work it never received.
export const deliveredRef = (conversationId: string): string => `refs/runner-delivered/${conversationId}`;

// Where a build before `sync-keeps-work` set a conversation's work aside before a reset (`<prefix><ms>`). Nothing makes
// these any more; each one found is sent home to the same name in the parent's git dir and dropped here.
export const rescuePrefix = (conversationId: string): string => `refs/runner-rescue/${conversationId}/`;

// Who the runner's own commits (a snapshot, a replayed commit) are by, since a runner's machine may have nobody
// configured.
export const RUNNER_COMMITTER = ["-c", "user.name=intentic runner", "-c", "user.email=runner@intentic.invalid"];

// A sync line, and the work it reports when it reports some (RunnerSyncWork): the parent says the latter in the
// conversation itself.
export type SyncSay = (line: string, work?: RunnerSyncWork) => void;

export type SyncRepo = RunnerSync["repos"][number];

export interface RunnerSyncDeps {
    readonly workspaceRoot: string;
    readonly historyRoot: string;
    readonly worktrees: Pick<AgentWorktrees, "attached" | "worktreeDir" | "withRepoLock">;
    // The conversation's title as this runner knows it, for the commit that carries a turn's leftovers home.
    readonly titleOf?: (conversationId: string) => string | undefined;
    // Where a sync's time and its stages' are kept (system/resources/perf.ts).
    readonly perf?: Pick<PerfTracker, "record">;
}

// Who the parent's git door is asked as; undefined for a git that asks it nothing.
export type AskingAs = RunnerIdentity | undefined;

const askingEnv = (identity: AskingAs): Readonly<Record<string, string>> => ({
    ...(identity === undefined ? {} : gitHeaderEnv(`Authorization: Bearer ${identity.token}`)),
    // A fetch that stops for a password prompt has already failed; fail it legibly instead.
    GIT_TERMINAL_PROMPT: "0",
    // A link gone dead under a transfer ends it. Not one byte in three minutes, rather than the shared guard's 1 KB/s
    // (@intentic/base/git GIT_STALL_GUARD): a parent still packing says nothing but its keepalive.
    GIT_HTTP_LOW_SPEED_LIMIT: "1",
    GIT_HTTP_LOW_SPEED_TIME: "180",
});

export const gitEnv = (identity: RunnerIdentity): NodeJS.ProcessEnv => ({ ...process.env, ...askingEnv(identity) });

// How many lines of what git said a failure carries: a refused checkout names every file it stopped on, and 300 of them
// went into the conversation (2026-12-25).
const SAID_LINES = 12;

// And how much of its command: a fetch by object names each one.
const SAID_ARGS = 300;

// What a person reads of a failed git: which one, and what it said, without the config this daemon runs every git with.
const briefly = (args: readonly string[], error: unknown): Error => {
    const lines = (stderrOf(error) || errorMessage(error)).split("\n").filter((line) => line.trim() !== "");
    const more = lines.length > SAID_LINES ? [`… and ${lines.length - SAID_LINES} more lines`] : [];
    const said = new Error([`git ${oneLine(args.join(" "), SAID_ARGS)} failed: ${lines[0] ?? "it said nothing"}`, ...lines.slice(1, SAID_LINES), ...more].join("\n"), {
        cause: error,
    });
    return Object.assign(said, { code: exitCodeOf(error) });
};

export interface GitOptions {
    readonly env?: Readonly<Record<string, string>>;
    // Hears what git says while it runs, for a transfer somebody waits on.
    readonly onStderr?: ((chunk: string) => void) | undefined;
}

// The daemon's own git (@intentic/base/git), so a lock another git holds is waited out, and one a killed git left behind
// (a runner's work is what the kernel ends first) is cleared rather than failing every turn sent here.
export const git = async (identity: AskingAs, cwd: string, args: readonly string[], { env, onStderr }: GitOptions = {}): Promise<string> => {
    const run = onStderr === undefined ? defaultGit : narratedGit(onStderr);
    try {
        return (await run(cwd, args, { ...askingEnv(identity), ...env })).stdout.trim();
    } catch (error) {
        throw briefly(args, error);
    }
};

// The paths a `-z` listing names.
export const pathsOf = (listed: string): string[] => listed.split("\0").filter((path) => path !== "");

// A question about commits is of what is here. In a repository whose first download is not all in, git would otherwise ask
// the parent for a commit it does not know, and then for each one behind it, one at a time (first-download.ts).
const HERE = { env: { GIT_NO_LAZY_FETCH: "1" } } as const;

export const revParse = (identity: AskingAs, cwd: string, ref: string): Promise<string> =>
    // an absent ref is an answer here (no branch yet, nothing delivered yet), not a failure.
    git(identity, cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], HERE).catch(() => "");

// Whether `ancestor` is `descendant` or behind it; false for an absent commit.
export const isAncestor = async (identity: AskingAs, cwd: string, ancestor: string, descendant: string): Promise<boolean> =>
    ancestor !== "" &&
    descendant !== "" &&
    (ancestor === descendant ||
        (await git(identity, cwd, ["merge-base", "--is-ancestor", ancestor, descendant], HERE).then(
            () => true,
            () => false,
        )));

export const mergeBase = (identity: AskingAs, cwd: string, a: string, b: string): Promise<string> =>
    // unrelated histories, or an absent side, have no base, which is an answer here.
    git(identity, cwd, ["merge-base", a, b], HERE).catch(() => "");
