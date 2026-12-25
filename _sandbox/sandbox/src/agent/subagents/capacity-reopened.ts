import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { Logger } from "pino";
import type { ConversationActors } from "../../conversations/actor/conversation-actors.js";
import { deliverWake, type WakeDoors } from "../../seams/wake-delivery.js";
import type { AccountReopened } from "../../usage/serviceability/state-log.js";
import { ROSTER } from "../../conversations/actor/subagent-roster.js";
import { CAPACITY_FAILED, CHILDREN, childrenOf, parentOf } from "./child-records.js";
import { chainOf } from "./retries/retry-chains.js";
import type { SubagentRecord } from "./subagents.js";
import { parentsWaitingOn } from "./waiting/subagent-waits.js";

/* CAPACITY BACK, SAID TO WHOEVER IS WAITING ON IT. A parent whose children failed or paused on a spent provider sat in
   its wait while the second Claude account came back at 13:29:30; the only sign was a log line, and a person told the
   parent at 13:31 (2026-10-17). An account coming back to ready is said into the turn of every parent parked in a wait
   with a child on that provider failed or paused, which hands its wait back at once (outcome `message`). Nothing is said
   to a parent that is not waiting: it reads the listing when it next spawns, and a wake of its own would cost a turn.
   Only for children the news is about (2026-11-17, the shinobi-society audit, where five such notices each cut a
   parent's 1800 s wait short for children that had failed on a runner's workspace prep or were long replaced): one
   paused for a re-run, or one whose failure was that provider's capacity (child-records.ts CAPACITY_FAILED), and each
   failed one once per ending, since a second account coming back is no news about it. A failed child the parent has
   since replaced is no news either: a later child of the same parent that retries it, or another of its retry chain
   started after it ended (retry-chains.ts, the link a spawn's `retryOf` makes); else, for a respawn that named no
   retry, a later child started after it ended for the same task, read off its spawn's task line (child-spec.ts
   taskLine). */

export interface CapacityNoticeDeps {
    readonly conversations: Pick<ConversationActors, "holdings">;
    readonly doors: WakeDoors;
    readonly profileOf: (conversationId: string) => TurnProfile | undefined;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
}

// An account read again within this long after coming back is the same news: the lists are judged on every page load.
const SAID_FOR_MS = 10 * 60_000;

const noticeOf = (event: AccountReopened, children: readonly string[]): string =>
    `Capacity is back on ${event.provider}: the account ${event.label ?? event.account} can serve again (it was ${event.from}). ` +
    `Your ${children.length === 1 ? "child" : "children"} ${children.map((id) => `\`${id}\``).join(", ")} on ${event.provider} ` +
    `${children.length === 1 ? "is" : "are"} failed or paused: send ${children.length === 1 ? "it" : "them"} a follow-up, or ` +
    "cancel a booked re-run and spawn again, rather than waiting for the re-run's own time.";

// Whether a later child of the same parent retries this failed one by its chain (see the note at the top).
const retriedInChain = (conversations: CapacityNoticeDeps["conversations"], record: SubagentRecord, endedAt: number): boolean => {
    const kid = conversations.holdings(CHILDREN).get(record.id);
    const parent = parentOf(conversations, record.id);
    if (kid === undefined || parent === undefined) {
        return false;
    }
    const task = chainOf(record.id, kid);
    return childrenOf(conversations, parent)
        .some(([id, other]) => id !== record.id && (other.spec.retryOf === record.id || (chainOf(id, other) === task && other.startedAt >= endedAt)));
};

// Whether a later child of the same parent took over this failed one's task (see the note at the top).
const replaced = (conversations: CapacityNoticeDeps["conversations"], record: SubagentRecord): boolean => {
    const { endedAt, description } = record;
    if (endedAt === undefined) {
        return false;
    }
    if (retriedInChain(conversations, record, endedAt)) {
        return true;
    }
    return (
        description !== undefined &&
        conversations
            .holdings(ROSTER)
            .of(record.conversationId)
            .some((other) => other.id !== record.id && other.kind === "spawned" && other.startedAt >= endedAt && other.description === description)
    );
};

/** Hears each account coming back and tells the parents waiting on it; one notice per account per ten minutes. */
export const capacityNoticer = (deps: CapacityNoticeDeps): ((event: AccountReopened) => void) => {
    const said = new Map<string, number>();
    // When each failed child already named in a notice ended; a paused one is named while its pause lasts.
    const told = new Map<string, number | undefined>();
    const now = deps.now ?? Date.now;
    return (event) => {
        const key = `${event.provider}\u0000${event.account}`;
        const last = said.get(key);
        if (last !== undefined && now() - last < SAID_FOR_MS) {
            return;
        }
        const roster = deps.conversations.holdings(ROSTER);
        for (const child of [...told.keys()].filter((id) => !roster.has(id))) {
            told.delete(child);
        }
        const owed = (record: SubagentRecord): boolean =>
            deps.conversations.holdings(CAPACITY_FAILED).get(record.id) === true &&
            !(told.has(record.id) && told.get(record.id) === record.endedAt) &&
            !replaced(deps.conversations, record);
        const waiting = parentsWaitingOn(deps.conversations, event.provider, owed);
        if (waiting.length === 0) {
            return;
        }
        said.set(key, now());
        for (const { parent, children } of waiting) {
            for (const child of children) {
                told.set(child, roster.get(child)?.endedAt);
            }
            void tellParent(deps, parent, event, children);
        }
    };
};

// Never throws: it runs off a reading of the account lists.
const tellParent = async (deps: CapacityNoticeDeps, parent: string, event: AccountReopened, children: readonly string[]): Promise<void> => {
    const profile = deps.profileOf(parent);
    if (profile === undefined) {
        return;
    }
    try {
        const receipt = await deliverWake(deps.doors, {
            conversationId: parent,
            prompt: noticeOf(event, children),
            voice: "sandbox",
            profile,
            source: "capacity",
        });
        deps.logger.info({ parent, provider: event.provider, account: event.account, receipt }, "capacity: told a waiting parent it is back");
    } catch (error) {
        deps.logger.warn({ err: error, parent }, "capacity: could not tell a waiting parent it is back");
    }
};
