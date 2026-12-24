import { shareLinkCreate, shareLinkRemove, shareLinkSettings, shareLinksList, shareLinkUpdate } from "./share-links";
import { type Doors, okAfter } from "../doors";

// Files, folders and conversations shared as links, kept by the platform or by this sandbox (daemon/share-links.ts): the
// Share dialog, and the Shared tab's list with their Update, settings and Stop sharing.
export const shareLinksDoors = {
    list: () => shareLinksList(),
    create: (input) => shareLinkCreate(input),
    update: ({ id }) => shareLinkUpdate(id),
    settings: (input) => shareLinkSettings(input),
    remove: ({ id }) => okAfter(() => shareLinkRemove(id)),
} satisfies Doors<`shareLinks`>;
