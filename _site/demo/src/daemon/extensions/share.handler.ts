import { shareCreate, shareList, shareRemove, shareTurns, shareUpdate } from "./outbox";
import { type Doors, okAfter } from "../doors";

// Conversations published as read-only pages (daemon/outbox.ts): the chat's Share dialog with its list of turns to pick,
// and the preview extension's list of shares with its refresh and take-down.
export const shareDoors = {
    turns: ({ id }) => shareTurns(id),
    list: () => shareList(),
    create: ({ conversationId, title, detail, turns }) => shareCreate(conversationId, title, detail, turns),
    update: ({ id }) => shareUpdate(id),
    remove: ({ id }) => okAfter(() => shareRemove(id)),
} satisfies Doors<`share`>;
