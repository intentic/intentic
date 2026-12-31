import { type AgentSummary, isLongLived } from "@intentic/sandbox-contract/schemas/agents";
import { LONG_LIVED_FRESH_OVER } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { type AgentStanding, turnInFlight } from "../../agent-status/agentStatus-standing";
import type { Conversation } from "../session/conversation";

// HOW FULL A LONG-LIVED CONVERSATION'S MEMORY IS, AND THE WAYS TO EMPTY IT. It is one chat kept for good (its card says
// so, `longLived`; a person's home is one), so the daemon opens its next turn in a fresh session once its context passes
// `LONG_LIVED_FRESH_OVER` (handoff.ts): a summary and its latest messages instead of all of it re-read on every call. Its
// person reads how close that is, and may start fresh now, start a new topic (nothing of the old one but their standing
// preferences) or delete the messages outright (agents-long-lived.contract.ts).

// From here the readout says the fresh start is near, so the next one does not arrive unannounced.
const FRESH_SOON_PERCENT = 80;

type MemoryCard = Pick<AgentSummary, "longLived" | "home" | "startedBy" | "contextTokens" | "freshPending">;

/**
 * What the readout says: the next message starts fresh (`pending`), or how much of the budget the context fills
 * (`fill`). Undefined with nothing to say: no card, or nothing read into memory yet.
 */
export type MemoryReading =
    | { readonly kind: `pending`; readonly why: NonNullable<AgentSummary["freshPending"]> }
    | { readonly kind: `fill`; readonly percent: number; readonly soon: boolean };

const memoryReading = (card: Pick<MemoryCard, "contextTokens" | "freshPending"> | undefined): MemoryReading | undefined => {
    if (card === undefined) {
        return undefined;
    }
    if (card.freshPending !== undefined) {
        return { kind: `pending`, why: card.freshPending };
    }
    if (card.contextTokens === undefined) {
        return undefined;
    }
    const percent = Math.min(100, Math.round((card.contextTokens / LONG_LIVED_FRESH_OVER) * 100));
    return { kind: `fill`, percent, soon: percent >= FRESH_SOON_PERCENT };
};

// A sandbox released before these took any long-lived conversation by id has them for the caller's own home alone.
const byId = (): boolean => supportsRoute(`agents.startFresh`);

/** The readout for a long-lived conversation's card; nothing for any other, or a sandbox older than fresh starts. */
export const useSessionMemory = (card: () => MemoryCard | undefined) => {
    const reading = computed(() => (isLongLived(card()) && (byId() || supportsRoute(`agents.startFreshHome`)) ? memoryReading(card()) : undefined));
    return { budget: LONG_LIVED_FRESH_OVER, reading };
};

/**
 * Whether a turn holds the record, so the daemon would refuse every press (its rewind lease): one at work, and one
 * parked on a question, which reads as neither working nor done.
 */
export const memoryHeld = (card: AgentStanding): boolean => turnInFlight(card) || card.status === `awaiting`;

/**
 * Whether the presses are the reader's to make here: on a home, its person's alone, never another person's a sandbox
 * owner may be reading. A courtesy, like every reach test here: with no email to compare (a loopback session), or no
 * verified starter on the card, it reads as the reader's.
 */
export const startsOver = (card: Pick<MemoryCard, "longLived" | "home" | "startedBy"> | undefined, me: string | undefined): boolean =>
    isLongLived(card) && (card?.home !== true || me === undefined || card.startedBy === undefined || card.startedBy.toLowerCase() === me.toLowerCase());

/** Whether the reader may start a new topic in this conversation, which `/clear` then does instead of opening another. */
export const takesTopics = (card: Pick<MemoryCard, "longLived" | "home" | "startedBy"> | undefined, me: string | undefined): boolean =>
    startsOver(card, me) && supportsRoute(`agents.newTopic`);

// Any press, asked of the sandbox: undefined once done, else why not in the reader's words. A turn holds the
// conversation (the daemon takes its rewind lease for each), or whatever the sandbox said.
const ask = async <T>(call: () => Promise<T>): Promise<string | undefined> => {
    try {
        await call();
        return undefined;
    } catch (error) {
        return error instanceof SandboxHttpError && error.status === 409 ? t(`chat.sessionMemory.busy`) : messageOr(error, t(`chat.sessionMemory.failed`));
    }
};

/** The parts of the conversation the presses touch. */
export type MemoryChat = Pick<Conversation, "conversationId" | "box" | "session"> & { readonly transcript: Pick<Conversation["transcript"], "clearRecord"> };

// The daemon let the old session go; a ref kept here would name it to the next turn as the one to resume.
const letGo = (conversation: MemoryChat, refused: string | undefined): string | undefined => {
    if (refused === undefined) {
        conversation.session.value = undefined;
    }
    return refused;
};

/** Makes the conversation start fresh on its next message; undefined once done, else why not. */
export const startFresh = async (conversation: MemoryChat): Promise<string | undefined> => {
    const at = { context: { at: conversation.box.value } };
    return letGo(
        conversation,
        await ask(() => (byId() ? sandboxRpc.agents.startFresh({ id: conversation.conversationId }, at) : sandboxRpc.agents.startFreshHome(undefined, at))),
    );
};

/** Makes the conversation's next message open a new topic, every message above it kept; undefined once done, else why not. */
export const startTopic = async (conversation: MemoryChat): Promise<string | undefined> =>
    letGo(conversation, await ask(() => sandboxRpc.agents.newTopic({ id: conversation.conversationId }, { context: { at: conversation.box.value } })));

/**
 * Deletes the conversation's history, and empties this window's copy of it (transcriptView.clearRecord): every
 * read after this answers an empty record, which a redraw never takes for one. Undefined once done, else why not.
 */
export const clearHistory = async (conversation: MemoryChat): Promise<string | undefined> => {
    const at = { context: { at: conversation.box.value } };
    const refused = await ask<unknown>(() =>
        byId() ? sandboxRpc.agents.clearHistory({ id: conversation.conversationId }, at) : sandboxRpc.agents.clearHomeHistory(undefined, at),
    );
    if (refused === undefined) {
        await conversation.transcript.clearRecord();
    }
    return refused;
};
