import { sandboxNoticeOf } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { AgentSummary, HomeCommit } from "@intentic/sandbox-contract/schemas/agents";
import type { GitCommit } from "@intentic/sandbox-contract/schemas/git/git-history";
import { messageOr, type NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { useQueries } from "@tanstack/vue-query";
import { computed, type ComputedRef, reactive } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { queryClient } from "../../lib/queryPersistence";
import type { RunOptions } from "../../workbench/operations/operations";
import type { ChatMessage } from "../conversations/transcript/transcript";

// WHAT A HOME CONVERSATION'S LANDS BECAME IN HISTORY. A home lands what it merged and commits it by itself (the daemon's
// version-landed.ts), so its `landed` row names the land (`params.land`) and its card files the commit under the same
// name a few seconds later, once the subject is drafted (AgentSummary.commits, the newest few only). This reads one
// against the other, says the commit in a line, and takes it back.

/** The land a `landed` row names; undefined for any other row, and for a land from before lands were named. */
export const landOfRow = (message: Pick<ChatMessage, "role" | "noticeCode">): string | undefined => {
    if (message.role !== `notice` || message.noticeCode?.code !== `landed`) {
        return undefined;
    }
    const notice = sandboxNoticeOf(message);
    return notice?.code === `landed` && notice.params?.land !== `` ? notice.params?.land : undefined;
};

/** The commit a land became, as the card filed it; undefined until it is filed, and once it has aged off the card. */
export const homeCommitOf = (card: Pick<AgentSummary, "commits"> | undefined, land: string | undefined): HomeCommit | undefined =>
    land === undefined ? undefined : card?.commits?.find((commit) => commit.land === land);

// The length git itself abbreviates to, and every history view here shows.
const SHORT_SHA = 7;

/** The commit's own shas, short: one bare, several each named by its repository ("root abc1234 · web def5678"). */
export const commitShas = (commit: Pick<HomeCommit, "commits">): string => {
    const [only, ...more] = commit.commits;
    if (only !== undefined && more.length === 0) {
        return only.sha.slice(0, SHORT_SHA);
    }
    return commit.commits.map(({ repo, sha }) => `${repo} ${sha.slice(0, SHORT_SHA)}`).join(` · `);
};

// The lands this window has taken back, said from the moment the press went rather than once the history read below
// catches up with it: nothing on the card says it. What outlives the page is the repository's own history (revertedIn).
// allow(module-state): one window's own presses, gone with the page like the press itself
const revertedLands = reactive(new Set<string>());

/** Whether this window has already taken the land back. */
export const reverted = (commit: Pick<HomeCommit, "land">): boolean => revertedLands.has(commit.land);

// WHETHER HISTORY ALREADY HOLDS THE REVERT. The card never learns that a land was taken back, and a window's own memory
// of its press is gone on a reload and was never in any other window, which then offered Revert again on a land already
// reverted. The repository knows: `git revert` (the daemon's, changes-commits.ts) writes "This reverts commit <sha>." into
// the commit it makes, and that commit is in the log from then on. So the row reads the log of each repository the land
// reached, on the conversation's own sandbox, and a land is taken back when every commit it took has a revert there that
// nothing has reverted again (git's "Reapply", itself a revert of the revert, puts the work back and the press with it).
// The daemon's log runs across every ref, newest first, and is read this far back: a revert made this many commits ago
// is past the page and the row offers the press again, which git then refuses, there being nothing left to take out
// (the daemon answers it as a conflict), and the row says so; nothing is reverted twice.
const REVERT_LOOKBACK = 200;

/** One repository's recent history, on the conversation's sandbox, as a land's revert is looked for in it. */
export const historyRead = (repo: string, at: string | undefined) =>
    // Memory only: two hundred commits with their bodies would weigh on the persisted mirror, and a reload reads it anew.
    rpcQuery(`git.log`, { repo, limit: REVERT_LOOKBACK }, { at, unpersisted: true, background: true, ambient: at !== undefined });

// Where in a newest-first log the newest commit reverting `sha` sits; -1 for none.
const revertOf = (log: readonly Pick<GitCommit, "body">[], sha: string): number =>
    log.findIndex((entry) => entry.body.includes(`This reverts commit ${sha}`));

/** Whether a newest-first log holds a revert of `sha` that no newer commit reverted in turn. */
const revertStands = (log: readonly Pick<GitCommit, "sha" | "body">[], sha: string): boolean => {
    const at = revertOf(log, sha);
    const revert = log[at];
    return revert !== undefined && revertOf(log.slice(0, at), revert.sha) === -1;
};

/** Whether every commit the land took has a standing revert in its repository's log; false while any log is unread. */
export const revertedIn = (
    commit: Pick<HomeCommit, "commits">,
    logs: ReadonlyMap<string, readonly Pick<GitCommit, "sha" | "body">[] | undefined>,
): boolean =>
    commit.commits.length > 0 &&
    commit.commits.every(({ repo, sha }) => {
        const log = logs.get(repo);
        return log !== undefined && revertStands(log, sha);
    });

/**
 * Whether the land's repositories already hold its revert, read only while `asked` (a row that could offer the press).
 * Read again whenever the sandbox says its refs moved (systemEvents.ts `refsChanged` re-reads every `git.log`), which is
 * how a revert pressed in another window, or before a reload, reaches this one.
 */
export const useRevertedInHistory = (
    commit: () => Pick<HomeCommit, "commits"> | undefined,
    at: () => string | undefined,
    asked: () => boolean,
): ComputedRef<boolean> => {
    const { reachable } = useSandbox();
    const reads = useQueries(
        {
            shallow: true,
            queries: computed(() =>
                (commit()?.commits ?? []).map(({ repo }) => ({
                    ...historyRead(repo, at()),
                    // Another sandbox is asked whether this one answers or not, as useSandboxQuery does.
                    enabled: asked() && (at() !== undefined || reachable.value),
                })),
            ),
        },
        queryClient,
    );
    return computed(() => {
        const landed = commit();
        if (landed === undefined) {
            return false;
        }
        return revertedIn(landed, new Map(landed.commits.map(({ repo }, index) => [repo, reads.value[index]?.data?.commits])));
    });
};

/** What a revert could not take back, per repository, in git's own words. */
export interface RevertRefusal {
    readonly repo: string;
    readonly reason: string;
}

/**
 * Takes a land back: a commit reversing each of its own, newest first, so history keeps both. Every repository is
 * tried, since each took its own commit and one refusing leaves the others' revert standing on its own; what refused
 * comes back, empty when all of it went.
 */
export const revertHomeCommit = async (commit: Pick<HomeCommit, "land" | "commits">, at: string | undefined): Promise<RevertRefusal[]> => {
    const refused: RevertRefusal[] = [];
    for (const { repo, sha } of commit.commits.toReversed()) {
        try {
            const answer = await sandboxRpc.git.revert({ repo, sha }, { context: { at } });
            if (!answer.ok) {
                refused.push({ repo, reason: answer.reason ?? `` });
            }
        } catch (error) {
            refused.push({ repo, reason: messageOr(error, ``) });
        }
    }
    if (refused.length === 0) {
        revertedLands.add(commit.land);
    }
    // History moved, all of it or the part that went: read again now, since a sandbox other than the one on screen
    // sends this window no word of its refs moving. Not waited on: the press is over once git has answered, and a read
    // that fails is the read's own to report (vue-query's refetch never rejects here).
    for (const { repo } of commit.commits) {
        void queryClient.invalidateQueries({ queryKey: historyRead(repo, at).queryKey.value, exact: true });
    }
    return refused;
};

/**
 * The operations-ledger key a land's revert runs under: one per land, whichever row presses it. The revert is a loop
 * of git calls, one per repository, and the row that pressed it is unmounted whenever the chat is switched away (panes
 * are keyed by conversation), so it is the ledger that says it is still going, to the row drawn again meanwhile, which
 * then offers no second press beside it.
 */
export const homeRevertKey = (land: string): string => `home/${land}/revert`;

/** A land's revert as the ledger runs it: what refused comes back as its value, said on the row it was pressed from. */
export const homeRevertRun = (commit: Pick<HomeCommit, "land" | "commits">, at: string | undefined): RunOptions<RevertRefusal[], NoticeModel> => ({
    what: t(`chat.noticeHomeCommit.revert`),
    // revertHomeCommit answers what refused rather than throwing; this is for a failure nothing there foresaw.
    failed: t(`chat.noticeHomeCommit.revertFailed`, { repo: commit.commits.map(({ repo }) => repo).join(`, `) }),
    // The row says how it ended, in the chat the press was made in.
    quiet: true,
    task: () => revertHomeCommit(commit, at),
});
