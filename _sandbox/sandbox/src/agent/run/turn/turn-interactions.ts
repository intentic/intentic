import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import { carriesSecretReference, secretReference } from "@intentic/sandbox-contract/policy/secrets/secret-reference";
import { gateCardOf, needAnswerOf } from "@intentic/sandbox-contract/policy/guardrails/gate-card";
import type { EditorContext } from "@intentic/sandbox-contract/schemas/agent";
import { isNeedId, isOpenNeed, type Need } from "@intentic/sandbox-contract/schemas/needs";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import type { Caller } from "../../../auth/auth.js";
import { ownersAlone } from "../../../guard/answerers.js";
import type { Services } from "../../../composition.js";
import { turnRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { NeedRefusal } from "../../../seams/gates/need-refusal.js";
import { opt } from "../../../opt.js";
import type { Steer } from "../../../seams/turn-starter.js";
import { noteSteered, steerTurn } from "../../checkpoints/agent-steering.js";
import { runnerOfConversation, steerOnRunner } from "./runner-steer.js";
import { attachmentsOf } from "./turn-preflight-input.js";
import { withAttachmentNote } from "../../../sessions/vocabulary/attachment-note.js";

// applyReply and composeSteerText are functions rather than route bodies: a parent sandbox forwards a remote card's answer
// and a person's steer to its runner too (the TurnStarter port), and a second copy would drift between the two paths.

// Folds the open file and any selection into a note so deictic prompts ("fix this") ground without an @-mention.
// Four-backtick fence so a selection containing ``` doesn't break out.
export const editorContextNote = (context: EditorContext): string => {
    if (context.selection === undefined) {
        return `The user has \`${context.file}\` open in the editor: "this file" likely refers to it.`;
    }
    const range = context.startLine !== undefined && context.endLine !== undefined ? ` (lines ${context.startLine}-${context.endLine})` : "";
    return `The user has \`${context.file}\` open in the editor with this text selected${range}: "this" likely refers to it:\n\`\`\`\`\n${context.selection}\n\`\`\`\``;
};

// `missing` (no such card) maps to NOT_FOUND, `refused` (addressed to someone else) to FORBIDDEN with that reason.
export type Applied = "settled" | "missing" | { refused: string };

/** The need a gate's ask is, read off the reply to its card (policy/guardrails/gate-card.ts); undefined for any other card's reply, and for an ask no longer open. */
export const askOf = async (services: Pick<Services, "needs">, requestId: string): Promise<Need | undefined> => {
    const need = isNeedId(requestId) ? await services.needs.get(requestId) : undefined;
    return need !== undefined && isOpenNeed(need) ? need : undefined;
};

// Whether whoever answers could do themselves what an agent asked to do in the editor (needs/queued/queued-need.ts
// `mayAnswer`): the owner or Full access. A daemon nobody signs in to has one person; on any other, a reply with no person
// behind it is a machine credential's.
const operates = ({ auth }: Pick<Services, "auth">, caller: Caller | undefined): boolean =>
    caller === undefined ? auth === undefined : tierAtLeast(caller.tier, "maintainer");

// A gate's ask answered on the card it is drawn as: how every phone, and an editor older than its need, answers one, and
// what a card admits (guard/answerers.ts) that the needs door does not.
const answerAsk = async (services: Pick<Services, "auth" | "needs">, need: Need, reply: AgentReply, caller: Caller | undefined): Promise<Applied> => {
    const card = gateCardOf(need);
    const answer = card === undefined ? undefined : needAnswerOf(card, reply);
    if (answer === undefined) {
        return "missing";
    }
    try {
        await services.needs.answer(need.id, answer, { email: caller?.email, card: true, ...opt("maintainer", operates(services, caller) ? true : undefined) });
        return "settled";
    } catch (error) {
        if (error instanceof NeedRefusal) {
            return error.code === "forbidden" ? { refused: error.message } : "missing";
        }
        throw error;
    }
};

/**
 * A person's answer to a gate's ask raised on this runner, which is a need of its own, drawn where the person is: the
 * parent forwards it with the person it verified, and only with one. This daemon knows no owner, so a card that is the
 * owner's alone is held to the tier the parent vouched for.
 */
export const applyForwardedAsk = async (services: Pick<Services, "auth" | "needs">, reply: AgentReply, caller: Caller | undefined): Promise<Applied> => {
    const need = await askOf(services, reply.requestId);
    if (need === undefined || caller === undefined) {
        return "missing";
    }
    const card = gateCardOf(need);
    const alone = card === undefined ? undefined : ownersAlone(card);
    return alone !== undefined && caller.tier !== "owner" ? { refused: `Only the owner can ${alone}.` } : await answerAsk(services, need, reply, caller);
};

// The conversation whose turn still shows the ask, which dismissing it ends; a turn since, that never drew it, goes on.
const askedIn = (services: Pick<Services, "conversations">, ask: Need | undefined): string | undefined => {
    const phase = ask === undefined ? undefined : services.conversations.state(ask.conversationId)?.phase;
    return phase?.kind === "running" && phase.parked.some((card) => card.requestId === ask?.id) ? ask?.conversationId : undefined;
};

// `caller` is the verified identity, not the body; optional since only a credential release cares who answered.
export const applyReply = async (
    services: Pick<Services, "auth" | "conversations" | "cards" | "needs">,
    reply: AgentReply,
    caller?: Caller,
): Promise<Applied> => {
    const ask = await askOf(services, reply.requestId);
    // A dismissed question ends the turn here, not in the browser: waving away a card the agent couldn't resolve
    // without it just lets it guess. Marked synchronously before resolving so the tool's own continuation can't
    // re-publish the agent as running.
    const dismissed = reply.kind === "question" && reply.cancelled === true ? (askedIn(services, ask) ?? services.cards.conversationOf(reply.requestId)) : undefined;
    if (dismissed !== undefined) {
        services.conversations.send(dismissed, { kind: "stop", ending: "dismissed" });
    }
    const outcome = ask === undefined ? services.cards.resolve(reply, caller) : await answerAsk(services, ask, reply, caller);
    if (outcome !== "settled") {
        return outcome;
    }
    if (dismissed === undefined) {
        return "settled";
    }
    services.conversations.abort(dismissed);
    // Joined like the stop route: the reply must not return while the run still holds the conversation.
    await turnRunOf(services.conversations, dismissed)?.waitUntilFinished();
    return "settled";
};

// What of a question card's answer is a secret written out in full: words to a question that asks for one, which are none
// of its options and no reference already.
const writtenOut = (question: AskQuestion, words: string): boolean =>
    question.secret === true && words.trim() !== "" && !carriesSecretReference(words) && !question.options.some(({ label }) => label === words);

/**
 * An answer to a question that asks for a secret, with each value stored and its reference in its place. An editor that
 * knows such a question stores the value itself and sends the reference; this is for one that does not, and has to come
 * before anything records the reply: a card's answers are kept in the transcript.
 */
export const withSecretsKept = async (
    services: Pick<Services, "conversations" | "secretAnswer">,
    conversationId: string | undefined,
    reply: AgentReply,
): Promise<AgentReply> => {
    if (reply.kind !== "question" || reply.answers === undefined || conversationId === undefined) {
        return reply;
    }
    const card = turnRunOf(services.conversations, conversationId)?.rows.findLast((row) => row.question?.requestId === reply.requestId)?.question;
    const given = reply.answers;
    const stored = new Map<string, string>();
    for (const question of card?.questions ?? []) {
        for (const words of given[question.question] ?? []) {
            if (writtenOut(question, words) && !stored.has(words)) {
                stored.set(words, secretReference(await services.secretAnswer({ conversationId, asked: question.question, value: words })));
            }
        }
    }
    // Under every question that has the same words: one reply typed to a whole card answers them all.
    const answers = Object.fromEntries(Object.entries(given).map(([asked, picks]) => [asked, picks.map((words) => stored.get(words) ?? words)]));
    return { ...reply, answers };
};

interface SteerInput {
    readonly text: string;
    // Whose words these are, a line ahead of them where more than one person writes (context/speaker-note.ts steeredBy).
    readonly by?: string | undefined;
    readonly attachments?: readonly string[] | undefined;
    readonly mentions?: readonly string[] | undefined;
    readonly editorContext?: EditorContext | undefined;
}

// Composed where the steer is delivered, not pre-composed: attachments resolve against the delivering daemon's own
// workspace, since a remote turn's paths differ. An escaping attachment is a refusal (BAD_REQUEST), not a
// sanitisation; a mention read out of the words is dropped instead, since nobody chose it.
type SteerText = { readonly text: string; readonly invalid?: undefined } | { readonly invalid: string; readonly text?: undefined };

export const composeSteerText = async (root: string, input: SteerInput): Promise<SteerText> => {
    const attached = await attachmentsOf(root, input);
    if ("refused" in attached) {
        return { invalid: attached.refused };
    }
    const { paths } = attached;
    const withEditor = [input.by, input.text, ...(input.editorContext !== undefined ? [editorContextNote(input.editorContext)] : [])]
        .filter((part) => part !== undefined && part !== "")
        .join("\n\n");
    return { text: paths.length > 0 ? withAttachmentNote(withEditor, paths) : withEditor };
};

// Words for a turn running in this sandbox, composed against its workspace and handed over with everything the steer
// names, which the row they become carries. The port's steer door and admission both go through here, so neither drops a
// field the other keeps.
// A conversation placed on a runner takes them there, uncomposed (runner-steer.ts), whoever sends them.
export const steerComposed = async (
    services: Pick<Services, "workspace" | "conversations"> & Partial<Pick<Services, "agents" | "runnerHub" | "logger">>,
    conversationId: string,
    steer: Steer,
): Promise<boolean | { readonly invalid: string }> => {
    const runnerId = runnerOfConversation(services, conversationId);
    if (runnerId !== undefined && services.runnerHub !== undefined && services.logger !== undefined) {
        const handed = await steerOnRunner({ runnerHub: services.runnerHub, workspace: services.workspace, logger: services.logger }, runnerId, conversationId, steer);
        if (handed !== true) {
            return "invalid" in handed ? { invalid: handed.invalid } : false;
        }
        if (steer.voice !== "person") {
            noteSteered(services.conversations, conversationId, steer);
        }
        return true;
    }
    const composed = await composeSteerText(services.workspace.root, steer);
    if (composed.invalid !== undefined) {
        return { invalid: composed.invalid };
    }
    return steerTurn(services.conversations, conversationId, {
        text: composed.text,
        voice: steer.voice,
        ...opt("outside", steer.outside),
        ...opt("errand", steer.errand),
    });
};
