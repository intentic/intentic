import type { RouteLocationNormalizedLoaded } from "vue-router";
import { askSources } from "../../features/asks/askSources";
import { inInbox } from "../../features/inbox/inboxArea";
import { here, isPage, page, routeShows } from "../../lib/routes/links";
import { areasFrom } from "../../workbench/navigation/doors";
import { ASKS_VIEW_ID, INBOX_VIEW_ID } from "../../workbench/views/registry";

/* WHICH TILE A SOURCE'S BOARD LIGHTS (2026-12-20). A source's board has no tile of its own: the Inbox's sources' boards
   are the Inbox's, the Asks sources' (Posts & actions) the Asks page's. Every rail and menu that marks the open tile asks
   `tileShows`, so a board never leaves the rail with nothing lit. */

/** The view whose tile stands for the area a view's page is in, when that is another view's: a board's area. Reactive. */
export const areaHomeOf = (view: string): string | undefined => {
    if (view !== INBOX_VIEW_ID && inInbox(view)) {
        return INBOX_VIEW_ID;
    }
    return view !== ASKS_VIEW_ID && askSources().some((entry) => entry.source.view === view) ? ASKS_VIEW_ID : undefined;
};

// The Inbox's tile leads back to the board last read there, as the board lights it.
areasFrom(areaHomeOf);

/** Whether a rail tile's page is on screen: its own, or a page of the area it opens. Reactive. */
export const tileShows = (route: Pick<RouteLocationNormalizedLoaded, `path` | `meta` | `params`>, to: string): boolean => {
    if (routeShows(route, to)) {
        return true;
    }
    const view = route.params[`ext`];
    const home = isPage(route, `extension`) && typeof view === `string` ? areaHomeOf(view) : undefined;
    return home !== undefined && routeShows({ path: here(page.extension(home), route) }, to);
};
