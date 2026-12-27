import type { IconName } from "@intentic/ui";
import type { FrequentSite } from "../localTabs";

// THE SITES ON A NEW TAB. A browser on a PC of its own is where a person's day on the web begins, so one that has been nowhere
// yet starts with some that most people use, all of which work in it: no protected video (Netflix, Spotify), which our
// Chromium does not play. Each gives way to one they go to themselves, and none is asked for anything before it is pressed.

export interface SiteOnTab {
    readonly url: string;
    readonly name: string;
    /** What a pointer over it is told, where the name does not say all. */
    readonly title?: string;
    readonly icon?: IconName;
}

const FIRST_SITES: readonly (SiteOnTab & { readonly host: string })[] = [
    { host: `mail.google.com`, url: `https://mail.google.com/`, name: `Gmail`, icon: `envelope` },
    { host: `youtube.com`, url: `https://www.youtube.com/`, name: `YouTube`, icon: `play` },
    { host: `web.whatsapp.com`, url: `https://web.whatsapp.com/`, name: `WhatsApp`, icon: `comments` },
    { host: `maps.google.com`, url: `https://maps.google.com/`, name: `Google Maps`, icon: `globe` },
    { host: `wikipedia.org`, url: `https://www.wikipedia.org/`, name: `Wikipedia`, icon: `book` },
    { host: `drive.google.com`, url: `https://drive.google.com/`, name: `Google Drive`, icon: `cloud` },
];

/** The ones gone to most, and with `isFilled` as many of the others as leave no fewer than there were to begin with. */
export const sitesOnTab = (frequent: readonly FrequentSite[], isFilled: boolean): readonly SiteOnTab[] => {
    const own = frequent.map(({ url, host, title }) => ({ url, name: host, title }));
    const free = isFilled ? Math.max(FIRST_SITES.length - own.length, 0) : 0;
    return [...own, ...FIRST_SITES.filter(({ host }) => !frequent.some((site) => site.host === host)).slice(0, free)];
};
