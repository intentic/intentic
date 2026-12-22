import { invoke } from "@tauri-apps/api/core";
import { t } from "@intentic/ui/i18n";

// THE LINK CARD'S STRIP, IN THE READER'S WORDS (src-tauri/src/windows/link_card.rs builds the card, LinkCard.vue draws
// the strip). On Intentic OS's screen a web link opens in the docked sandbox's own browser (src-tauri/src/shell/docked_browser.rs)
// and, while it cannot, or for the app's own sign-in, on a card of the app's own, a quick peek: this strip over the page,
// saying what the page is and where, with Back, Open in browser while a sandbox is docked, and Close. The page under it is
// another webview, remote and granted nothing; the strip only hears about it from the app. Pure but for the one call.

/** What the app tells the strip (link_card.rs `Shown`), on `window.__INTENTIC_LINK__` and again at each change. */
export interface LinkShown {
    readonly url: string;
    /** The page's own title, once it has one. */
    readonly title: string | null;
    /** Whether Back goes anywhere. */
    readonly back: boolean;
    readonly loading: boolean;
    /** Whether a sandbox is docked whose browser could take the page (Open in browser). Absent from an app before it. */
    readonly browser?: boolean;
}

/** The event the app announces a change with, after setting `window.__INTENTIC_LINK__` (link_card.rs `told_script`). */
export const LINK_EVENT = `intentic-link`;

declare global {
    interface Window {
        __INTENTIC_LINK__?: LinkShown | null;
    }
}

/** What the card shows now; none in a window that is not the link card's strip. */
export const readLink = (): LinkShown | undefined => window.__INTENTIC_LINK__ ?? undefined;

/** The address as the strip says it: the host and the path, without the scheme a reader does not read, nor the slash a
 *  site's front page ends in. What does not parse is said as it came. Pure. */
export const shownAddress = (url: string): string => {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return url;
    }
    if (parsed.protocol !== `http:` && parsed.protocol !== `https:`) {
        return url;
    }
    const path = parsed.pathname === `/` ? `` : parsed.pathname;
    return `${parsed.host}${path}${parsed.search}`;
};

/** The strip's headline: the page's title, else its host while it has none, else the address. Pure. */
export const titleOf = (shown: LinkShown): string => {
    if (shown.title !== null && shown.title.trim() !== ``) {
        return shown.title.trim();
    }
    try {
        return new URL(shown.url).host || shown.url;
    } catch {
        return shown.url;
    }
};

/** Whether the page came over an encrypted connection: the strip says so with a lock, and an open lock otherwise. */
export const secure = (url: string): boolean => url.startsWith(`https:`);

/** The lock's words, for its tooltip and for a reader who cannot see it. */
export const securityWords = (url: string): string => (secure(url) ? t(`desktop.link.secure`) : t(`desktop.link.notSecure`));

/** Back a page, hand it to the docked sandbox's browser and close the card, or close it: the strip's presses
 *  (link_card.rs `link_card_act`, granted to the strip alone). */
export const linkCardAct = (act: `back` | `browser` | `close`): Promise<void> => invoke(`link_card_act`, { act });
