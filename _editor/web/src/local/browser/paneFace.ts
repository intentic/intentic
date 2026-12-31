import type { LocalBrowserTab } from "../../app/environments/localHost";

/** What the browser's own page draws where a tab's page would be. `arriving` is on its way, and gives way to that page; `desk` is
 *  Intentic OS's desktop, which a new tab by itself is there. */
export type PaneFace = `private` | `newTab` | `desk` | `reading` | `arriving` | `crashed` | `trouble`;

/** Which of them is in the place of `tab`; none where its own page is, or its program's window. Pure. */
export const faceOf = (tab: LocalBrowserTab, isPrivate: boolean): Exclude<PaneFace, `arriving` | `desk`> | undefined => {
    if (tab.url === ``) {
        return isPrivate ? `private` : `newTab`;
    }
    if (tab.trouble !== undefined) {
        return `trouble`;
    }
    if (tab.crashed === true) {
        return `crashed`;
    }
    return tab.reading === undefined ? undefined : `reading`;
};
