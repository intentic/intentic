import { unstubbed } from "@intentic/testing";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { ref } from "vue";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import type { OpenChat } from "../cardView";
import { chatDoneWith, foldFinished, runDoneWith } from "../doneFold";

// The Finished lane's fold: a done-with chat goes under "N done", and nothing else does. The agent's own verdict is the
// predicate here, so a card is "done" by its id alone.
const done = ({ id }: Pick<FleetAgent, "id">): boolean => [`read`, `read-2`, `step`].includes(id);

const entry = (id: string, unsent = false, listed = true): OpenChat => ({
    conversation: unstubbed<Conversation>(`conversation`, { conversationId: id, unsent: ref(unsent) }),
    agent: listed ? unstubbed<FleetAgent>(`agent`, { id }) : undefined,
});

test.each([
    [`folds one the roster is done with`, entry(`read`), undefined, true],
    [`keeps one that still owes something`, entry(`updated`), undefined, false],
    [`keeps the one on screen, never folded from under the reader`, entry(`read`), `read`, false],
    [`keeps one with words typed here that the roster has not heard of yet`, entry(`read`, true), undefined, false],
    [`keeps one the roster has no entry for`, entry(`read`, false, false), undefined, false],
])(`of a chat, %s`, (_name, chat, onScreen, folded) => {
    expect(chatDoneWith(chat, (id) => id === onScreen, done)).toBe(folded);
});

test(`splits the lane in its order, each chat on the side it was drawn on while the pointer is over the list`, () => {
    const split = (held: { shown: string[]; folded: string[] } | undefined) =>
        foldFinished([`read`, `updated`, `read-2`, `ready`], (id) => done({ id }), (id) => id, held);
    expect(split(undefined)).toEqual({ shown: [`updated`, `ready`], folded: [`read`, `read-2`] });
    expect(split({ shown: [`read`, `updated`], folded: [`ready`] })).toEqual({ shown: [`read`, `updated`], folded: [`read-2`, `ready`] });
});

test(`folds a run whose every own step is done with, unless its diagram is on screen`, () => {
    const run = unstubbed<WorkflowRun>(`run`, { runId: `r1` });
    // SAFETY: runDoneWith reads only the step's runId; the rest of the workflow facts are never touched.
    const step = (id: string, runId = `r1`): FleetAgent => unstubbed<FleetAgent>(`step`, { id, workflow: { runId } as FleetAgent["workflow"] });
    expect(runDoneWith(run, [step(`step`), step(`unlanded`, `r2`)], false, done)).toBe(true);
    expect(runDoneWith(run, [step(`step`), step(`unlanded`)], false, done)).toBe(false);
    expect(runDoneWith(run, [step(`step`)], true, done)).toBe(false);
});
