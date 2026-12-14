import { shareLinkCreate, shareLinkRemove, shareLinkSettings, shareLinksList, shareLinkUpdate } from "./share-links";
import { type Doors, okAfter } from "../doors";

// Files, folders and conversations shared as links that open while the sandbox is off (daemon/share-links.ts): the
// Share dialog, and the Public tab's Shared links with their Update, settings and Stop sharing.
export const shareLinksDoors = {
    list: () => shareLinksList(),
    create: (input) => shareLinkCreate(input),
    update: ({ id }) => shareLinkUpdate(id),
    settings: (input) => shareLinkSettings(input),
    remove: ({ id }) => okAfter(() => shareLinkRemove(id)),
} satisfies Doors<`shareLinks`>;
