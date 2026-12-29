import type { AgentEvent, AttachFrame } from "@intentic/sandbox-contract/events/agent-events";
import type { SandboxHandlerInput, SandboxHandlerOutput } from "@intentic/sandbox-contract/protocol/procedure-types";
import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { Frames, refuse } from "@intentic/contract-serve";
import { CONTINUE_MOVED_ON } from "@intentic/sandbox-contract/models/board/chat-situation";
import { type AgentSummary, leftOpenForYou, leftOpenInMessage } from "@intentic/sandbox-contract/schemas/agents";
import { offerOf } from "@intentic/sandbox-contract/schemas/chat-state";
import { homeStoryOf } from "../../fixture/home/recording";
import { transcriptFor } from "../../fixture/transcripts";
import type { HomeSandbox } from "../../fixture/home/sandboxes";
import { homeRecording } from "../../mode";
import { createRun, featuredRun, type Run, visitorRun } from "../../turn";
import { followHomeTurn } from "./homeCards";
import { startsRun, withChat } from "../../fixture/chats/chatFacts";
import { settleQuestionDraft } from "./questionDrafts";
import { amendAgent, AWAITING_ID, broadcastRoster, FEATURED_ID, patchAgent, roster } from "./roster";

// The runs a visitor can start, watch, answer and stop: one live Run per conversation, attached as the frame stream
// the real daemon answers with.

const runs = new Map<string, Run>();

// A home conversation has the same id in every sandbox (it is named after its person), so its run is the one sandbox's.
const runKey = (conversationId: string, sandbox: HomeSandbox): string => (isHomeConversationId(conversationId) ? `${sandbox}/${conversationId}` : conversationId);

// A turn that played to its end leaves its card finished, as the daemon's registry does: the chat reads what it offers off
// the card, so a card left running went on offering a Stop over a turn that had answered.
const settled = (conversationId: string, prompt: string): void => {
    amendAgent(conversationId, ({ leftOpen, ...card }) => {
        const sent = leftOpenInMessage(prompt, leftOpen?.items ?? []);
        const items = leftOpen?.items.filter(({ id }) => !sent.has(id)) ?? [];
        const remaining = leftOpen === undefined || items.length === 0 ? undefined : { ...leftOpen, items };
        return {
            ...card,
            status: `idle`,
            activity: undefined,
            updatedAt: Date.now(),
            leftOpen: remaining,
            attention: { ...card.attention, leftOpen: leftOpenForYou(remaining).length > 0 },
        };
    });
};

// What hears a turn: a home conversation's is its sandbox's own home card (homeCards.ts), sent out whenever it moves, and
// any other's is the one card on the board.
const cardWatch = (conversationId: string, sandbox: HomeSandbox, prompt = ``): ((event: AgentEvent) => void) =>
    homeRecording && isHomeConversationId(conversationId)
        ? (event) => {
              if (followHomeTurn(sandbox, event, Date.now())) {
                  broadcastRoster();
              }
          }
        : (event) => {
              if (event.kind === `done`) {
                  settled(conversationId, prompt);
              }
          };

/** The recorded turn a conversation plays, created on first attach so its clock starts when the visitor actually arrives. */
const runFor = (conversationId: string, sandbox: HomeSandbox): Run | undefined => {
    const key = runKey(conversationId, sandbox);
    const existing = runs.get(key);
    if (existing !== undefined) {
        return existing;
    }
    const now = Date.now();
    const story = homeRecording && isHomeConversationId(conversationId) ? homeStoryOf(sandbox) : undefined;
    const run =
        story === undefined
            ? conversationId === FEATURED_ID
                ? featuredRun(conversationId, now, cardWatch(conversationId, sandbox))
                : undefined
            : createRun(conversationId, story.prompt, story.beats, now, cardWatch(conversationId, sandbox));
    if (run !== undefined) {
        runs.set(key, run);
    }
    return run;
};

export const attach = (conversationId: string, sandbox: HomeSandbox): Frames<AttachFrame> => {
    const run = runFor(conversationId, sandbox);
    if (run === undefined) {
        // Nothing is running on this conversation, the same empty stream a real daemon answers with.
        return new Frames((sink) => {
            sink.emit({ kind: `end` });
            sink.close();
            return () => {};
        });
    }
    return new Frames((sink) => {
        run.attach(sink);
        return () => {};
    });
};

// Each card as it stood before the turn now on it, for one called back before anything of it was sent to leave it so.
const before = new Map<string, AgentSummary>();

// What a held turn was asked, read off the record: the newest words a person sent it, else what the card is called.
const heldPrompt = (card: AgentSummary): string =>
    transcriptFor(card.id, `shop`).messages.findLast((row) => row.role === `user`)?.text ?? card.title ?? `Continue.`;

// A Continue carries on only from the turn its press was offered on, as the daemon takes one (agent.routes.ts).
const continued = (card: AgentSummary | undefined, offer: string | undefined): string => {
    const standing = card === undefined ? undefined : offerOf(withChat(card).chat, `continue`);
    return card === undefined || standing === undefined || (offer !== undefined && offer !== standing.id) ? refuse(CONTINUE_MOVED_ON, 409) : heldPrompt(card);
};

type Serving = Pick<SandboxHandlerInput<`agent`, `run`>, "agent" | "harness" | "model" | "account">;

// Who the turn goes on, as its request names them, else as the card's pick does; an account belongs to its provider, so a
// move names another or none.
const servedBy = (request: Serving, card: AgentSummary | undefined): Partial<AgentSummary> => {
    const input: Serving = request.agent === undefined ? (card?.picked ?? request) : request;
    const serving: Partial<AgentSummary> = {};
    if (input.agent !== undefined) {
        serving.provider = input.agent;
        serving.account = input.account ?? (input.agent === card?.provider ? card.account : undefined);
    }
    if (input.harness !== undefined) {
        serving.harness = input.harness;
    }
    if (input.model !== undefined) {
        serving.model = input.model;
    }
    return serving;
};

export const startTurn = (input: SandboxHandlerInput<`agent`, `run`>, sandbox: HomeSandbox = `shop`): { delivered: `started`; run: string } => {
    const conversationId = input.conversationId ?? FEATURED_ID;
    const card = roster.agents.find((agent) => agent.id === conversationId);
    const prompt = input.continues === true ? continued(card, input.offer) : input.prompt;
    const key = runKey(conversationId, sandbox);
    runs.get(key)?.stop();
    startsRun(conversationId);
    const run = visitorRun(conversationId, prompt, Date.now(), cardWatch(conversationId, sandbox, prompt), input.messageId ?? crypto.randomUUID());
    runs.set(key, run);
    if (card !== undefined) {
        before.set(run.id, card);
    }
    // As the daemon derives them (agents-registry summaryOf): a live turn has nothing parked, and a refused land's flag
    // and causes follow the `conflict` status the turn replaces, so they go with it.
    patchAgent(conversationId, {
        status: `running`,
        startedAt: Date.now(),
        updatedAt: Date.now(),
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
        conflictCauses: undefined,
        // The turn that opens a fresh session is the one a fresh start or a cleared history was waiting for.
        freshPending: undefined,
        failureCode: undefined,
        failure: undefined,
        failureOwn: undefined,
        failureRepeats: undefined,
        limitResetsAt: undefined,
        limitHeld: undefined,
        press: undefined,
        // Taken by this turn, or outranked by what it names.
        picked: undefined,
        // Messages booked for later keep their time; a re-run this turn overtakes does not.
        next: card?.next?.kind === `send` || card?.next?.kind === `land` ? card.next : undefined,
        ...servedBy(input, card),
    });
    return { delivered: `started`, run: run.id };
};

// A turn the card holds after a refusal, a failure or a stop: what `resume` and a hand-off choice act on.
const heldCard = (conversationId: string): AgentSummary => {
    const card = roster.agents.find((agent) => agent.id === conversationId) ?? refuse(`No such conversation.`, 404);
    if (card.status === `running`) {
        return refuse(`A turn is already running in this conversation.`, 409);
    }
    if (card.limitHeld !== true && card.status !== `error` && card.status !== `stopped`) {
        return refuse(`Nothing is held in this conversation to run again.`, 404);
    }
    return card;
};

// The same turn again, on whoever the routing names now: the usual answer to a spent allowance.
export const resumeTurn = ({ conversationId, routing }: SandboxHandlerInput<`agent`, `resume`>, sandbox: HomeSandbox = `shop`): SandboxHandlerOutput<`agent`, `resume`> => {
    const card = heldCard(conversationId);
    return { run: startTurn({ ...routing, conversationId, prompt: heldPrompt(card) }, sandbox).run };
};

// How the held turn continues once it is sent again; starts nothing.
export const chooseHandoff = ({ conversationId }: SandboxHandlerInput<`agent`, `chooseHandoff`>): SandboxHandlerOutput<`agent`, `chooseHandoff`> => {
    heldCard(conversationId);
    return { ok: true };
};

// What a large chat's next message starts from: trimmed by itself once its cache is cold or left behind, whole while it is
// warm. One on another machine takes no fresh session, so it has nothing to choose until a trim is coming.
export const nextMessage = ({ conversationId }: SandboxHandlerInput<`agent`, `nextMessage`>): SandboxHandlerOutput<`agent`, `nextMessage`> => {
    const card = roster.agents.find((agent) => agent.id === conversationId);
    const tokens = card?.contextTokens;
    if (card === undefined || tokens === undefined) {
        return {};
    }
    const cold = card.promptCache === undefined || card.promptCache.left === true || card.promptCache.at + card.promptCache.ttlMs < Date.now();
    if (card.runner === undefined ? card.freshPays === undefined : !cold) {
        return {};
    }
    return {
        offer: {
            suggested: cold ? `trim` : `carry`,
            basis: `size`,
            carry: { tokens },
            ...(cold ? { trim: { tokens: Math.round(tokens * 0.46), cleared: 49 } } : {}),
            ...(card.runner === undefined ? { summary: { tokens: 27_000, reads: 96_000 } } : {}),
        },
    };
};

export const reply = (answer: SandboxHandlerInput<`agent`, `reply`>): { ok: true } => {
    settleQuestionDraft(answer.requestId);
    for (const run of runs.values()) {
        run.resolve(answer.requestId, answer);
    }
    // The card that was parked belongs to the agent whose attention flag raised it: answering clears it.
    patchAgent(AWAITING_ID, {
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });
    return { ok: true };
};

/**
 * Calls a turn back while nothing of it was sent (turn-doors.ts calledBack): its card as before it, its words the caller's
 * to queue. Undefined for one that has left, or when `named` is not the run on it.
 */
export const callBack = (conversationId: string, sandbox: HomeSandbox, named?: string): { readonly id: string; readonly text: string } | undefined => {
    const run = runs.get(runKey(conversationId, sandbox));
    if (run === undefined || !run.unsent() || (named !== undefined && run.id !== named)) {
        return undefined;
    }
    run.stop();
    cardWatch(conversationId, sandbox)({ kind: `done` });
    amendAgent(conversationId, (card) => before.get(run.id) ?? card);
    return { id: run.messageId ?? crypto.randomUUID(), text: run.prompt };
};

export const stopTurn = ({ conversationId }: SandboxHandlerInput<`agent`, `stop`>, sandbox: HomeSandbox = `shop`): { stopped: boolean } => {
    const run = runs.get(runKey(conversationId, sandbox));
    run?.stop();
    cardWatch(conversationId, sandbox)({ kind: `done` });
    patchAgent(conversationId, { status: `stopped`, updatedAt: Date.now() });
    return { stopped: run !== undefined };
};
