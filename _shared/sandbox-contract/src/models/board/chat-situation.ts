import type { AgentStatus } from "../../schemas/agents.js";
import type { AgentNext } from "../../schemas/agent-next.js";
import type { ChatOffer, ChatSituation, ChatState } from "../../schemas/chat-state.js";
import type { TurnEnding } from "../../events/transcript.js";

/* THE ONE RULE FOR WHAT A CHAT SHOWS AND WHICH OF ITS PRESSES WORK (schemas/chat-state.ts says why it is one). Pure over
   facts the sandbox holds, so every combination is checked in one table (chat-situation.test.ts): one situation each, a Stop
   only over a run it can end, a Continue only where the sandbox would take one, and never the two together. */

/** What the sandbox knows of a conversation, as far as its chat shows it. */
export interface ChatFacts {
    // The card's status, read as at rest while finished work lands: a land runs beside how the turn ended, never instead.
    readonly status: AgentStatus;
    // What carries it on with nobody pressing (AgentSummary.next).
    readonly next?: AgentNext | undefined;
    // How the last turn ended, where it stopped short, a turn the sandbox is bringing back included.
    readonly ending?: TurnEnding | undefined;
    // The run a Stop would end, and the request an answer would answer.
    readonly run?: string | undefined;
    readonly asks?: string | undefined;
    // The Continue the sandbox would take, wherever it would take one; judged by the caller, who knows the hold.
    readonly continues?: Omit<ChatOffer, "kind"> | undefined;
}

const situationOf = ({ status, next, ending }: ChatFacts): ChatSituation => {
    switch (status) {
        case "running":
            return "working";
        case "awaiting":
            return "asking";
        case "stopping":
        case "dismissing":
            return "ending";
        case "resuming":
            return "returning";
        case "error":
        case "interrupted":
        case "stopped":
            // A booking answers the ending, whichever it was: the turn's own re-run, a message held for memory, or words
            // the person booked for later.
            return next !== undefined ? "waiting" : ending === undefined ? "blocked" : "stopped";
        // `landing` is a land's lease and never how a turn stands, so a caller hands the status under it.
        case "landing":
        case "idle":
        case "ready":
        case "landed":
        case "conflict":
            return "idle";
    }
};

// A turn a person can still end, or whose question they can still answer.
const STOPS: ReadonlySet<ChatSituation> = new Set(["working", "asking"]);
// Where nothing of the conversation's runs and its last turn is not finished.
const CONTINUES: ReadonlySet<ChatSituation> = new Set(["returning", "waiting", "stopped", "blocked"]);

/** What the chat shows and offers for these facts. */
export const chatStateOf = (facts: ChatFacts): ChatState => {
    const situation = situationOf(facts);
    const offers: ChatOffer[] = [];
    if (situation === "asking" && facts.asks !== undefined) {
        offers.push({ kind: "answer", id: facts.asks });
    }
    if (STOPS.has(situation) && facts.run !== undefined) {
        offers.push({ kind: "stop", id: facts.run });
    }
    if (CONTINUES.has(situation) && facts.continues !== undefined) {
        offers.push({ kind: "continue", ...facts.continues });
    }
    // An ending over a turn that runs, or over finished work, is the turn before it.
    return CONTINUES.has(situation) && facts.ending !== undefined ? { situation, offers, ending: facts.ending } : { situation, offers };
};

/** What a Continue is refused with where the conversation has gone on since it was offered: its sentence is all a refusal carries. */
export const CONTINUE_MOVED_ON = "The conversation has moved on since this Continue was offered, so nothing was started.";

/** Whether a message said now joins or waits behind something, rather than starting a turn at once. */
export const wordsWait = (chat: Pick<ChatState, "situation">): boolean =>
    chat.situation === "working" || chat.situation === "asking" || chat.situation === "ending" || chat.situation === "returning";
