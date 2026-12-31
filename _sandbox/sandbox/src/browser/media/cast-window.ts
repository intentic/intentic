import { BROWSER_MEDIA_PATH } from "@intentic/sandbox-contract/browser-wire";
import { releaseWindowSound, type WindowSound } from "./cast-audio.js";
import { type Castd, castdDir, type CastGeometry, castdOf, ensureCastd, stopCastd } from "./castd.js";
import { type Display, onDisplayRelease, WINDOW_HEIGHT, WINDOW_WIDTH } from "../cast/display.js";
import { untilReady } from "../events/until-ready.js";
import { watchXEvents } from "../events/x-events.js";
import { fitWindows, type ScaleSetting, screenChanges, startScaleSetting } from "./screen-fit.js";

/* A browser window's display as castd serves it, the window (a kiosk the daemon launched) being its screen, with what
   the daemon does around castd: the window's sound, its fit and its pixel ratio (screen-fit.ts). One per display key,
   made the first time a view of the window opens (live-view.ts), ended with the display. */

// A watched screen's geometry is read again for a change the daemon must answer (a viewer's resize or pixel ratio, which
// castd hears on the media socket and the daemon does not): at once when the display's root window is resized (RandR,
// heard through xev), and on this slow beat for a pixel ratio that changed with the screen's pixels unchanged, which
// moves nothing on the display. Read only while a view is open and seen, so an unwatched window costs nothing.
const RATIO_BACKSTOP_MS = 2_000;

export interface CastWindow {
    readonly castd: Castd;
    // Resolves once castd answers and the screen is set up after its start (held at a box, the window fitted to it):
    // what a viewer is handed the media socket after, so its first picture is the window's. False from a castd that did
    // not come up.
    readonly ready: () => Promise<boolean>;
    // The media socket's path on the sandbox's address: browser-wire's media path and castd's session.
    readonly path: string;
    // Reads the screen now and keeps it followed until the returned release is called: one per open view on screen.
    readonly watch: () => () => void;
    // Holds the screen at a phone's size (CSS px, at the scale castd has now), or lets it go back to the viewers' box.
    readonly phone: (size: { readonly width: number; readonly height: number } | undefined) => Promise<void>;
    // Makes the browser's windows cover the screen as it is now: a window just put back into fullscreen.
    readonly fit: () => Promise<void>;
}

interface Size {
    readonly width: number;
    readonly height: number;
}

interface Entry extends CastWindow {
    readonly stop: () => void;
}

const windows = new Map<string, Entry>();

// The screen castd makes of a box at a scale: display pixels, rounded, even on both sides (castd's geometry.blood `fit`).
const screenFor = (box: Size, scale: number): Size => ({
    width: Math.round(box.width * scale) - (Math.round(box.width * scale) % 2),
    height: Math.round(box.height * scale) - (Math.round(box.height * scale) % 2),
});

// After castd starts: the screen held at `pinned` (a phone), else at the window's default box until a viewer asks for
// its own, and the browser's windows fitted to it. castd's capture thread applies a size between frames, so the screen
// is read until it has the box, again each time the display's root window is resized (RandR, heard through xev) rather
// than on a clock, two seconds at most, and the windows fitted to the screen it really has.
const SETTLE_MS = 2_000;

const holdAndFit = async (display: Display, castd: Castd, pinned: Size | undefined): Promise<CastGeometry | undefined> => {
    const at = (await castd.control.geometry())?.scale ?? 1;
    const box = pinned ?? { width: WINDOW_WIDTH, height: WINDOW_HEIGHT };
    await castd.control.pin({ ...box, scale: at });
    if (pinned === undefined) {
        await castd.control.unpin();
    }
    const asked = screenFor(box, at);
    let after: CastGeometry | undefined;
    await untilReady({
        check: async () => {
            after = await castd.control.geometry();
            return after?.screen.width === asked.width && after.screen.height === asked.height;
        },
        watch: (changed) => watchRoot(display, changed) ?? (() => undefined),
        timeoutMs: SETTLE_MS,
    });
    if (after !== undefined) {
        await fitWindows(display.name, after.screen);
    }
    return after;
};

// Calls `changed` each time the display's root window is resized (castd's RandR); undefined without xev.
const watchRoot = (display: Display, changed: () => void): (() => void) | undefined =>
    watchXEvents(display.name, "root", ["structure", "randr"], (event) => {
        if (event.kind === "ConfigureNotify" || event.kind.startsWith("RR")) {
            changed();
        }
    });

const followScreen = (display: Display, castd: Castd): Pick<Entry, "watch" | "phone" | "stop" | "ready" | "fit"> => {
    let watchers = 0;
    let seen: CastGeometry | undefined;
    let timer: NodeJS.Timeout | undefined;
    let unwatchRoot: (() => void) | undefined;
    let scale: ScaleSetting | undefined;
    let startingScale: Promise<ScaleSetting | undefined> | undefined;
    let pinned: { readonly width: number; readonly height: number } | undefined;

    // Two looks at once share one start, so the window never has two xsettingsd.
    const scaleTo = async (next: number): Promise<void> => {
        if (scale === undefined) {
            startingScale ??= startScaleSetting(display.name, castd.session, castdDir(), next).finally(() => {
                startingScale = undefined;
            });
            scale = await startingScale;
        }
        await scale?.set(next);
    };

    const look = async (): Promise<void> => {
        const now = await castd.control.geometry();
        if (now === undefined) {
            return;
        }
        const changed = screenChanges(seen, now);
        seen = now;
        if (changed.scale) {
            await scaleTo(now.scale);
        }
        if (changed.fit) {
            await fitWindows(display.name, now.screen);
        }
    };

    // castd answers on a screen RandR set back to the display's full size (its modes went with the last castd): the
    // window is held at a box until a viewer asks for theirs, and made to cover it, since it covers no screen castd
    // would fit it from.
    const started = async (): Promise<void> => {
        seen = undefined;
        const after = await holdAndFit(display, castd, pinned);
        if (after !== undefined) {
            seen = after;
            if (after.xsettings !== true) {
                await scaleTo(after.scale);
            }
        }
    };
    // The latest start's setup, which `ready` waits on.
    let settled: Promise<void> = Promise.resolve();
    const unlisten = castd.onStarted(() => {
        settled = started();
    });

    return {
        ready: async () => {
            const up = await castd.comesUp();
            await settled;
            return up;
        },
        fit: async () => {
            const now = await castd.control.geometry();
            if (now !== undefined) {
                await fitWindows(display.name, now.screen);
            }
        },
        watch: () => {
            watchers += 1;
            if (timer === undefined) {
                // The root window resized: castd took a viewer's box (or ratio) onto the screen.
                unwatchRoot = watchRoot(display, () => void look());
                // allow(product-polling): castd tells only its viewer when a pixel ratio changed with the screen's pixels unchanged, which moves nothing on the display for xev to hear; read on a slow beat while a view is open, a resize answered at once above.
                timer = setInterval(() => void look(), RATIO_BACKSTOP_MS);
                timer.unref();
                void look();
            }
            let released = false;
            return () => {
                if (released) {
                    return;
                }
                released = true;
                watchers -= 1;
                if (watchers === 0) {
                    clearInterval(timer);
                    timer = undefined;
                    unwatchRoot?.();
                    unwatchRoot = undefined;
                }
            };
        },
        phone: async (size) => {
            pinned = size;
            const at = (await castd.control.geometry())?.scale ?? 1;
            await (size === undefined ? castd.control.unpin() : castd.control.pin({ ...size, scale: at }));
            await look();
        },
        stop: () => {
            unlisten();
            clearInterval(timer);
            unwatchRoot?.();
            scale?.stop();
            // one that would not start leaves nothing to stop, and the look that asked for it hears why.
            void startingScale?.then((setting) => setting?.stop(), () => undefined);
        },
    };
};

// The window on `display` as castd serves it, the window being castd's screen, castd started if it is not running;
// undefined without a castd binary. A key whose display came back on another number (its X server died) is served
// afresh, as ensureCastd does, and so is one whose castd was started for something else (a turn recorded unwatched).
// `audio` is the display's sound (windowSoundOf), looked up by the caller so nothing here waits between look and claim.
export const castWindow = (key: string, display: Display, audio: WindowSound | undefined): CastWindow | undefined => {
    const existing = windows.get(key);
    if (existing !== undefined && existing.castd.display === display.name && castdOf(key) === existing.castd) {
        return existing;
    }
    existing?.stop();
    windows.delete(key);
    const castd = ensureCastd({
        key,
        display: display.name,
        framing: { kind: "screen" },
        maxSize: { width: display.width, height: display.height },
        audio,
    });
    if (castd === undefined) {
        return undefined;
    }
    const entry: Entry = { castd, path: `${BROWSER_MEDIA_PATH}/${castd.session}`, ...followScreen(display, castd) };
    windows.set(key, entry);
    return entry;
};

// The display is going: its castd, its pixel ratio and its sink go with it.
onDisplayRelease((key, display) => {
    windows.get(key)?.stop();
    windows.delete(key);
    stopCastd(key);
    void releaseWindowSound(display.name, castdDir());
});
