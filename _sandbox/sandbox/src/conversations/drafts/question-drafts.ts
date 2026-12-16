import type { QuestionDraft, QuestionDraftState } from "@intentic/sandbox-contract/schemas/composer-drafts";
import { remoteRequestOf } from "../../runners/runner-requests.js";
import { publishRuntimeChangeTo } from "../../seams/runtime-feed.js";
import type { ConversationActors } from "../actor/conversation-actors.js";
import { parkedQuestion } from "../actor/parked-cards.js";

// Local and runner questions both have one record until answered or aborted. Key by that record so a late save
// finds no question, even with no browser left to see the resolution. Never put unsent words in the transcript.
export const questionDrafts = (conversations: Pick<ConversationActors, "holdings">) => {
    const drafts = new WeakMap<object, Map<string, QuestionDraftState>>();
    const pending = (id: string): object | undefined => {
        const remote = remoteRequestOf(id);
        return remote?.question === true ? remote : parkedQuestion(conversations, id);
    };
    const read = (id: string, person: string): QuestionDraftState => {
        const card = pending(id);
        return card === undefined ? { pending: false, revision: 0 } : (drafts.get(card)?.get(person) ?? { pending: true, revision: 0 });
    };
    const write = (id: string, person: string, base: number, draft: QuestionDraft): QuestionDraftState => {
        const card = pending(id);
        if (card === undefined) {
            return { pending: false, revision: 0 };
        }
        const answers = drafts.get(card) ?? new Map<string, QuestionDraftState>();
        const held = answers.get(person) ?? { pending: true, revision: 0 };
        if (held.revision !== base) {
            return { ...held, conflict: true };
        }
        const next = { pending: true, revision: base + 1, draft };
        answers.set(person, next);
        drafts.set(card, answers);
        publishRuntimeChangeTo(person, "drafts");
        return next;
    };
    return { read, write };
};
