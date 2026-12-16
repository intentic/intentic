import type { QuestionDraft, QuestionDraftState } from "@intentic/sandbox-contract/schemas/composer-drafts";
import { onScopeDispose, ref, watchEffect } from "vue";
import { nextRuntimeChange } from "../../../client/sandbox/daemon/runtimePushes";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { autosave, autosaveOf } from "../../../workbench/autosave/autosave";
import { rebasedDraft, sameDraft } from "../../../workbench/autosave/rebase";
import { answers, type QuestionAnswer, releaseQuestion } from "../drafts/questionAnswer";
import { normalizeAnswer, writeQuestionDraft } from "../drafts/questionDraft";

interface Drafts {
    readonly reachable: () => boolean;
    readonly read: (answer: QuestionAnswer) => Promise<QuestionDraftState>;
    readonly write: (answer: QuestionAnswer, draft: QuestionDraft) => Promise<QuestionDraftState>;
}

const daemon: Drafts = {
    reachable: () => useSandbox().reachable.value,
    read: ({ id, at }) => sandboxRpc.agent.questionDraft({ requestId: id }, { context: { at } }),
    write: ({ id, at, revision }, draft) => sandboxRpc.agent.writeQuestionDraft({ requestId: id, base: revision, draft }, { context: { at } }),
};

// A read, our own acknowledgement and a refusal of a stale write can arrive in any order. Keep local edits made
// since the write (or the last read) and pick up the other device's edits to every untouched row.
const received = (answer: QuestionAnswer, state: QuestionDraftState, sent?: QuestionDraft): void => {
    if (answers.value.get(answer.key) !== answer) {
        return;
    }
    if (!state.pending) {
        releaseQuestion(answer.id, answer.at, true);
        return;
    }
    if (state.revision <= answer.revision || state.draft === undefined) {
        return;
    }
    // A push for our own save can beat its acknowledgement. Only the acknowledgement knows the exact words
    // sent, so a change back to the previous answer would look untouched to that read. Read again afterwards.
    if (answer.writing && sent === undefined) {
        answer.checked = -1;
        return;
    }
    const stored = normalizeAnswer(state.draft, answer.questions);
    const was = state.conflict === true || sent === undefined ? answer.base : sent;
    const now = answer.snapshot();
    const files = rebasedDraft(stored.otherFiles ?? {}, was.otherFiles ?? {}, now.otherFiles ?? {});
    answer.revision = state.revision;
    answer.base = stored;
    answer.queued = stored;
    const merged: QuestionDraft = {
        selections: rebasedDraft(stored.selections, was.selections, now.selections),
        otherTexts: rebasedDraft(stored.otherTexts, was.otherTexts, now.otherTexts),
    };
    if (Object.keys(files).length > 0) {
        merged.otherFiles = files;
    }
    answer.show(merged);
};

const follow = (answer: QuestionAnswer, drafts: Drafts, generation: number): void => {
    const key = `question/${answer.key}`;
    const draft = answer.snapshot();
    const dirty = !sameDraft(answer.base, draft);
    const saving = autosaveOf(key);
    if (
        answer.readers.value === 0 &&
        !dirty &&
        saving === undefined &&
        !answer.files.some((row) => row.value.some((file) => file.status === `uploading`))
    ) {
        releaseQuestion(answer.id, answer.at, false);
        return;
    }
    if (!answer.shared) {
        if (dirty) {
            writeQuestionDraft(answer.key, draft);
            answer.base = draft;
        }
        return;
    }
    if (!answer.writing && answer.checked !== generation) {
        answer.checked = generation;
        void drafts
            .read(answer)
            .then((state) => received(answer, state))
            .catch((error) => {
                // The next drafts push or reconnect reads it again.
                console.warn(`[chat] Could not read the pending question's draft`, error);
            });
        if (saving?.state === `failed`) {
            answer.queued = answer.base;
        }
    }
    if (!sameDraft(answer.queued, draft)) {
        answer.queued = draft;
        autosave(
            key,
            answer,
            async (current) => {
                const sent = current.snapshot();
                if (!sameDraft(current.base, sent)) {
                    current.writing = true;
                    try {
                        received(current, await drafts.write(current, sent), sent);
                    } finally {
                        current.writing = false;
                    }
                }
            },
            150,
        );
    }
};

// The app owns both the delay and the read on a peer's change. Only questions still being drawn or saved stay here.
export const startQuestionDrafts = (drafts = daemon): void => {
    const controller = new AbortController();
    onScopeDispose(() => controller.abort());
    const generation = ref(0);
    const listen = async (): Promise<void> => {
        while (!controller.signal.aborted) {
            await nextRuntimeChange(`drafts`, controller.signal);
            generation.value += 1;
        }
    };
    void listen();
    watchEffect(() => {
        const online = drafts.reachable();
        for (const answer of answers.value.values()) {
            if (online || !answer.shared) {
                follow(answer, drafts, generation.value);
            } else {
                answer.checked = -1;
            }
        }
    });
};
