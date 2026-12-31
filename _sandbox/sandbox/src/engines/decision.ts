import type { RoleAnswer } from "./role-answer.js";
import { UnusableAnswerError } from "./role-answer.js";

// A decision: something to judge, and questions whose every possible answer is written out beforehand. Written once by the
// job that needs it, and answered by whichever model its setup reaches: a decision model reads it as it stands
// (endpoints/systemone.ts), a model that writes text is asked the same thing in words (decisionPrompt).

export interface DecisionQuestion {
    readonly instructions: string;
    /** An absent, invalid or unscored choice here leaves the main decision usable. */
    readonly optional?: true;
    // Each allowed answer, with what it means where its name does not say.
    readonly options: Readonly<Record<string, string | null>>;
}

export interface DecisionRequest {
    readonly state: string;
    readonly questions: Readonly<Record<string, DecisionQuestion>>;
}

export interface DecisionAnswer {
    readonly choice: string;
    // How likely the model finds it, 0 to 1.
    readonly probability: number;
}
export type DecisionAnswers = Readonly<Record<string, DecisionAnswer>>;

// Below this an answer is a guess and the setup's next model is asked. Measured on the two models this sandbox offers
// (models/endpoints/local-decision-models.ts, 2026-12-22): d1 2B got every one of its 65 answers at or above it
// right, and both its mistakes sat under it.
export const SURE_ENOUGH = 0.6;

/** The answer to one question, where the model is sure enough of it; a throw the walk steps over where it is not. */
export const sureChoice = (answers: DecisionAnswers, question: string): string => {
    const answer = answers[question];
    if (answer === undefined) {
        throw new UnusableAnswerError(`gave no answer to "${question}"`);
    }
    if (answer.probability < SURE_ENOUGH) {
        throw new UnusableAnswerError(`was ${Math.round(answer.probability * 100)}% sure of "${answer.choice}", too little to act on`);
    }
    return answer.choice;
};

/** A one-question decision, as a model that writes text is asked it. */
export const decisionPrompt = (state: string, question: DecisionQuestion): string => {
    const names = Object.keys(question.options).map((name) => name.toUpperCase());
    return [
        question.instructions,
        ``,
        ...Object.entries(question.options).map(([name, meaning]) => (meaning === null ? name.toUpperCase() : `${name.toUpperCase()}: ${meaning}`)),
        ``,
        state,
        ``,
        `Answer with one word: ${names.slice(0, -1).join(`, `)} or ${names.at(-1) ?? ``}.`,
    ].join(`\n`);
};

/** What such a model's reply is read as: the option it opens with, which is the whole of what it was asked for. */
export const decisionReply = (question: DecisionQuestion): RoleAnswer<string | undefined> => {
    const names = Object.keys(question.options);
    const wanted = names.map((name) => name.toUpperCase()).join(` or `);
    return {
        what: `a ${wanted} verdict`,
        read: (reply) => {
            const word = /^\W*([\p{L}\p{N}_-]+)/u.exec(reply.trim())?.[1]?.toLowerCase();
            return names.find((name) => name.toLowerCase() === word);
        },
        unusable: (name) => (name === undefined ? `did not open with ${wanted}` : undefined),
    };
};
