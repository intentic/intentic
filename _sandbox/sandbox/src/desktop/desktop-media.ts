import { BROWSER_MEDIA_PATH } from "@intentic/sandbox-contract/browser-wire";
import { castdMediaKey, castdOf, ensureCastd, stopCastd } from "../browser/media/castd.js";
import type { Display } from "../browser/cast/display.js";
import { CASTD_SILENT, NO_CASTD, type Refusal } from "../browser/cast/live-view.js";
import { handOutTokens } from "../browser/media/media-token.js";
import type { Region } from "../browser/cast/region.js";
import { DESKTOP_KEY } from "./agent-desktop.js";

/* The desktop view's picture (desktop-view.ts): the picture, the pointer and the keys travel on a media socket of their
   own, castd's, and the desktop view socket carries `media {path, token, expiresAt}`. The whole desktop is a castd
   cropped to the whole screen, so a viewer's box never resizes the screen the agent's programs are laid out on; one
   program's window is a castd of its own, cropped to the window and moved as the window moves.

   Owner control holds on: the token is read-only until this view takes the desktop, and a fresh one goes out at each
   change of hands, which the viewer reconnects with. At each change castd first ends every read-write socket on the
   picture and refuses the read-write tokens minted before it, so a socket that drove before cannot go on driving
   whatever its client does. */

export interface DesktopMedia {
    // The view took the desktop, or handed it back (`reason`, for whoever is cut off): a fresh token says which.
    readonly changeHands: (reason: string) => void;
    // A fresh `media` now: the viewer must dial again and its token lapsed.
    readonly resend: () => void;
    // The window moved: castd's crop follows it.
    readonly moveTo: (region: Region) => Promise<void>;
    readonly stop: () => void;
}

// One castd per picture: the whole desktop, or one window by its id. A window's castd ends with the last view of it.
const keyOf = (only: string | undefined): string => (only === undefined ? DESKTOP_KEY : `${DESKTOP_KEY}-window-${only}`);
const viewers = new Map<string, number>();

/**
 * Opens the picture of `display`, the whole desktop or the one window `only`, at `region`, for one viewer whose socket
 * `send` writes to; `driving` is asked at each token whether the view holds the desktop. Or says why there is no
 * picture.
 */
export const startDesktopMedia = async (
    display: Display,
    only: string | undefined,
    region: Region,
    send: (text: string) => void,
    driving: () => boolean,
): Promise<DesktopMedia | Refusal> => {
    const key = keyOf(only);
    const castd = ensureCastd({
        key,
        display: display.name,
        framing: { kind: "crop", rect: { x: region.x, y: region.y, width: region.width, height: region.height } },
    });
    if (castd === undefined) {
        return NO_CASTD;
    }
    // Counted before the wait, so another view of the window closing meanwhile leaves the castd this one waits on.
    viewers.set(key, (viewers.get(key) ?? 0) + 1);
    const leave = (): void => {
        const left = (viewers.get(key) ?? 1) - 1;
        if (left > 0) {
            viewers.set(key, left);
            return;
        }
        viewers.delete(key);
        // The whole desktop's castd lives with the desktop's display (cast-window.ts ends it); a window's goes now.
        if (only !== undefined) {
            stopCastd(key);
        }
    };
    if (!(await castd.comesUp())) {
        leave();
        return CASTD_SILENT;
    }
    const mediaKey = await castdMediaKey();
    let stopped = false;
    const tokens = handOutTokens({ path: `${BROWSER_MEDIA_PATH}/${castd.session}`, castd }, mediaKey, send, () => !driving());
    return {
        changeHands: (reason) => {
            // Whoever drove before is cut off first, then the view is handed its token, minted after the cut so castd
            // takes it.
            void castd.control.dropViewers({ readWrite: true, reason }).then(tokens.send);
        },
        resend: tokens.send,
        moveTo: (moved) => castd.moveCrop({ x: moved.x, y: moved.y, width: moved.width, height: moved.height }),
        stop: () => {
            if (stopped) {
                return;
            }
            stopped = true;
            tokens.stop();
            leave();
        },
    };
};

// The desktop's own settle timing (desktop-automation's DESKTOP_SETTLE): at most 1.5 s for an app to react, and 80 ms
// still to count as done.
const SETTLE_MAX_MS = 1_500;
const SETTLE_QUIET_MS = 80;

/**
 * Waits for the screen to show what an action did, on castd's pixels where the desktop has a castd (someone has it in
 * view): changed, then still, within the desktop's cap. False when it has none, for the screenshot-digest wait instead.
 */
export const castdSettled = async (key: string, now: () => number = Date.now): Promise<boolean> => {
    const control = castdOf(key)?.control;
    const started = now();
    const first = await control?.wait({ change: true, timeoutMs: SETTLE_MAX_MS });
    if (control === undefined || first === undefined) {
        return false;
    }
    if (first.changed) {
        await control.wait({ quietMs: SETTLE_QUIET_MS, timeoutMs: Math.max(0, SETTLE_MAX_MS - (now() - started)) });
    }
    return true;
};
