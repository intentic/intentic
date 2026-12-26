import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";

/** What the desktop app injects into every window of its own (windows.rs), at its barest. */
export const DESKTOP_APP = { version: `1.0.0`, installId: `id`, update: null };

/**
 * A page as the desktop app's window presents it, for a module that speaks to the app by `intentic://` link: call it once
 * at the top of the file, then once per page for a window, and read back every link that page handed over. Links leave a
 * beat apart (desktop.ts `openDesktopLink`), so the clock is faked and reading them walks past each gap.
 */
export const desktopPages = () => {
    const settle = (): void => void jest.advanceTimersByTime(1_000);
    beforeEach(() => void jest.useFakeTimers());
    afterEach(() => {
        settle();
        jest.useRealTimers();
        unstubAllGlobals();
    });
    return (window: object = {}, document: object = {}) => {
        const sent: string[] = [];
        stubGlobal(`window`, window);
        stubGlobal(`document`, Object.assign(document, { readyState: `complete` }));
        stubGlobal(`location`, {
            get href(): string {
                return sent.at(-1) ?? ``;
            },
            set href(link: string) {
                sent.push(link);
            },
        });
        return (): string[] => {
            settle();
            return sent;
        };
    };
};

/**
 * The same links, out of the page a suite already runs in: call it once at the top of the file, and each call of what it
 * returns gives the links handed over since the last.
 */
export const desktopLinks = () => {
    let sent: string[] = [];
    const settle = (): void => void jest.advanceTimersByTime(1_000);
    beforeEach(() => {
        jest.useFakeTimers();
        sent = [];
        stubGlobal(`location`, {
            set href(link: string) {
                sent.push(link);
            },
        });
    });
    afterEach(() => {
        settle();
        jest.useRealTimers();
        unstubAllGlobals();
    });
    return (): string[] => {
        settle();
        return sent.splice(0);
    };
};
