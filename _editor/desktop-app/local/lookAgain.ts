// When the sandbox face looks again at what may have changed while it was offline (sandbox.ts): whether the online
// workspace answers again, and which of this computer's sandboxes run. At once on what makes news likely (the network
// coming back, the reader coming back to the window), and on a clock only while the window is seen, since a platform that
// was down says nothing when it is up again. (2026-12-07) It was every 30 s, seen or not, for as long as the face stood.

/** What the page says about itself, and its clock: the browser's, or a test's. */
export interface Page {
    /** The window is seen (not hidden, minimised or in the tray). */
    readonly visible: () => boolean;
    /** `heard` called when the network comes back, the reader comes back to the window, or it is shown or hidden; answers the stop. */
    readonly follow: (heard: (why: `online` | `focus` | `visibility`) => void) => () => void;
    /** `run` every `ms` until the answered stop. */
    readonly every: (run: () => void, ms: number) => () => void;
}

const browserPage = (): Page => ({
    visible: () => document.visibilityState === `visible`,
    follow: (heard) => {
        const online = (): void => heard(`online`);
        const focus = (): void => heard(`focus`);
        const visibility = (): void => heard(`visibility`);
        window.addEventListener(`online`, online);
        window.addEventListener(`focus`, focus);
        document.addEventListener(`visibilitychange`, visibility);
        return () => {
            window.removeEventListener(`online`, online);
            window.removeEventListener(`focus`, focus);
            document.removeEventListener(`visibilitychange`, visibility);
        };
    },
    every: (run, ms) => {
        // allow(product-polling): the hosted workspace coming back up after an outage sends nothing to an offline face; only while the window is seen, and at once on `online` and on the reader's return
        const timer = setInterval(run, ms);
        return () => clearInterval(timer);
    },
});

/** `look` on each event that makes news likely, and every `everyMs` while the window is seen. Answers the stop. */
export const lookAgainWhileSeen = (look: () => void, everyMs: number, page: Page = browserPage()): (() => void) => {
    let stopClock: (() => void) | undefined;
    const followSeen = (): void => {
        stopClock?.();
        stopClock = page.visible() ? page.every(look, everyMs) : undefined;
    };
    const stopFollowing = page.follow((why) => {
        // The network or the reader back, or the window back on screen: read now, and the clock starts again from here.
        if (why !== `visibility` || page.visible()) {
            look();
        }
        followSeen();
    });
    followSeen();
    return () => {
        stopFollowing();
        stopClock?.();
        stopClock = undefined;
    };
};
