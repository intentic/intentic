import { t } from "@intentic/ui/i18n";
import { inIntenticBrowser } from "../../app/environments/presence/intenticBrowser";
import { showTabIcon } from "../../workbench/browser-tab/tabIcon";
import { type TabMark, tabTitle } from "../../workbench/browser-tab/tabSignal";

// The one writer of document.title and the tab's icon in a main window. The router names the page (setPageTitle) and
// the fleet the mark (browserTab.ts); a popped-out panel's window names itself (FloatingSection.vue).

// The page the router last named, what that page calls itself, the mark last shown and the open sandbox's logo: plain, since nothing reads them but
// the writer below.
let page: string | undefined;
let own: string | undefined;
let mark: TabMark | undefined;
let logo: string | undefined;

const write = (): void => {
    // A tab of Intentic Browser's has the sandbox's logo, its name and what waits in it: the page is asked for its own name alone.
    const title = inIntenticBrowser() ? (own ?? page ?? ``) : tabTitle(own ?? page, mark, t(`shell.browserTab.offline`));
    // Only a real change: a browser marks a background tab whose title was set, even to what it already said.
    if (document.title !== title) {
        document.title = title;
    }
    showTabIcon(mark, logo);
};

/** The router's half: the page's own name, in the reader's language, or undefined for the bare brand. */
export const setPageTitle = (title: string | undefined): void => {
    page = title;
    write();
};

/** The page's own half (workbench/browser-tab/ownTitle.ts), which stands over the router's while it is there. */
export const setOwnTitle = (title: string | undefined): void => {
    own = title;
    write();
};

export const setTabMark = (next: TabMark | undefined): void => {
    mark = next;
    write();
};

/** The open sandbox's logo, which the tab's icon wears in the lotus's place; undefined for the lotus. */
export const setTabLogo = (next: string | undefined): void => {
    logo = next;
    write();
};
