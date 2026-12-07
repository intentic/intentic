import type { CDPSession } from "playwright";
import { startPeriodic } from "@intentic/base/async";
import { rerunner } from "../events/until-ready.js";
import { watchXEvents } from "../events/x-events.js";

/* What tells a live view (live-view.ts, media-view.ts) that its picture's place may have changed, or that another tab
   came in front, as it happens rather than on a clock:

   - a top-level window on the view's display moved or resized (xev's ConfigureNotify on the root's children: every one
     of them is Chromium's, since a browser's display has no window manager), the picture's window, a popup or a menu;
   - the shown page's viewport resized (CDP's Page.frameResized on the view's own session): a window resized, put in or
     out of fullscreen, a bar opening inside it;
   - the window's own reader saying another tab is in front (`front`, browser-sessions.ts).

   Only a window with no reader of its own (the sign-in window, which has a DevTools endpoint and no record) still asks
   Chromium which tab is in front on a beat, since Chromium fires no event for that (front-tab.ts). */

// How often the tab in front is asked of Chromium for a window whose own reader does not say.
const FRONT_MS = 1_000;

export interface PictureFollow {
    // The view moved onto another page's session: its viewport is watched from now on.
    readonly attached: (session: CDPSession) => void;
    // Reads where the picture is now (and once more after, for what came in during the read).
    readonly moved: () => void;
    readonly stop: () => void;
}

export interface PictureFollowOptions {
    // The view's display: whose windows are watched.
    readonly display: string;
    // Re-reads where the picture is, restarting or moving it there.
    readonly refit: () => Promise<void>;
    // Re-reads which tab is in front, following it.
    readonly followFront: () => Promise<void>;
    // The window's own word on which tab is in front, heard as it changes (LiveViewOptions.front).
    readonly watchFront?: ((changed: () => void) => () => void) | undefined;
    // The DevTools endpoint asked for a window with no `watchFront`.
    readonly endpoint?: string | undefined;
    // False while the view is paused or stopped: nothing is read then.
    readonly active: () => boolean;
}

/**
 * Calls `changed` each time the page's viewport is resized (CDP's Page.frameResized on the view's own session). The
 * session's Page domain is enabled for it; the subscription ends with the session.
 */
const watchViewport = (session: CDPSession, changed: () => void): void => {
    session.on("Page.frameResized", changed);
    // allow(silent-catch): a page gone as it was attached sends no events, which is what its absence says.
    void session.send("Page.enable").catch(() => undefined);
};

export const followPicture = (options: PictureFollowOptions): PictureFollow => {
    const moved = rerunner(async () => {
        if (options.active()) {
            await options.refit();
        }
    });
    const unwatchWindows = watchXEvents(options.display, "root", ["substructure"], (event) => {
        if (event.kind === "ConfigureNotify") {
            moved();
        }
    });
    const unwatchFront = options.watchFront?.(() => void options.followFront());
    // One ask at a time: a slow /json/list skips the next beat rather than piling up behind itself.
    const ticker =
        options.watchFront === undefined && options.endpoint !== undefined
            ? // allow(product-polling): Chromium fires no event when another tab comes in front (front-tab.ts); a window the browsers list holds is followed by its own reader (watchFront), and only one without asks /json/list on this beat while its view is open and playing.
              startPeriodic({
                  everyMs: FRONT_MS,
                  run: async () => {
                      if (options.active()) {
                          await options.followFront();
                      }
                  },
              })
            : undefined;
    return {
        attached: (session) => watchViewport(session, moved),
        moved,
        stop: () => {
            ticker?.dispose();
            unwatchWindows?.();
            unwatchFront?.();
        },
    };
};
