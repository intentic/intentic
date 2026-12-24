import { pushBadge } from "./pushBadge";
import type { PushQuestion, StandingVerdict } from "../../../models/changes/usePushFlow";

const QUESTION: PushQuestion = { title: `Push failed`, command: `git push origin main`, detail: `was refused by this repository's pre-push hook.` };
const HELD: StandingVerdict = {
    push: { verb: `Push`, what: `3 commits`, targets: [{ repo: `intentic`, pull: false, push: true }] },
    question: QUESTION,
    runs: [],
    at: 61_000,
    mark: 3,
};

/* The tile going quiet the moment the card is closed is the app agreeing the failure is over, when the push is still unsent. */
test(`the tile says the push failed until it is answered, closing its card only quietens the mark, and a push in flight stands under both`, () => {
    expect(pushBadge(true, QUESTION, HELD)).toMatchObject({ tone: `danger`, tooltip: QUESTION.title });
    expect(pushBadge(true, undefined, HELD)).toMatchObject({ tone: `warning`, tooltip: QUESTION.title });
    expect(pushBadge(true, undefined)).toMatchObject({ mark: `arrow-up` });
    expect(pushBadge(false, undefined)).toBeUndefined();
});
