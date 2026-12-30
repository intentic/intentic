import type { LocalBrowserTab } from "@intentic/web/local-host";

/* THE DESKTOP OF INTENTIC OS, STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser/tabs.rs): a new tab by itself, which is there
   only while it is in front, and what it came over. */

interface Strip {
    readonly tabs: readonly LocalBrowserTab[];
    readonly active: number | null;
}

let under: number | null = null;

const isDesk = (tab: LocalBrowserTab): boolean => tab.url === `` && tab.program === undefined && tab.split === undefined;
export const onDesk = ({ tabs, active }: Strip): boolean => tabs.some((tab) => tab.id === active && isDesk(tab));

/** The tab to go back to from there, while it is open. */
export const underDesk = ({ tabs }: Strip): number | undefined => tabs.find((tab) => tab.id === under)?.id;

/** The tabs once something was done to them, `was` being how they stood before. */
export const deskLeft = <S extends Strip>(was: Strip, now: S): S => {
    if (onDesk(now) && !onDesk(was)) {
        under = was.active;
    }
    return { ...now, tabs: now.tabs.filter((tab) => tab.id === now.active || !isDesk(tab)) };
};
