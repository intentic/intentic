import type { LocalBrowserTab } from "../../app/environments/localHost";

/** What the browser's own page draws where a tab's page would be. `arriving` is on its way, and gives way to that page. */
export type PaneFace = `library` | `private` | `newTab` | `reading` | `arriving` | `crashed` | `trouble`;

/** Which of them is in the place of `tab`; none where its own page is, or its program's window. Pure. */
export const faceOf = (
    tab: LocalBrowserTab,
    { library, isPrivate }: { readonly library: boolean; readonly isPrivate: boolean },
): Exclude<PaneFace, `arriving`> | undefined => {
    if (library) {
        return `library`;
    }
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
