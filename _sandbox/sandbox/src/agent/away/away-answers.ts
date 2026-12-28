import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { type NightAnswer, NO_END } from "@intentic/sandbox-contract/schemas/when-away";
import { awayBecause, awaySavedWords } from "../../sessions/vocabulary/question-answers.js";
import type { AwayAnswers, AwayCard } from "../../conversations/actor/parked-cards.js";
import type { GuardrailsService } from "../../guardrails/guardrails-service.js";
import type { SandboxSettingsStore } from "../../settings/settings-store.js";
import { editorVisits } from "../../system/presence.js";
import { awayEditorPresence } from "../../runners/parent-editor-presence.js";
import type { RunnersSlice } from "../../runners/runners-slice.js";
import { type AwayClock, awayClock, type AwayNow, withAwayQuestions } from "./away.js";

/* WHAT A CARD GETS WHILE THE OWNER IS AWAY (away.ts says when).

   A question, under `decide`: the option the agent recommends, by the mark the ask tool tells it to give one, else the
   first, which is where it is told to put it. Under `defer`: words telling it the question waits for the owner, as the
   answer to every question on the card, which every runtime hands its agent as it would the owner's own words. A plan the
   agent chose to make: approved under `decide`; under `defer` it waits like the rest of the owner's decisions. The
   answer's `night` mark is what the frozen card and the agent's own reading are drawn from. */

// The ask tool's own convention for the option the agent would choose (ui-server.ts ASK_TOOL_DESCRIPTION, and Claude
// Code's AskUserQuestion it mirrors).
const RECOMMENDED = /\(recommended\)/i;

// What a question with nothing to pick is answered with under `decide`: the agent's own judgement, said as an answer.
export const OWN_JUDGEMENT = "Decide this yourself, as you would recommend it to the owner.";

// A reply's mark: how it was answered, and why the owner counted as away.
const marked = (outcome: NightAnswer["outcome"], { minutes }: AwayNow): NightAnswer => ({
    outcome,
    until: NO_END,
    away: true,
    ...(minutes === undefined ? { left: true } : { minutes }),
});

// The feedback an approved plan carries into the work, as a person's own note on approving would.
const planApproved = (mark: NightAnswer): string =>
    `Approved for the owner while they are away: ${awayBecause(mark)}. Go ahead with the ` +
    "plan, keep each choice in it easy to undo, and say in your final message that it was approved for them, so they can review it when they are back.";

/** The labels picked for a question nobody is there to answer: the ones marked recommended, else the first; none for a free-form ask. */
export const recommendedPicks = (question: AskQuestion): string[] => {
    const recommended = question.options.filter((option) => RECOMMENDED.test(option.label)).map((option) => option.label);
    const picks = question.multiSelect ? recommended : recommended.slice(0, 1);
    if (picks.length > 0) {
        return picks;
    }
    const first = question.options[0]?.label;
    return first === undefined ? [] : [first];
};

/** The reply a card gets while the owner is away; undefined for one left for them. */
export const awayReply = (requestId: string, card: AwayCard, away: AwayNow): AgentReply | undefined => {
    if ("plan" in card) {
        const night = marked("approved", away);
        return away.questions === "decide" ? { kind: "plan", requestId, approve: true, feedback: planApproved(night), night } : undefined;
    }
    if (away.questions === "defer") {
        const night = marked("saved", away);
        const words = awaySavedWords(night);
        return { kind: "question", requestId, answers: Object.fromEntries(card.questions.map((question) => [question.question, [words]])), night };
    }
    const answers = Object.fromEntries(
        card.questions.map((question) => {
            const picks = recommendedPicks(question);
            return [question.question, picks.length > 0 ? picks : [OWN_JUDGEMENT]];
        }),
    );
    return { kind: "question", requestId, answers, night: marked("picked", away) };
};

/** The card registry's answers for an owner who is away, read off the clock at each ask; a card still waiting is asked again on each change. */
const awayAnswers = (clock: AwayClock): AwayAnswers => ({
    answer: (requestId, card) => {
        const away = clock.now();
        return away === undefined ? undefined : awayReply(requestId, card, away);
    },
    onChange: clock.onChange,
});

interface AwaySources extends Pick<RunnersSlice, "runnerParent" | "parentPresence"> {
    readonly sandboxSettings: Pick<SandboxSettingsStore, "get" | "onSet">;
    readonly guardrails: Pick<GuardrailsService, "resolve" | "onSet">;
}

/** The sandbox's own settings and guardrails, and its parent's editor presence when this daemon is a runner. */
export const sandboxAwayAnswers = (whole: () => AwaySources): AwayAnswers => {
    // Runner mode is entered after composition; neither the parent nor its presence may be read while services are built.
    const presence = () => awayEditorPresence(whole());
    return awayAnswers(
        awayClock({
            read: async () => {
                const { sandboxSettings, guardrails } = whole();
                const [settings, decision] = await Promise.all([sandboxSettings.get(), guardrails.resolve("agents.nightQuestions")]);
                return withAwayQuestions(settings, decision.rule);
            },
            // A write to either changes what the next card gets.
            onSet: (listener) => {
                const stops = [whole().sandboxSettings.onSet(listener), whole().guardrails.onSet(listener)];
                return () => {
                    for (const stop of stops) {
                        stop();
                    }
                };
            },
            atEditor: () => presence().atEditor(),
            quietMs: () => presence().quietMs(),
            onPresence: (listener) => {
                // Runner mode is entered after composition. Listen to both so a card opened during boot follows the parent
                // as soon as its first report arrives; a parent presence store never publishes on the parent itself.
                const stops = [editorVisits(listener), whole().parentPresence.visits(listener)];
                return () => {
                    for (const stop of stops) {
                        stop();
                    }
                };
            },
        }),
    );
};
