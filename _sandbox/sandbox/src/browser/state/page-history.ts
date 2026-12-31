import type { CDPSession } from "playwright";
import type { PageHistory } from "./window-record.js";

export interface NavigationSnapshot {
    readonly history: PageHistory;
    readonly transitionType: string | undefined;
}

// Whether a tab can go back or forward, and how the current entry arrived, read in one DevTools call after each
// arrival (so browsing-feed.ts does not send a second Page.getNavigationHistory for the same navigation). Undefined
// when the page closed or navigated away mid-read; the next arrival reads it again.
export const historyOf = async (session: CDPSession): Promise<NavigationSnapshot | undefined> => {
    try {
        const { currentIndex, entries } = await session.send("Page.getNavigationHistory");
        return {
            history: { back: currentIndex > 0, forward: currentIndex < entries.length - 1 },
            transitionType: entries[currentIndex]?.transitionType,
        };
    } catch {
        // a page gone mid-read has no history left to show; its tab leaves the strip anyway.
        return undefined;
    }
};
