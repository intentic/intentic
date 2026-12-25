import { errorMessage, exitCodeOf, stderrOf } from "@intentic/base/errors";
import { defaultGit, gitHeaderEnv } from "@intentic/base/git";
import type { RunnerSync, RunnerSyncWork } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { AgentWorktrees } from "../../conversations/worktrees/worktrees.js";
import type { RunnerIdentity } from "../runner-identity.js";

// The git a runner's sync runs, and the refs it keeps in each repo of its mirror (runner-sync.ts). The token rides in as
// GIT_CONFIG_* env (gitHeaderEnv), not argv (readable in /proc on a shared machine).

// Where each fetched ref parks before anything local moves onto it: moving a checked-out branch straight into refs/heads/
// would desync it from its working tree. Per repo, so no cross-repo collision.
export const PARENT_MAIN_REF = "refs/runner-parent/main";
export const PARENT_TURN_REF = "refs/runner-parent/turn";

// What the parent last had of a conversation's branch, per repo: moved by every pull (what came in) and every push (what
// went out). With the parent's own branch, it is how a pull tells work the parent has from work it never received.
export const deliveredRef = (conversationId: string): string => `refs/runner-delivered/${conversationId}`;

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
}

// Who the parent's git door is asked as; undefined for a git that asks it nothing.
export type AskingAs = RunnerIdentity | undefined;

const askingEnv = (identity: AskingAs): Readonly<Record<string, string>> => ({
    ...(identity === undefined ? {} : gitHeaderEnv(`Authorization: Bearer ${identity.token}`)),
    // A fetch that stops for a password prompt has already failed; fail it legibly instead.
    GIT_TERMINAL_PROMPT: "0",
});

export const gitEnv = (identity: RunnerIdentity): NodeJS.ProcessEnv => ({ ...process.env, ...askingEnv(identity) });

// How many lines of what git said a failure carries: a refused checkout names every file it stopped on, and 300 of them
// went into the conversation (2026-12-25).
const SAID_LINES = 12;

// What a person reads of a failed git: which one, and what it said, without the config this daemon runs every git with.
const briefly = (args: readonly string[], error: unknown): Error => {
    const lines = (stderrOf(error) || errorMessage(error)).split("\n").filter((line) => line.trim() !== "");
    const more = lines.length > SAID_LINES ? [`… and ${lines.length - SAID_LINES} more lines`] : [];
    const said = new Error([`git ${args.join(" ")} failed: ${lines[0] ?? "it said nothing"}`, ...lines.slice(1, SAID_LINES), ...more].join("\n"), {
        cause: error,
    });
    return Object.assign(said, { code: exitCodeOf(error) });
};

export interface GitOptions {
    readonly env?: Readonly<Record<string, string>>;
}

// The daemon's own git (@intentic/base/git), so a lock another git holds is waited out, and one a killed git left behind
// (a runner's work is what the kernel ends first) is cleared rather than failing every turn sent here.
export const git = async (identity: AskingAs, cwd: string, args: readonly string[], { env }: GitOptions = {}): Promise<string> => {
    try {
        return (await defaultGit(cwd, args, { ...askingEnv(identity), ...env })).stdout.trim();
    } catch (error) {
        throw briefly(args, error);
    }
};

// The paths a `-z` listing names.
export const pathsOf = (listed: string): string[] => listed.split("\0").filter((path) => path !== "");

export const revParse = (identity: AskingAs, cwd: string, ref: string): Promise<string> =>
    // allow(silent-catch): an absent ref is an answer here (no branch yet, nothing delivered yet), not a failure.
    git(identity, cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).catch(() => "");

// Whether `ancestor` is `descendant` or behind it; false for an absent commit.
export const isAncestor = async (identity: AskingAs, cwd: string, ancestor: string, descendant: string): Promise<boolean> =>
    ancestor !== "" &&
    descendant !== "" &&
    (ancestor === descendant ||
        (await git(identity, cwd, ["merge-base", "--is-ancestor", ancestor, descendant]).then(
            () => true,
            () => false,
        )));

export const mergeBase = (identity: AskingAs, cwd: string, a: string, b: string): Promise<string> =>
    // allow(silent-catch): unrelated histories, or an absent side, have no base, which is an answer here.
    git(identity, cwd, ["merge-base", a, b]).catch(() => "");
