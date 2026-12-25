import { sandboxShallowRef } from "@intentic/extension-api";
import { useDevice } from "@intentic/ui";
import { inBrowserTab } from "../../../app/environments/local";

// Which web pages the reader asked to see rendered rather than as source, by workspace path, for this window's session.
// A page opened from the files shows its source first, as it always has: there it is as often being edited as read. One
// opened from a turn's documents (ChatTurnDeliverables) or followed from a link inside a preview opens rendered, since
// whoever opens it there wants the page; so does every one opened in a browser's tab, and on a phone, where nothing is
// edited. A phone draws a csv the same way, as its table (FileViewer). Per sandbox, since a path means a file in one
// sandbox's workspace.

const chosen = sandboxShallowRef<ReadonlyMap<string, boolean>>(() => new Map());

const { mobile } = useDevice();
export const htmlPreviewed = (path: string): boolean => chosen.value.get(path) ?? (inBrowserTab() || mobile.value);

export const setHtmlPreviewed = (path: string, on: boolean): void => {
    if (htmlPreviewed(path) !== on) {
        chosen.value = new Map([...chosen.value, [path, on]]);
    }
};
