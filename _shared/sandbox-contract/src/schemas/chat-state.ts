import { z } from "zod";
import { type TurnEnding, TurnEndingSchema } from "../events/transcript.js";
import { AgentPickSchema } from "./agent-pick.js";

/* WHAT A CHAT SHOWS, AND WHICH PRESSES WORK, AS THE SANDBOX DECIDES IT (AgentSummary.chat; the rule is
   models/board/chat-situation.ts). One situation, the presses the sandbox would take right now, and how the last turn ended where
   one of them goes on from it. Every window draws this rather than working it out: until 2026-12-23 each kept its own
   copy of how the last turn ended, built from the live failure it happened to watch, and patched it from the card and
   the record. Of 131 chat fixes in the four months before, 31 were two such copies disagreeing (a chat offering "Continue"
   beside a card in Finished, a strip counting down to a reset the sandbox had already moved past). */

/**
 * - `idle`: nothing runs and nothing is owed; a message starts a turn.
 * - `working`: a turn runs; a message joins it or waits behind it.
 * - `asking`: a turn waits on a person's answer.
 * - `ending`: a person ended the turn and it is unwinding.
 * - `returning`: the sandbox is bringing the turn back by itself; a message waits behind it.
 * - `waiting`: the turn stopped short and goes on by itself later (a reset, a booking, memory); a message goes at once.
 * - `stopped`: the turn stopped short and goes on when somebody presses.
 * - `blocked`: the turn failed on something to put right first.
 */
export const CHAT_SITUATIONS = ["idle", "working", "asking", "ending", "returning", "waiting", "stopped", "blocked"] as const;
export type ChatSituation = (typeof CHAT_SITUATIONS)[number];

/** What a press does: end the run, answer what it asks, or carry the conversation on from where its last turn left it. */
export const CHAT_OFFER_KINDS = ["stop", "answer", "continue"] as const;
export type ChatOfferKind = (typeof CHAT_OFFER_KINDS)[number];

// Named, never inferred, as the card's `press` is (agent-press.ts), so the types of every route that carries a card stay
// short enough for the declaration emitter.
export interface ChatOffer {
    readonly kind: ChatOfferKind;
    readonly id: string;
    readonly restsUntil?: number | undefined;
}
export interface ChatState {
    readonly situation: ChatSituation;
    readonly offers: readonly ChatOffer[];
    readonly ending?: TurnEnding | undefined;
}

const ChatOfferMembers = z.object({
    kind: z.enum(CHAT_OFFER_KINDS).describe("What the press does: `stop` ends the run, `answer` answers what the turn asks, `continue` carries the conversation on."),
    id: z
        .string()
        .describe(
            "What the press names, so one made on an older picture of the chat does nothing: the run a stop ends, the request an answer answers, and for `continue` the turn it goes on from (`offer` on `agent.run`).",
        ),
    restsUntil: z
        .number()
        .optional()
        .describe("Until when pressing again would only be refused the same way, in milliseconds: a spent allowance has just refused this turn before it ran. The press still goes through."),
});
export const ChatStateSchema: z.ZodType<ChatState> = z.object({
    situation: z.enum(CHAT_SITUATIONS).describe(
        "`idle` nothing runs; `working` a turn runs; `asking` it waits on a person's answer; `ending` a person ended it and it is unwinding; `returning` the sandbox is bringing it back by itself; `waiting` it stopped short and goes on by itself later; `stopped` it stopped short and goes on when somebody presses; `blocked` it failed on something to put right first.",
    ),
    offers: z.array(ChatOfferMembers).describe("The presses the sandbox takes now. Never a stop beside a continue."),
    ending: TurnEndingSchema.optional().describe("How the last turn ended, where it stopped short: what a Continue goes on from, and when it goes by itself."),
});

/** The press of this kind the chat offers now; undefined where it offers none. */
export const offerOf = (chat: Pick<ChatState, "offers"> | undefined, kind: ChatOfferKind): ChatOffer | undefined => chat?.offers.find((offer) => offer.kind === kind);

/** What a conversation's card says of its chat (AgentSummary): how it stands, and what its next turn was picked to run on. */
export const chatCardFields = {
    // The ending `press` states included. (Added 2026-12-23)
    chat: ChatStateSchema.optional().describe(
        "What its chat shows now: one situation, the presses the sandbox takes, and how the last turn ended where one goes on from it. Absent only from a sandbox older than it.",
    ),
    // Beside what its last turn ran with and never over it: the two differ from a pick until the turn that takes it.
    // (Added 2026-12-23)
    picked: AgentPickSchema.optional().describe(
        "What a person picked for its next turn (`agent.pick`), from the pick until a turn begins. Absent when nothing is picked: its next turn runs on what its last one did.",
    ),
};
