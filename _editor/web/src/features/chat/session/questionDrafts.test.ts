import type { QuestionDraftState } from "@intentic/sandbox-contract/schemas/composer-drafts";
import { effectScope, nextTick } from "vue";
import { flushAutosave } from "../../../workbench/autosave/autosave";
import { openQuestion, releaseQuestion } from "../drafts/questionAnswer";
import { startQuestionDrafts } from "./questionDrafts";

// The card's own suite (ChatQuestionCard) covers saving, two devices and a late acknowledgement; this is the order it cannot
// set up: a read asked for before the write and answered after it, holding the draft from before the person's pick.
it(`keeps a pick over a read that was asked before it was saved and answered after`, async () => {
    const read = Promise.withResolvers<QuestionDraftState>();
    const scope = effectScope();
    scope.run(() =>
        startQuestionDrafts({
            reachable: () => true,
            read: () => read.promise,
            write: async ({ revision }, draft) => ({ pending: true, revision: revision + 2, draft }),
        }),
    );
    const questions = [{ question: `Which licence?`, header: `Licence`, multiSelect: false, options: [`MIT`, `Apache-2.0`].map((label) => ({ label, description: `` })) }];
    const answer = openQuestion(`q-1`, questions, undefined, `sb1`);
    await nextTick();
    answer.selections.value = { 0: [`MIT`] };
    await nextTick();
    await flushAutosave();
    read.resolve({ pending: true, revision: 1, draft: { selections: { 0: [`Apache-2.0`] }, otherTexts: {} } });
    await read.promise;
    await nextTick();
    expect([answer.selections.value, answer.revision]).toEqual([{ 0: [`MIT`] }, 2]);
    scope.stop();
    releaseQuestion(`q-1`, undefined, true);
});
