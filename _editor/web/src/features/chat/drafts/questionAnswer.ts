import { sandboxShallowRef } from "@intentic/extension-api";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import type { QuestionDraft } from "@intentic/sandbox-contract/schemas/composer-drafts";
import { ref, shallowReactive, shallowRef } from "vue";
import { FILES_ONLY_ANSWER, type QuestionPicks } from "../../../models/conversations/session/cardReplies";
import { supportsRouteAt } from "../../../client/sandbox/useDaemonRoutes";
import { uuid } from "../../../lib/uuid";
import { forgetAutosave } from "../../../workbench/autosave/autosave";
import { sameDraft } from "../../../workbench/autosave/rebase";
import { clearQuestionDraft, forgetQuestionFiles, OTHER_LABEL, questionFiles, readQuestionDraft } from "./questionDraft";

const empty = (): QuestionDraft => ({ selections: {}, otherTexts: {} });
const address = (id: string, at: string | undefined): string => (at === undefined ? id : `${at}/${id}`);

// A drawing borrows these refs. A second drawing and uploads finishing after the last drawing both edit the same answer.
const createAnswer = (id: string, questions: readonly AskQuestion[], at: string | undefined, shared: boolean) => {
    const key = address(id, at);
    const files = questions.map((_, index) => questionFiles(key, index));
    const selections = shallowRef<QuestionDraft["selections"]>({});
    const otherTexts = shallowRef<QuestionDraft["otherTexts"]>({});
    // Values given as secrets in place of words, held on this page alone: no draft carries one, this browser's or the daemon's.
    const secrets = shallowRef<Readonly<Record<number, string>>>(Object.fromEntries(questions.flatMap(({ secret }, index) => (secret === true ? [[index, ``]] : []))));
    const snapshot = (): QuestionDraft => {
        const otherFiles = Object.fromEntries(
            files.flatMap((row, index) => {
                const done = row.value.filter((file) => file.status === `done`).map(({ name, path }) => ({ name, path }));
                return done.length === 0 ? [] : [[index, done]];
            }),
        );
        const draft: QuestionDraft = { selections: selections.value, otherTexts: otherTexts.value };
        if (Object.keys(otherFiles).length > 0) {
            draft.otherFiles = otherFiles;
        }
        return draft;
    };
    const show = (draft: QuestionDraft): void => {
        if (sameDraft(snapshot(), draft)) {
            return;
        }
        selections.value = draft.selections;
        otherTexts.value = draft.otherTexts;
        files.forEach((row, index) => {
            const done = (draft.otherFiles?.[index] ?? []).map(
                ({ name, path }) => row.value.find((file) => file.path === path) ?? { id: uuid(), name, path, status: `done` as const, progress: 1 },
            );
            row.value = [...row.value.filter((file) => file.status !== `done`), ...done];
        });
    };
    const base = shared ? empty() : readQuestionDraft(key, questions);
    if (!shared) {
        show(base);
    }
    return {
        id,
        at,
        key,
        questions,
        shared,
        selections,
        otherTexts,
        secrets,
        files,
        snapshot,
        show,
        readers: ref(0),
        checked: -1,
        writing: false,
        revision: 0,
        base,
        queued: base,
    };
};

export type QuestionAnswer = ReturnType<typeof createAnswer>;
export const answers = sandboxShallowRef(() => shallowReactive(new Map<string, QuestionAnswer>()));

export const openQuestion = (id: string, questions: readonly AskQuestion[], at: string | undefined, sandboxId: string | undefined): QuestionAnswer => {
    const key = address(id, at);
    const shared = (at ?? sandboxId) !== undefined && supportsRouteAt(at, `agent.questionDraft`);
    const held = answers.value.get(key) ?? createAnswer(id, questions, at, shared);
    held.readers.value += 1;
    answers.value.set(key, held);
    return held;
};

/** Whether question `index` is answered in the reader's own words: Other is picked, or there is nothing to pick from. */
export const inOwnWords = ({ questions, selections }: QuestionAnswer, index: number): boolean =>
    questions[index]?.options.length === 0 || (selections.value[index] ?? []).includes(OTHER_LABEL);

/** What question `index` is answered with so far: its picks, Other's words in its place, and the files of those that are up. */
export const answeredWith = (answer: QuestionAnswer, index: number): { readonly picks: string[]; readonly files: string[] } => {
    const labels = (answer.selections.value[index] ?? []).filter((label) => label !== OTHER_LABEL);
    if (!inOwnWords(answer, index)) {
        return { picks: labels, files: [] };
    }
    const files = (answer.files[index]?.value ?? []).filter(({ status }) => status === `done`).map(({ path }) => path);
    const typed = (answer.otherTexts.value[index] ?? ``).trim();
    return { picks: [...labels, ...(typed.length > 0 ? [typed] : files.length > 0 ? [FILES_ONLY_ANSWER] : [])], files };
};

/** Everything a card's questions are answered with so far, as its answer says it. */
export const picksOf = (answer: QuestionAnswer): QuestionPicks => {
    const given = answer.questions.map(({ question }, index) => ({ question, ...answeredWith(answer, index) }));
    const attached = given.filter(({ files }) => files.length > 0);
    return {
        answers: Object.fromEntries(given.map(({ question, picks }) => [question, picks])),
        ...(attached.length > 0 ? { attachments: Object.fromEntries(attached.map(({ question, files }) => [question, files])) } : {}),
    };
};

/** What was picked on a card this page has open, for an answer sent from the message box under it. */
export const picksOn = (id: string, at: string | undefined): QuestionPicks => {
    const answer = answers.value.get(address(id, at));
    return answer === undefined ? {} : picksOf(answer);
};

export const releaseQuestion = (id: string, at: string | undefined, settled: boolean): void => {
    const key = address(id, at);
    answers.value.delete(key);
    forgetQuestionFiles(key);
    forgetAutosave(`question/${key}`);
    if (settled) {
        clearQuestionDraft(key);
    }
};
