import { addToBacklog, answerBacklog, backlogItems, backlogOf, backlogsList, paceBacklog, removeBacklog, saveBacklog, settleBacklog } from "./backlogs";
import { type Doors, okAfter } from "../doors";

// Lists worked through in batches, over the backlog store (daemon/board/backlogs.ts).
export const backlogsDoors = {
    list: () => ({ backlogs: backlogsList() }),
    get: ({ id }) => backlogOf(id),
    items: ({ id, state, group, limit }) => backlogItems(id, state, group, limit),
    save: (backlog) => saveBacklog(backlog),
    pace: ({ id, pace, group }) => paceBacklog(id, pace, group),
    add: ({ id, items }) => addToBacklog(id, items.map(({ at = Date.now(), state = `waiting`, ...item }) => ({ ...item, at, state, tries: 0 }))),
    settle: ({ id, items, state, note }) => settleBacklog(id, items, state, note),
    answer: ({ id, items, go }) => answerBacklog(id, items, go),
    remove: ({ id }) => okAfter(() => removeBacklog(id)),
} satisfies Doors<`backlogs`>;
