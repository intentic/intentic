import type { Services } from "../../../../composition.js";
import { holdForRetire } from "../../../../conversations/actor/retire-hold.js";
import type { PersistedAgent } from "../../../../conversations/registry/agents-store.js";
import { forgetConversations } from "../../../../conversations/registry/archive.js";
import { feedHeadSha, statusPaths } from "../../../../git/changes/changes.js";
import { ROOT_REPO } from "../../../../workspace/layout/repo-discovery.js";

// A conversation its first message opened, taken back with that message. Its checkout, where a first turn composed one
// before it was called back, goes too, and only while it holds what composing put there and nothing else: a person can
// have opened a shell or an editor in it meanwhile.

type Worktrees = Pick<Services, "agentWorktrees">;

const NONE: ReadonlySet<string> = new Set();

// The root's own status names each repository nested in it as one untracked entry, which answers for itself here.
const untouchedRepo = async (dir: string, base: string, nested: ReadonlySet<string>): Promise<boolean> => {
    const [changed, head] = await Promise.all([statusPaths(dir), feedHeadSha(dir)]);
    return head === base && changed.every((path) => nested.has(path));
};

/** Whether nothing stands in the conversation's checkout beyond what composing it put there; a read that fails says no. */
export const untouchedCheckout = async (services: Worktrees, { id, placement }: PersistedAgent): Promise<boolean> => {
    if (placement.kind !== "worktree" || placement.repos.length === 0) {
        return true;
    }
    const nested = new Set(placement.repos.flatMap(({ repo }) => (repo === ROOT_REPO ? [] : [repo, `${repo}/`])));
    const read = await Promise.all(
        placement.repos.map(({ repo, base }) =>
            // a checkout that cannot be read is no proof it is empty, so the conversation stays.
            untouchedRepo(services.agentWorktrees.worktreeDir(id, repo), base, repo === ROOT_REPO ? nested : NONE).catch(() => false),
        ),
    );
    return read.every(Boolean);
};

/**
 * The entry of a conversation its first message opened, scheduled (openingOf) or sent and called back before it left, in
 * which nothing has happened since: no turn has run, no session, no record (a placed message, a fork's rows), no fork to
 * copy, nothing waiting, nothing running, no booking elsewhere waiting on its work, and nobody's change in a checkout
 * already composed for it. It exists only for that message, so taking the message back takes
 * the conversation too; left, it stood on the board as an idle card named after words nobody could find in it
 * (2026-10-11). Undefined for every other conversation, which stands whatever is taken back from it.
 */
export const unopened = async (services: Services, conversationId: string): Promise<PersistedAgent | undefined> => {
    const entry = services.agents.entry(conversationId);
    if (
        entry === undefined ||
        entry.totals.turns > 0 ||
        entry.sessionId !== undefined ||
        entry.ending.kind !== "idle" ||
        entry.identity.forkedFrom !== undefined ||
        (entry.placement.kind === "worktree" && entry.placement.parent !== undefined) ||
        services.conversations.queued(conversationId).items.length > 0 ||
        services.conversations.running(conversationId) ||
        services.conversations.booked().some(({ booking }) => booking.after?.conversationId === conversationId)
    ) {
        return undefined;
    }
    return (await services.transcripts.count({ id: conversationId })) === 0 && (await untouchedCheckout(services, entry)) ? entry : undefined;
};

/**
 * Forgets the conversation `unopened` named: its checkout, with whatever still runs in it (a shell, a dev server), then its
 * record. False where a turn began in it since that reading, and it stays. Held but not as `deleting`: its sender's next
 * message waits for the lock this runs under (turn-admission.ts) and opens the conversation afresh.
 */
export const forgetUnopened = async (services: Services, entry: PersistedAgent): Promise<boolean> => {
    const hold = holdForRetire(services, entry.id, () => services.agents.entry(entry.id)?.totals.turns === 0);
    if ("refusal" in hold) {
        return false;
    }
    try {
        if (entry.placement.kind === "worktree" && entry.placement.repos.length > 0) {
            await services.reaper.reapConversation(entry.id, { force: true });
            await services.agentWorktrees.remove(entry.id, entry.placement.repos);
        }
        await forgetConversations(services, [entry]);
        return true;
    } finally {
        hold.letGo();
    }
};
