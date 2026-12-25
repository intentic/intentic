import type { BrowserContext } from "playwright";
import { adoptBrowserSession, browserSessionRunning, closeBrowserSession, idleBrowserSessionNames, listBrowserSessions } from "./browser-sessions.js";

const NAME = "browser-own-test";

// Without a Chromium: a context with no pages is all the adoption reads.
test("the person's own window has no agent behind it, is never idle, and is ended by its own shutdown", async () => {
    const context = { browser: () => null, on: () => undefined, pages: () => [] } as unknown as BrowserContext;
    let shut = 0;
    adoptBrowserSession({ name: NAME, server: "_own-test", context, shutdown: async () => void (shut += 1) });
    const listed = () => listBrowserSessions().find((session) => session.name === NAME);
    try {
        expect(listed()).toMatchObject({ own: true, running: true });
        expect(listed()?.owner).toBeUndefined();
        // The reaper's clock is for agents' windows: one left open on a desktop is still open when its owner comes back.
        expect(idleBrowserSessionNames(Date.now() + 24 * 3_600_000, 60_000)).not.toContain(NAME);
    } finally {
        await closeBrowserSession(NAME);
    }
    // Playwright's close() on an attached browser only disconnects; a window this daemon started is ended by its own hand.
    expect(shut).toBe(1);
    expect(browserSessionRunning(NAME)).toBe(false);
    expect(listed()?.running).toBe(false);
});
