import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { Caller } from "../auth/auth.js";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { inlineFiles } from "./files/runner-files.js";
import { callerToRunner } from "./runner-reply-callers.js";

// Which runner raised this card: a remote question, permission or plan approval is minted in the runner's registry, but
// its reply comes back as just a requestId, nothing the parent's registry recognizes. Watches the frames it already
// relays and records each id's origin, in memory (a restart ends every parked turn) and bounded (oldest-first
// eviction).

interface RemoteRequest {
    readonly question?: boolean;
    readonly runnerId: string;
    readonly conversationId: string;
}

// About a hundred conversations' worth of parked cards: far above any real fleet, cheap even runaway.
const MAX_TRACKED = 2_000;

const raised = new Map<string, RemoteRequest>();

export const noteRemoteRequest = (requestId: string, request: RemoteRequest): void => {
    // Re-noting keeps the original position: refreshing it would let one chatty turn crowd out everyone else.
    if (raised.has(requestId)) {
        return;
    }
    if (raised.size >= MAX_TRACKED) {
        const oldest = raised.keys().next();
        if (!oldest.done) {
            raised.delete(oldest.value);
        }
    }
    raised.set(requestId, request);
};

export const remoteRequestOf = (requestId: string): RemoteRequest | undefined => raised.get(requestId);

export const forgetRemoteRequest = (requestId: string): void => void raised.delete(requestId);

// Drops every card still parked for a conversation whose turn ended; called whenever a remote dispatch unwinds.
export const forgetRemoteRequestsOf = (conversationId: string): void => {
    for (const [id, request] of raised) {
        if (request.conversationId === conversationId) {
            raised.delete(id);
        }
    }
};

// Test seam only: the table is process-wide, so a suite that asserts eviction needs a clean slate.
export const resetRemoteRequests = (): void => raised.clear();

/** What forwarding an answer reads: the runner's client, the conversation to stop on a dismissal, the parent's grants, and the workspace and log for attachments. */
export type ReplyServices = Pick<Services, "runnerHub" | "conversations" | "workspace" | "logger" | "grants">;

/** What became of an answer forwarded to a runner: `missing` where no runner holds the card or it did not apply, and why
 *  where the card still waits for somebody else's. */
export type RemoteReply = "settled" | "missing" | { readonly refused: string };

/**
 * An answer to a card minted on a runner, forwarded there. The files an own-words answer attaches are uploads here, which
 * the runner's mirror lacks, so they go as bytes. Both doors an answer comes through use it: a person's reply
 * (agent.routes.ts) and a parent's answer to its child (children.ts), since a child placed on a runner parks on a card
 * this sandbox's registry never held. A person's verified identity rides down with it; the runner never sends an identity
 * back. A conversation-wide yes is also kept here, but only when the runner says this exact card admitted it and names the
 * conversation the parent already associated with the card.
 */
export const replyOnRunner = async (services: ReplyServices, input: AgentReply, caller?: Caller): Promise<RemoteReply> => {
    const remote = remoteRequestOf(input.requestId);
    const client = remote === undefined ? undefined : services.runnerHub.client(remote.runnerId);
    if (remote === undefined || client === undefined) {
        return "missing";
    }
    if (input.kind === "question" && input.cancelled === true) {
        services.conversations.send(remote.conversationId, { kind: "stop", ending: "dismissed" });
    }
    const attached = input.kind === "question" ? Object.values(input.attachments ?? {}).flat() : [];
    // One resolving outside the workspace stays behind: the answer still names it, as it does here (question-answers.ts).
    const files = attached.length === 0 ? undefined : (await inlineFiles(services.workspace.root, services.logger, { mentions: attached })).files;
    let answer: { readonly applied: boolean; readonly standingConversationId?: string | undefined; readonly refused?: string | undefined };
    try {
        answer = await client.reply({ ...input, ...opt("files", files), ...opt("caller", callerToRunner(caller)) });
    } catch (error) {
        services.logger.warn({ err: error, runner: remote.runnerId }, "runner: forwarding an answer failed");
        return "missing";
    }
    if (answer.applied) {
        if (answer.standingConversationId === remote.conversationId) {
            // Only a non-credential conversation yes crosses back. Attribution comes from this request's verified caller,
            // not from anything the runner returned.
            await services.grants.give({ kind: "everything", conversationId: remote.conversationId, what: "", by: caller?.email }).catch((error: Error) => {
                services.logger.warn({ err: error, runner: remote.runnerId, conversationId: remote.conversationId }, "runner: the parent's standing grant was not kept");
            });
        }
        forgetRemoteRequest(input.requestId);
    }
    if (answer.refused !== undefined) {
        return { refused: answer.refused };
    }
    return answer.applied ? "settled" : "missing";
};
