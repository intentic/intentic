import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import { NIGHT_AWAY_MINUTES, type NightAnswer } from "@intentic/sandbox-contract/schemas/night-hours";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { nightSavedWords } from "../../sessions/vocabulary/question-answers.js";
import type { NightAnswers, NightCard } from "../../conversations/actor/parked-cards.js";
import type { GuardrailsService } from "../../guardrails/guardrails-service.js";
import type { SandboxSettingsStore } from "../../settings/settings-store.js";
import { editorQuietMs, peopleAtEditor, subscribePresence } from "../../system/presence.js";
import { type NightClock, nightClock, type NightNow, withNightQuestions } from "./night-hours.js";

/* WHAT A CARD GETS FROM NIGHT HOURS (night-hours.ts says when).

   A question, under `decide`: the option the agent recommends, by the mark the ask tool tells it to give one, else the
   first, which is where it is told to put it. Under `defer`: words telling it the question waits for the morning, as
   the answer to every question on the card, which every runtime hands its agent as it would the owner's own words.
   A plan the agent chose to make: approved under `decide`; under `defer` it waits like the rest of the morning's
   decisions. The answer's `night` mark is what the frozen card and the agent's own reading are drawn from. */

// The ask tool's own convention for the option the agent would choose (ui-server.ts ASK_TOOL_DESCRIPTION, and Claude
// Code's AskUserQuestion it mirrors).
const RECOMMENDED = /\(recommended\)/i;

// What a question with nothing to pick is answered with under `decide`: the agent's own judgement, said as an answer.
export const OWN_JUDGEMENT = "Decide this yourself, as you would recommend it to the owner.";

// The feedback an approved plan carries into the work, as a person's own note on approving would.
const planApproved = ({ until, away }: NightNow): string =>
    `Approved for the owner by night hours: ${away === true ? `nobody has been at the editor for ${String(NIGHT_AWAY_MINUTES)} minutes` : `they are asleep until ${until} and nobody is at the editor`}. Go ahead with the ` +
    "plan, keep each choice in it easy to undo, and say in your final message that it was approved for them, so they can review it when they are back.";

// A reply's mark: how night hours answered, and when the night ends, or that it has no end but somebody's return.
const marked = (outcome: "picked" | "saved" | "approved", { until, away }: NightNow): NightAnswer =>
    away === true ? { outcome, until, away } : { outcome, until };

/** The labels night hours pick for a question: the ones marked recommended, else the first; none for a free-form ask. */
export const recommendedPicks = (question: AskQuestion): string[] => {
    const marked = question.options.filter((option) => RECOMMENDED.test(option.label)).map((option) => option.label);
    const picks = question.multiSelect ? marked : marked.slice(0, 1);
    if (picks.length > 0) {
        return picks;
    }
    const first = question.options[0]?.label;
    return first === undefined ? [] : [first];
};

/** The reply night hours give a card while they are in force; undefined for one they leave for the morning. */
export const nightReply = (requestId: string, card: NightCard, night: NightNow): AgentReply | undefined => {
    if ("plan" in card) {
        return night.questions === "decide"
            ? { kind: "plan", requestId, approve: true, feedback: planApproved(night), night: marked("approved", night) }
            : undefined;
    }
    if (night.questions === "defer") {
        const words = nightSavedWords(night.until, night.away === true);
        return { kind: "question", requestId, answers: Object.fromEntries(card.questions.map((question) => [question.question, [words]])), night: marked("saved", night) };
    }
    const answers = Object.fromEntries(
        card.questions.map((question) => {
            const picks = recommendedPicks(question);
            return [question.question, picks.length > 0 ? picks : [OWN_JUDGEMENT]];
        }),
    );
    return { kind: "question", requestId, answers, night: marked("picked", night) };
};

/** The card registry's night answers, read off the clock at each ask; a card still waiting is asked again on each change. */
const nightAnswers = (clock: NightClock): NightAnswers => ({
    answer: (requestId, card) => {
        const night = clock.now();
        return night === undefined ? undefined : nightReply(requestId, card, night);
    },
    onChange: clock.onChange,
});

// Every change in who is at the editor after the subscription, not the snapshot it opens with: that is the state the
// card was just asked under.
const presenceChanges = (listener: () => void): (() => void) => {
    let opened = false;
    const stop = subscribePresence(() => {
        if (opened) {
            listener();
        }
    });
    opened = true;
    return stop;
};

interface NightSources {
    readonly sandboxSettings: Pick<SandboxSettingsStore, "get" | "onSet">;
    readonly guardrails: Pick<GuardrailsService, "resolve" | "onSet">;
}

/** The sandbox's own: its settings' night hours and its guardrails, read as they are saved, and presence's people at the editor. */
export const sandboxNightAnswers = (whole: () => NightSources): NightAnswers =>
    nightAnswers(
        nightClock({
            read: async () => {
                const { sandboxSettings, guardrails } = whole();
                const [settings, decision] = await Promise.all([sandboxSettings.get(), guardrails.resolve("agents.nightQuestions")]);
                return withNightQuestions(settings, decision.rule);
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
            atEditor: peopleAtEditor,
            quietMs: editorQuietMs,
            onPresence: presenceChanges,
        }),
    );
