import { QuestionDraftSchema, type QuestionDraft } from "@intentic/sandbox-contract/schemas/composer-drafts";
import { sandboxValue } from "@intentic/extension-api";
import { type Ref, ref } from "vue";
import { z } from "zod";
import type { PendingAttachment } from "./useChatAttachments";
import { questionDraftKey, removeStoredValue, storedJson, storedKeys, storeJson } from "../../../app/storage/browserStorage";

// Older daemons have no question draft routes. Only those still use browser storage. The current daemon
// holds the answer on the pending request, with one copy per reader (session/questionDrafts.ts).
const key = questionDraftKey;
const PREFIX = key(``);

// Long enough for a weekend-old question; short enough that abandoned cards don't pile up.
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Free-text row's stand-in in `selections`, NUL-prefixed against agent labels; persisted, so kept stable.
export const OTHER_LABEL = `\u0000other`;

// As much of a live question as replaying a draft into it needs: which picks that card would still accept.
export interface DraftQuestionShape {
    readonly multiSelect: boolean;
    readonly options: readonly { readonly label: string }[];
}

interface StoredDraft extends QuestionDraft {
    readonly savedAt: number;
}

const EMPTY: QuestionDraft = { selections: {}, otherTexts: {} };

// A stored draft as this build reads it back. Every field but the age is optional, as older builds wrote fewer of them;
// one of the wrong shape (another build's, a hand edit) is no draft at all rather than a card drawn from garbage.
const StoredDraftSchema = QuestionDraftSchema.partial().extend({ savedAt: z.number().optional() });

// A draft replays into a live card, so only picks that card would still accept survive: the first still-legal
// pick per question, the rest dropped. Typed text always survives; it is the Other row's payload, not a pick.
export const normalizeAnswer = (draft: QuestionDraft, questions: readonly DraftQuestionShape[]): QuestionDraft => {
    const selections: Record<number, string[]> = {};
    questions.forEach((question, index) => {
        const legal = (draft.selections[index] ?? []).filter(
            (label) => label === OTHER_LABEL || question.options.some((option) => option.label === label),
        );
        const picks = question.multiSelect ? legal : legal.slice(0, 1);
        if (picks.length > 0) {
            selections[index] = picks;
        }
    });
    // Files ride only when there are some, so a draft without any reads as it always did.
    const files = draft.otherFiles ?? {};
    return { selections, otherTexts: draft.otherTexts, ...(Object.keys(files).length > 0 ? { otherFiles: files } : {}) };
};

// Storage unavailable, or a draft this build can't read: the card starts empty.
export const readQuestionDraft = (requestId: string, questions: readonly DraftQuestionShape[]): QuestionDraft => {
    const stored = storedJson(key(requestId), StoredDraftSchema);
    if (stored === undefined) {
        return EMPTY;
    }
    return normalizeAnswer(
        {
            selections: stored.selections ?? {},
            otherTexts: stored.otherTexts ?? {},
            ...(stored.otherFiles === undefined ? {} : { otherFiles: stored.otherFiles }),
        },
        questions,
    );
};

// Storage unavailable or full; the in-memory picks still hold for this page.
export const writeQuestionDraft = (requestId: string, draft: QuestionDraft): void => {
    storeJson(key(requestId), { ...draft, savedAt: Date.now() } satisfies StoredDraft);
};

export const clearQuestionDraft = (requestId: string): void => {
    removeStoredValue(key(requestId));
};

// Drops drafts for cards never settled in this browser (a closed tab, a run that ended elsewhere). Runs once
// at module load, off the render path. An entry this build cannot read under this prefix is dead weight by definition.
const sweep = (): void => {
    const cutoff = Date.now() - MAX_AGE_MS;
    for (const storageKey of storedKeys(PREFIX)) {
        if ((storedJson(storageKey, StoredDraftSchema)?.savedAt ?? 0) < cutoff) {
            removeStoredValue(storageKey);
        }
    }
};

sweep();

// Whether the reader has started answering: a pick, words typed into a free-text row, or a file attached to one. Dismissing then would throw
// that answer away and stop the turn, so the card asks before it does (a picked answer was lost to a Dismiss beside Send).
export const answerStarted = (draft: QuestionDraft): boolean =>
    Object.values(draft.selections).some((picks) => picks.length > 0) ||
    Object.values(draft.otherTexts).some((text) => text.trim().length > 0) ||
    Object.values(draft.otherFiles ?? {}).some((files) => files.length > 0);

// Each Other row's files as they stand on this page, uploads still going included, kept outside the card like its
// picks: an upload runs on after the card that started it is drawn away (the pane closed, the transcript re-drawn) and
// lands on disk regardless, so the card drawn again shows it still going and then landed, where a list of the card's
// own lost it. The stored draft above holds only landed files, for a reload; this holds the rest for the page's life.
// One sandbox's cards: a switch lets go of the old one's.
const liveFiles = sandboxValue(() => new Map<string, Ref<PendingAttachment[]>>());
const SEPARATOR = `\u0000`;

/** The files of question `index`'s Other row on card `requestId`, the same list for every drawing of the card. */
export const questionFiles = (requestId: string, index: number): Ref<PendingAttachment[]> => {
    const at = `${requestId}${SEPARATOR}${index}`;
    const known = liveFiles.value.get(at);
    if (known !== undefined) {
        return known;
    }
    const files = ref<PendingAttachment[]>([]);
    liveFiles.value.set(at, files);
    return files;
};

/** Lets go of a settled card's files: answered, dismissed or cancelled, they are part of no answer any more. */
export const forgetQuestionFiles = (requestId: string): void => {
    for (const at of [...liveFiles.value.keys()]) {
        if (at.startsWith(`${requestId}${SEPARATOR}`)) {
            liveFiles.value.delete(at);
        }
    }
};
