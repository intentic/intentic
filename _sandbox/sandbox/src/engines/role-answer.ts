import type { DecisionAnswers, DecisionRequest } from "./decision.js";
import { isDeclinedAnswer, isFailureSentence, isSelfIdentityAnswer, withoutToolCallStandIns } from "./failure-sentences.js";

// Shared contract for helper replies (titles, commit subjects, permission-card text, verdicts): askRoleModel
// returns a usable value or nothing, never an unchecked reply.

// An unusable answer is not a dead rung: it is sampling noise rather than a lasting condition, so unlike a refusal it
// is never remembered.
export class UnusableAnswerError extends Error {}

// What one helper asks for: `read` unwraps a reply into a value, `unusable` returns a reason shown to the user, or
// undefined when the value is fine.
export interface RoleAnswer<T> {
    // Noun phrase for use inside a sentence, e.g. `a session title`.
    readonly what: string;
    readonly read: (reply: string) => T;
    readonly unusable: (value: T) => string | undefined;
}

// The same ask as typed questions, for a job whose answer is one of a fixed list: what a decision model is put, where the
// setup reaches one. `read` throws UnusableAnswerError for an answer the job will not act on (not sure enough, or one only
// a model that writes text may give), and the walk goes on to the next model.
export interface RoleDecision<T> {
    readonly request: DecisionRequest;
    // The most a decision model may take where another model is left to ask, for a job somebody waits on: a slow one must
    // not spend the deadline the next needs. Absent waits as long as the job does.
    readonly patienceMs?: number;
    // Set by a job nobody waits on: a model of this sandbox's that was asleep is waited for, within `patienceMs`, where any
    // other job goes on to the next model while it starts.
    readonly waitsForLoad?: true;
    readonly read: (answers: DecisionAnswers) => T;
}

// A prompt paired with the answer contract it must satisfy.
export interface RoleAsk<T> {
    // A fixed prompt, or one built to the room the rung being asked actually has (role-model.ts walks the chain and
    // each rung can declare a different window). `room` is in characters and is Infinity where the window is unknown,
    // so an ask that does not care can ignore it and an ask carrying something clippable — a diff, a report — can
    // spend what is there instead of a constant chosen against a 200k window.
    readonly prompt: string | ((room: number) => string);
    readonly answer: RoleAnswer<T>;
    // How long each model may take to write the whole answer, for one longer than a line (sealed-request.ts `budgetMs`).
    readonly budgetMs?: number;
    // Absent on an ask no decision model may answer, whose setup's decision models are then stepped over.
    readonly decision?: RoleDecision<T> | undefined;
}

// Checks one rung's raw reply for a failure sentence first, then runs it through the answer contract: a plain Error is
// a refusal, UnusableAnswerError is a bad answer.
export const readRoleAnswer = <T>(answer: RoleAnswer<T>, reply: string): T => {
    if (isFailureSentence(reply.trim())) {
        throw new Error(reply.trim());
    }
    const prose = withoutToolCallStandIns(reply);
    if (prose === ``) {
        // Distinguishes an empty reply from one that only called a tool, for the error message.
        throw new UnusableAnswerError(reply.trim() === `` ? `answered with nothing` : `wrote a tool call instead of ${answer.what}`);
    }
    const value = answer.read(prose);
    const reason = answer.unusable(value);
    if (reason !== undefined) {
        throw new UnusableAnswerError(reason);
    }
    return value;
};

// Usability test shared by phrase/sentence helpers: empty, a failure sentence, a declined or self-identity answer, or
// over maxWords are all unusable.
export const sentenceReason = (what: string, value: string, maxWords: number): string | undefined => {
    const clean = value.trim();
    if (clean === ``) {
        return `wrote nothing that reads as ${what}`;
    }
    if (isFailureSentence(clean)) {
        return clean;
    }
    if (isDeclinedAnswer(clean) || isSelfIdentityAnswer(clean)) {
        return `answered the asker instead of writing ${what}`;
    }
    const words = clean.split(/\s+/u).length;
    return words > maxWords ? `wrote ${words} words where ${what} takes at most ${maxWords}` : undefined;
};

// Contract for a helper whose answer is exactly the string it asked for: an unwrapper plus the word ceiling it must
// read under.
export const sentenceAnswer = (what: string, read: (reply: string) => string, maxWords: number): RoleAnswer<string> => ({
    what,
    read,
    unusable: (value) => sentenceReason(what, value, maxWords),
});
