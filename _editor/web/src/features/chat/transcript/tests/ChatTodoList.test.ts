import "@intentic/testing/dom";
import type { TodoItem } from "@intentic/sandbox-contract/events/requests";
import { nextTick } from "vue";
import type { ChecklistView } from "../../../../models/conversations/transcript/transcript";
import { mounting } from "../../../../testing/mounting";
import ChatTodoList from "../ChatTodoList.vue";

const [active, waiting, done] = [
    { content: `Serialize routes`, status: `in_progress`, activeForm: `Serializing routes` },
    { content: `Typecheck`, status: `pending` },
    { content: `Add the lock`, status: `completed` },
] as const satisfies TodoItem[];
const mount = mounting();
const list = (live: boolean, view?: ChecklistView): HTMLElement => mount(ChatTodoList, { todos: [active, waiting, done], live, view });

it(`moves the active row only while its turn is live: a snapshot scrolled back to is a record`, () => {
    const live = list(true);
    expect([live.querySelectorAll(`[data-spin]`).length, live.textContent]).toEqual([1, expect.stringContaining(`Serializing routes`)]);
    const settled = list(false);
    expect([settled.querySelectorAll(`[data-spin]`).length, settled.textContent]).toEqual([0, expect.stringContaining(`Serialize routes`)]);
});

// The daemon sends the whole list again on every status flip: drawn in full each time, N tasks take N² rows to say N things.
it(`draws one line for a snapshot that only moved a row, which opens to the list`, async () => {
    const moved = { kind: `delta`, finished: [done], started: [active], parked: [], added: 0, dropped: 0, doneBefore: 0, done: 1, total: 3 } as const;
    const element = list(false, moved);
    expect(element.textContent).toContain(`Add the lock`);
    expect(element.textContent).toContain(`Serialize routes`);
    expect(element.textContent).toContain(`0→1 of 3`);
    expect(element.textContent).not.toContain(`Typecheck`);
    element.querySelector(`button`)!.click();
    await nextTick();
    expect(element.textContent).toContain(`Typecheck`);

    // The task it left unfinished is named, and no count that held is printed as if it had moved.
    const handed = list(false, { ...moved, finished: [], started: [waiting], parked: [active], doneBefore: 1 });
    expect(handed.textContent).toContain(`Serialize routes still open`);
    expect(handed.textContent).not.toContain(`of 3`);
});
