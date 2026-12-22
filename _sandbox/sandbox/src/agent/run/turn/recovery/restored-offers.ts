import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ParkedCard, ParkedCards, RequestOptions } from "../../../../conversations/actor/parked-cards.js";
import { answerersOf } from "../../../../guard/answerers.js";
import { opt } from "../../../../opt.js";

// THE CARDS A TURN WAITED ON, PUT BACK AFTER A RESTART (turn-resume.ts, rehydrateParkedTurn): a plan, a question, a
// permission its runtime asked for, a page. The call that raised each one died with the daemon, so nothing is waiting on
// its answer: the card goes back up under its own id, and the answer is told to a turn of its own, in the words the call
// would have answered with. What a gate asked is a need, which stands through a restart by itself
// (needs/queued/queued-need.ts).

type PageAsk = Extract<ParkedRequest, { kind: "page_ask" }>;
// One card of each kind, as the registry hands it back.
type RestoredCard = { readonly [K in ParkedRequest["kind"]]: ParkedCard<K> }[ParkedRequest["kind"]];

// Who may answer a card and whether a standing yes ever does, read off the card's own frame, so a card put back answers to
// the same rules it went up with: one addressed to somebody only by them (guard/answerers.ts), and a card that asks every
// time (an owner's hard rule, a restart other conversations feel) never by "allow everything in this conversation".
// 2026-10-20: a restored permission card was put back without its `alwaysAsks`, so after a restart a standing yes could
// answer a hard rule's card the live one never let it touch.
// compat(state<1.468.0): the addressed ones, a guard's loosening among them, were parked cards until a gate's ask became a need.
const answeringOf = (request: ParkedRequest, owner: string | undefined): RequestOptions => {
    const mayAnswer = answerersOf(request, owner);
    return mayAnswer !== undefined || (request.kind === "permission" && request.alwaysAsks === true) ? { ...opt("mayAnswer", mayAnswer), alwaysAsks: true } : {};
};

/**
 * Puts any restorable card back under its own id (turn-resume.ts), settling as its live raiser's abort stand-in would
 * when nobody answers. `owner` is the bound owner, undefined on a daemon nobody signs in to.
 */
export const restoreParkedCard = (cards: Pick<ParkedCards, "restore">, request: ParkedRequest, conversationId: string, owner: string | undefined): RestoredCard => {
    const answering = answeringOf(request, owner);
    switch (request.kind) {
        case "plan":
            return cards.restore(request.requestId, "plan", { kind: "plan", requestId: "", approve: false, feedback: "Planning cancelled." }, conversationId, answering);
        case "question":
            return cards.restore(request.requestId, "question", { kind: "question", requestId: "", cancelled: true }, conversationId, answering);
        case "permission":
            return cards.restore(
                request.requestId,
                "permission",
                { kind: "permission", requestId: "", decision: "deny", feedback: "The turn was cancelled before you answered." },
                conversationId,
                answering,
            );
        case "page_ask":
            return cards.restore(request.requestId, "page_ask", { kind: "page_ask", requestId: "", cancelled: true }, conversationId, answering);
    }
};

/** The page's answer as the ask tool hands it over (agent/pages/page-tools.ts). Pure. */
export const pageWords = (request: PageAsk, reply: Extract<AgentReply, { kind: "page_ask" }>): string =>
    reply.cancelled !== true && reply.value !== undefined
        ? `The user answered on the page "${request.page.title}":\n${reply.value}`
        : `The user dismissed the page "${request.page.title}" without answering.`;

type PermissionRequest = Extract<ParkedRequest, { kind: "permission" }>;

// A restored permission card's answer, as the turn it resumes takes it.
export interface PermissionAnswer {
    // What the turn is told; undefined ends it quietly.
    readonly words: string | undefined;
    // Whether the turn's re-made call may use the answer once.
    readonly grant: boolean;
}

/**
 * What a restored permission card's answer tells the turn it resumes (undefined for a bare deny, which ends the turn as a
 * live one does), and whether it is a grant the turn's re-made call may use once. A held child start's card answers the
 * start, which its own record carries on with (agent/subagents/child-restore.ts): told to run the call again, the turn
 * started the child a second time, so it is told the start is under way instead.
 */
export const permissionAnswer = (request: PermissionRequest, reply: Extract<AgentReply, { kind: "permission" }>): PermissionAnswer => {
    if (reply.decision === "deny") {
        // Feedback is a redirection the turn takes.
        const feedback = reply.feedback?.trim() ?? "";
        return { words: feedback === "" ? undefined : feedback, grant: false };
    }
    if (request.child?.move === "spawn") {
        const task = request.child.task === undefined ? "" : ` ("${request.child.task}")`;
        return { words: `The owner allowed the subagent start you asked for${task}: it starts by itself and its report reaches you when it ends. Do not start it again.`, grant: false };
    }
    // A one-shot grant, with no waiting tool call to feed; `always` still carries the don't-ask-again flavour through.
    return { words: `The user allowed ${request.toolName}: run it and continue where the session left off.`, grant: true };
};
