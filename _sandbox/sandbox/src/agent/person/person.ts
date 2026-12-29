import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AskQuestion, ProgramAsk, RequestDocument } from "@intentic/sandbox-contract/events/requests";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ParkedCards } from "../../conversations/actor/parked-cards.js";
import { opt } from "../../opt.js";
import type { AgentRequest, TurnHooks } from "../providers/agent-request.js";

/* THE PERSON A RUNNING TURN ASKS, the same on every runtime: `ask` puts questions on a card, `approve` puts one tool call
   of a `default`-mode turn on the per-tool card. A loop translates its own protocol to and from these two and nothing
   else. What a card owes everybody is here: the conversation it is raised on, the frame that draws it and the one that
   freezes it as it was answered, the loop's watchdog held while a person thinks, an owner who is away answered for, an
   approval given before a restart, "don't ask again", and the words a no reaches the model in. 2026-12-21: each loop
   raised its own cards, and each had some of these: Muse and Codex dropped what the person wrote beside a no, an ACP
   agent's and a Pi extension's questions waited however long the owner was gone, OpenCode and ACP asked again after a restart for a call
   already allowed. */

// What of the running turn its cards read.
export interface PersonTurn {
    readonly cards: Pick<ParkedCards, "create">;
    readonly conversationId?: string | undefined;
    // Settles whatever is still open: the turn's own cancel, or the end of the loop that would read the answer.
    readonly signal: AbortSignal;
    readonly restoredGrant?: TurnHooks["restoredGrant"] | undefined;
    readonly toolGrants?: TurnHooks["toolGrants"] | undefined;
    // Says words into the conversation, for a call answered on a protocol with no room for them (CallAsk.wordless).
    readonly tell?: TurnHooks["tell"] | undefined;
    // The runtime keeps a "don't ask again" itself (Claude Code's session rules, an ACP agent's own always where no rule is
    // watching it), so a call it still asks about after one is put to the person.
    readonly keepsAlways?: boolean;
}

// Where one ask goes.
export interface AskVia {
    // The turn's stream, in order with the loop's own events.
    readonly push: (event: AgentEvent) => void;
    // The loop's watchdog hold, taken while the card is open: a turn waiting on a person is not a silent one.
    readonly hold?: () => () => void;
}

export interface QuestionsAsk {
    readonly questions: readonly AskQuestion[];
    // Only a yes is asked for ("run this?"), so it waits for a person: what answers for an owner who is away answers what an agent wants to know,
    // never what it wants to be allowed.
    readonly consent?: boolean;
    // Drawn beside the questions, for one that is about it.
    readonly document?: RequestDocument | undefined;
    // Takes the card down before the turn ends (a dialog that gives up by itself).
    readonly signal?: AbortSignal | undefined;
}

export type QuestionsReply = Extract<AgentReply, { kind: "question" }>;

// `key` is listed for the owner under Access ("May use … without asking"), so it reads as words too.
export interface LastingYes {
    readonly key: string;
    readonly label: string;
}

// One tool call as its card shows it.
export interface CallAsk {
    // What the card files under, what "don't ask again" remembers where `lasting` says nothing else, and what a restored
    // approval was given to.
    readonly toolName: string;
    readonly displayName?: string | undefined;
    readonly title?: string | undefined;
    readonly description?: string | undefined;
    readonly reason?: string | undefined;
    readonly path?: string | undefined;
    // What would run, clipped to what a card shows.
    readonly program?: { readonly text: string; readonly language: ProgramAsk["language"] } | undefined;
    // What "don't ask again" covers, where the tool's name says more or less than the person means by it: what is kept, and
    // looked for on every later call, and the words the button names it with. Absent, the tool by its name.
    readonly lasting?: LastingYes | undefined;
    // The runtime can only be told yes this once, so the card offers no "don't ask again".
    readonly once?: boolean;
    // The runtime's answer is a yes or a no with no room for words, so what the person wrote beside a no is said into the
    // conversation instead.
    readonly wordless?: boolean;
}

// `always` is the person's "don't ask again", kept for the conversation here unless the runtime keeps it (PersonTurn.keepsAlways).
export type Approval = { readonly allow: true; readonly always: boolean } | { readonly allow: false; readonly reason: string };

export interface Person {
    readonly ask: (ask: QuestionsAsk, via: AskVia) => Promise<QuestionsReply>;
    readonly approve: (ask: CallAsk, via: AskVia) => Promise<Approval>;
}

// Why the card is up, on a runtime that gives no reason of its own.
export const EACH_CALL = "You asked to approve each call in this conversation.";

// The answer to a card whose turn went away first, as a card restored after a restart settles too (restored-offers.ts).
const CANCELLED = "The turn was cancelled before you answered.";

// How much of a program the card shows; the command gate's own card clips the same way, with its spans.
const SHOWN_PROGRAM = 2_000;

const programOf = ({ text, language }: NonNullable<CallAsk["program"]>): ProgramAsk => ({
    text: text.slice(0, SHOWN_PROGRAM),
    language,
    truncated: text.length > SHOWN_PROGRAM,
    spans: [],
});

const permissionFrame = (requestId: string, ask: CallAsk): Extract<AgentEvent, { kind: "permission" }> => ({
    kind: "permission",
    requestId,
    toolName: ask.toolName,
    ...opt("title", ask.title),
    ...opt("displayName", ask.displayName),
    ...opt("description", ask.description),
    ...opt("reason", ask.reason),
    ...opt("path", ask.path),
    ...opt("program", ask.program === undefined ? undefined : programOf(ask.program)),
    ...opt("alwaysLabel", ask.once === true ? undefined : `Don't ask again for ${ask.lasting?.label ?? ask.displayName ?? ask.toolName}`),
});

// What the person wrote redirects the agent and the turn goes on; a bare no stops it.
const declined = (toolName: string, note: string | undefined): string =>
    note ?? `The user declined ${toolName} and stopped the turn. STOP what you are doing and wait for them to say how to proceed.`;

/** The turn's person, for as long as its loop runs. A "don't ask again" is the conversation's, among its grants; a turn of no
 *  conversation has nowhere to keep one, so there it holds until the loop ends, across the phases of a plan. */
export const personOf = (turn: PersonTurn): Person => {
    const always = new Set<string>();
    // Raises a card and waits: drawn, answered, and frozen as it was answered before anything the agent does next, so a
    // replayed transcript shows the same.
    const raised = async <K extends "question" | "permission">(
        card: ReturnType<typeof turn.cards.create<K>>,
        frame: AgentEvent,
        { push, hold }: AskVia,
        until: AbortSignal | undefined,
    ) => {
        push(frame);
        const release = hold?.();
        try {
            const settled = await card.wait(until === undefined ? turn.signal : AbortSignal.any([turn.signal, until]));
            push(settled.resolved);
            return settled;
        } finally {
            release?.();
        }
    };
    return {
        ask: async ({ questions, consent, document, signal }, via) => {
            const asked = [...questions];
            const card = turn.cards.create(
                "question",
                { kind: "question", requestId: "", cancelled: true },
                turn.conversationId,
                consent === true ? {} : { away: { questions: asked } },
            );
            return (await raised(card, { kind: "question", requestId: card.id, questions: asked, ...opt("document", document) }, via, signal)).reply;
        },
        approve: async (ask, via) => {
            const { toolName } = ask;
            const kept = ask.lasting?.key ?? toolName;
            const allowed = async (lasting: boolean, by?: string): Promise<Approval> => {
                if (lasting && turn.keepsAlways !== true) {
                    if (turn.toolGrants === undefined) {
                        always.add(kept);
                    } else {
                        await turn.toolGrants.allow(kept, by);
                    }
                }
                return { allow: true, always: lasting };
            };
            // The kept grant speaks for the conversation, so one taken back asks again at the next call.
            if (turn.toolGrants === undefined ? always.has(kept) : await turn.toolGrants.allowed(kept)) {
                return { allow: true, always: true };
            }
            // A card answered before a restart, taken by the resumed turn's asking again so it does not ask twice.
            const restored = turn.restoredGrant?.(toolName)?.always;
            if (restored !== undefined) {
                return allowed(restored);
            }
            const card = turn.cards.create("permission", { kind: "permission", requestId: "", decision: "deny", feedback: CANCELLED }, turn.conversationId);
            const { reply, resolved, caller } = await raised(card, permissionFrame(card.id, ask), via, undefined);
            if (reply.decision !== "deny") {
                // "Allow everything" is the conversation's, kept by the registry, which draws and answers each later card.
                return allowed(reply.decision === "always", caller?.email);
            }
            const words = reply.feedback?.trim();
            const note = words === "" ? undefined : words;
            // Only what a person wrote is worth saying on its own; the stand-in for a turn that went away is nobody's.
            if (ask.wordless === true && note !== undefined && resolved.reply !== undefined) {
                await turn.tell?.(`The user declined ${ask.displayName ?? toolName} and said:\n\n${note}`);
            }
            return { allow: false, reason: declined(toolName, note) };
        },
    };
};

/** The person of a runtime's turn, read off its request; `signal` where the loop's own end comes sooner than the turn's. */
export const personOfTurn = (
    { spec, hooks, signal }: Pick<AgentRequest, "spec" | "hooks" | "signal">,
    own: Partial<Pick<PersonTurn, "signal" | "keepsAlways">> = {},
): Person =>
    personOf({ cards: hooks.cards, conversationId: spec.conversationId, signal, restoredGrant: hooks.restoredGrant, toolGrants: hooks.toolGrants, tell: hooks.tell, ...own });
