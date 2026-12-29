import type { LocalBrowserPlace, LocalBrowserState, LocalBrowserTab } from "@intentic/web/local-host";

/* THE BAR FOLDED INTO THE TAB IN FRONT, STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser/fold.rs): of which tab it is, and
   where that leaves its page. */

const said = new Map<string, boolean>();

const isApp = (tab: LocalBrowserTab): boolean => tab.drawn === `app` || tab.program !== undefined;
const siteOf = (url: string): string => (URL.canParse(url) ? new URL(url).host.split(`.`).slice(-2).join(`.`) : url);
const keyOf = (tab: LocalBrowserTab): string => (isApp(tab) ? `${tab.sandbox ?? ``} ${tab.title ?? ``}` : siteOf(tab.url));

const may = (tab: LocalBrowserTab): boolean => {
    if (tab.crashed === true || tab.trouble !== undefined || tab.dangerous === true || tab.unproven === true || tab.drawn === `editor`) {
        return false;
    }
    const isHome = tab.pinned !== true || tab.home === undefined || siteOf(tab.home) === siteOf(tab.url);
    return isApp(tab) || (tab.url.startsWith(`https:`) && isHome);
};
const foldOf = (tab: LocalBrowserTab): boolean | undefined => {
    const usual = (tab.bar ?? []).length === 0 && (isApp(tab) || tab.pinned === true);
    return may(tab) ? (said.get(keyOf(tab)) ?? usual) : undefined;
};

/** Of those side by side in front, of which the bar is about `active`. */
export const foldSaid = (front: readonly LocalBrowserTab[], active: number | null): Pick<LocalBrowserState, `fold` | `foldArrow`> => {
    const own = front.find((tab) => tab.id === active);
    const isAwayBeside = front.every((tab) => tab === own || foldOf(tab) === true);
    const fold = own === undefined || !isAwayBeside ? undefined : foldOf(own);
    return fold === undefined ? {} : { fold, ...(!fold && own !== undefined && said.has(keyOf(own)) ? { foldArrow: true } : {}) };
};

export const turnFold = (tab: LocalBrowserTab | undefined, on: boolean): void => {
    if (tab !== undefined) {
        said.set(keyOf(tab), on);
    }
};

/** `at` with the bar over it away, or there, whichever it was as the browser's page said it. */
export const placeWith = (at: LocalBrowserPlace, folded: boolean): LocalBrowserPlace => {
    const more = at.folded === folded ? 0 : (at.bar ?? 0) * (folded ? 1 : -1);
    return { ...at, y: at.y - more, height: at.height + more, folded };
};
