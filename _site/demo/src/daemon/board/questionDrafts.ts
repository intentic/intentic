import type { QuestionDraft, QuestionDraftState } from "@intentic/sandbox-contract/schemas/composer-drafts";

// The demo's stand-in for the daemon's partial answers to a pending question (conversations/drafts/question-drafts.ts),
// held for this page's life: one person, one revision per question, a write from a stale `base` answered with the newer
// draft and `conflict` rather than written. A question counts as pending until this page answers it (turns.ts `reply`):
// the editor asks only about a card it draws as pending, and the daemon's "settled" is the answer it got.

const drafts = new Map<string, QuestionDraftState>();
const settled = new Set<string>();

const SETTLED: QuestionDraftState = { pending: false, revision: 0 };

export const readQuestionDraft = (requestId: string): QuestionDraftState =>
    settled.has(requestId) ? SETTLED : (drafts.get(requestId) ?? { pending: true, revision: 0 });

export const writeQuestionDraft = (requestId: string, base: number, draft: QuestionDraft): QuestionDraftState => {
    if (settled.has(requestId)) {
        return SETTLED;
    }
    const held = drafts.get(requestId) ?? { pending: true, revision: 0 };
    if (held.revision !== base) {
        return { ...held, conflict: true };
    }
    const next: QuestionDraftState = { pending: true, revision: base + 1, draft };
    drafts.set(requestId, next);
    return next;
};

/** The question was answered: its partial answer goes, and a late save cannot bring it back. */
export const settleQuestionDraft = (requestId: string): void => {
    drafts.delete(requestId);
    settled.add(requestId);
};
