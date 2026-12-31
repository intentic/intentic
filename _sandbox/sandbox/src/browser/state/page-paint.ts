import { within } from "@intentic/base/async";
import type { BrowserViewServerMessage } from "@intentic/sandbox-contract/browser-wire";
import type { Logger } from "pino";
import type { BrowserContext, Page } from "playwright";

// WHEN A PAGE HAS SOMETHING TO SEE. A navigation answers when its document is read, which on most sites is before the
// first pixel: a picture shown then is still white. Chromium says itself when it has drawn the first words or image of a
// document (`firstContentfulPaint`), and says so over DevTools, so nothing is put into the page to ask it.

// How long after a page has answered its first content is waited for: one that draws nothing by then is shown as it is.
const PAINT_PATIENCE_MS = 2_000;

type Warn = Pick<Logger, "warn">;

// Settles once `page` draws the first content of a document it loads from now on; never for a page that draws nothing or
// cannot be watched, so the wait is bounded where it is awaited.
const firstPaint = async (
    context: BrowserContext,
    page: Page,
    logger: Warn,
): Promise<{ readonly drawn: Promise<void>; readonly release: () => void }> => {
    const { promise: drawn, resolve } = Promise.withResolvers<void>();
    let detach = (): void => undefined;
    try {
        const session = await context.newCDPSession(page);
        let detached = false;
        detach = (): void => {
            if (!detached) {
                detached = true;
                // a page closed as it painted took the session with it.
                void session.detach().catch(() => undefined);
            }
        };
        const [{ frameTree }] = await Promise.all([
            session.send("Page.getFrameTree"),
            session.send("Page.enable"),
            session.send("Page.setLifecycleEventsEnabled", { enabled: true }),
        ]);
        const mainFrameId = frameTree.frame.id;
        session.on("Page.lifecycleEvent", ({ name, frameId }) => {
            if (name === "firstContentfulPaint" && frameId === mainFrameId) {
                resolve();
                detach();
            }
        });
    } catch (err) {
        logger.warn({ err }, "browser-profile: the page's first paint is not watched");
    }
    return { drawn, release: detach };
};

/**
 * Says where a window's page stands, so the owner waits on the site rather than looking at the empty tab it loads over:
 * `opening` at once, and `opened` when what the answered function loads has drawn something, or has had its time to. That
 * function settles once the page has answered or failed to, not at its paint, and never rejects.
 */
export const openingPage = async (
    context: BrowserContext,
    page: Page,
    logger: Warn,
    say: (message: Extract<BrowserViewServerMessage, { type: "opening" | "opened" }>) => void,
    patienceMs = PAINT_PATIENCE_MS,
): Promise<(url: string) => Promise<void>> => {
    const { drawn, release } = await firstPaint(context, page, logger);
    say({ type: "opening" });
    return async (url) => {
        const answered = page.goto(url, { waitUntil: "domcontentloaded" }).then(
            () => undefined,
            (err: unknown) => logger.warn({ err }, "browser-profile initial nav"),
        );
        void Promise.race([drawn, answered.then(() => within(drawn, patienceMs, undefined))]).then(() => {
            release();
            say({ type: "opened" });
        });
        await answered;
    };
};
