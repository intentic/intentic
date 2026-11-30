import { errorMessage } from "@intentic/base/errors";
import type { PictureRect, PictureSize } from "@intentic/sandbox-contract/browser-wire";
import type { BrowserContext, CDPSession, Page } from "playwright";
import { type Display, displayOf } from "./display.js";
import { type Device, PHONE_BOX, type Phone, phoneFor, putPhoneOn, takePhoneOff } from "./emulation.js";
import { frontTab, knownTargetId } from "../state/front-tab.js";
import { regionsEqual, type Region, type Screen } from "./region.js";
import {
    applySelect,
    cursorReporter,
    dispatchInput,
    dispatchWheel,
    encodeFrame,
    readSelect,
    readSelection,
    startScreencast,
    STILL_QUALITY,
    type MouseMessage,
    type Screencast,
    type ScreencastClientMessage,
} from "./screencast.js";
import { createStillTaker } from "./stills.js";
import { videoWindow } from "./video-window.js";
import { encodeVideo, frameGate, grabStill, startVideocast, type Videocast, type VideoFrame } from "./videocast.js";
import { startXInput, type XInput } from "./xinput.js";
import { sanitizeUrl } from "../tools/network-redaction.js";
import { castdAvailable } from "../media/castd.js";
import { startMediaView } from "../media/media-view.js";
import { askedDevice, isSteer, openTab, steer } from "./view-steering.js";
import { captureFromPage, displayRectOf } from "../pointing/element-inspect.js";

// One live browser over one socket; the choice of video vs frames is made once here, not per route. Video grabs the
// page's viewport off its X display (region.ts): cheaper than frames and showing everything Chromium draws there, a
// native <select>, a context menu, a popup window; frames photographs the page's compositor, for a browser with no
// display. Which one runs is a fact of launch, not a setting.
//
// The chrome is the client's (tabs, address bar, navigation), fed by the session and steered by the messages below;
// the picture carries the page alone.
//
// Or a phone (emulation.ts), on either path: the picture is then the device's screen alone, shrunk to fit VIEW_WIDTH ×
// VIEW_HEIGHT, announced by a fresh `ready` of that size, and a pointer event in the picture's pixels still lands on what
// it was aimed at (Chromium maps input through the same scale it draws with). The client's box is ignored while the
// device decides the size, and asked again when the phone comes off. Taken off when the view stops, whatever the
// client did.

// Socket-shaped, so this module never imports hono. Both routes hand it their `ws`. `backlog` is what the socket holds
// unsent, the one number that says a viewer's link is slower than the picture.
export interface Sink {
    readonly send: (data: string | Uint8Array<ArrayBuffer>) => void;
    readonly backlog?: () => number;
}

export interface LiveView {
    // What the picture is of, for clipboard/address; undefined before the first page or after the last closes.
    readonly page: () => Page | undefined;
    readonly bind: (page: Page) => Promise<void>;
    readonly setPaused: (paused: boolean) => Promise<void>;
    // Pointer, keystroke, navigation or resize; answers with whatever the surface owes after: a drop-down on frames,
    // nothing on video.
    readonly input: (message: ScreencastClientMessage) => Promise<void>;
    readonly selection: () => Promise<string>;
    readonly chooseOption: (index: number) => Promise<void>;
    // A sharp still of `rect` of the picture, in its own pixels of a picture `picture` big (what a person pointing hands
    // an agent): off the display where there is one, so the page is not touched, else from the page's compositor.
    // Undefined when none could be taken.
    readonly capture: (rect: PictureRect, picture: PictureSize) => Promise<Still | undefined>;
    readonly stop: () => Promise<void>;
}

// An image and its type.
export interface Still {
    readonly bytes: Buffer;
    readonly mime: string;
}

// What a pointed-at part of the picture is grabbed at: sharper than the stills that stand in for the video, since an
// agent reads it once and closely.
const CAPTURE_QUALITY = 95;

// A still of part of a picture that is `region` of `display`.
export const captureRegion = async (display: Display, region: Region, rect: PictureRect, picture: PictureSize): Promise<Still | undefined> => {
    if (picture.width <= 0 || picture.height <= 0) {
        return undefined;
    }
    const bytes = await grabStill(display, displayRectOf(region, rect, picture), CAPTURE_QUALITY);
    return bytes === undefined ? undefined : { bytes, mime: "image/webp" };
};

// One message telling the client what it's looking at: `kind` picks the decoder, geometry defines pointer coordinates.
// Both kinds are the page alone now; video is at the display's device pixels, `scale` of them per CSS pixel.
export interface LiveReady {
    readonly type: "ready";
    readonly kind: "video" | "frames";
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    // Only on the video path, read out of the stream rather than written down.
    readonly codec?: string;
}

// How often the shown page is checked for having gone behind another tab or changed shape; the picture itself is the
// display, so only the cursor, keys and stills are ever this late.
const FOLLOW_MS = 1000;

// Whether the page has a single <select> focused: its menu is native, and only a keystroke on the display reaches it,
// so the keyboard goes by XTEST while this holds. Walks frames like readSelect, since controls often live in one.
const selectFocusedIn = async (page: Page): Promise<boolean> => {
    for (const frame of page.frames()) {
        const focused = await frame
            .evaluate(() => document.activeElement instanceof HTMLSelectElement && !document.activeElement.multiple)
            .catch(() => false);
        if (focused) {
            return true;
        }
    }
    return false;
};

// Why the picture moved to another tab: the window brought it in front (an agent switching tabs, a popup), the view
// opened or was handed it, the owner picked it, or the one shown closed and the newest still open replaced it.
type FollowReason = "front" | "opened" | "picked" | "newTab" | "replaced";

const startVideoView = (context: BrowserContext, display: Display, sink: Sink, onError: (reason: string) => void, options: LiveViewOptions): LiveView => {
    const { endpoint } = options;
    const log = options.log ?? ((): void => undefined);
    const input: XInput = startXInput(display);
    const screen: Screen = { width: display.width, height: display.height };
    let paused = false;
    let stopped = false;
    // The page the cursor, keys and stills address; the picture is whatever Chromium has in front, which this follows.
    let current: Page | undefined;
    let session: CDPSession | undefined;
    let region: Region | undefined;
    let cast: Videocast | undefined;
    let selectFocused = false;
    // What the picture cost and lost over this socket, said once when it stops: a viewer whose link is slower than the
    // picture shows as frames dropped, a page that settles as stills sent.
    const counts = { framesSent: 0, framesDropped: 0, stillsSent: 0, tabSwitches: 0 };
    const reportCursor = cursorReporter((cursor) => sink.send(JSON.stringify({ type: "cursor", cursor })));

    const stills = createStillTaker({
        // The rectangle the video grabs, off the same display at its own pixels: what the picture shows, Chromium's
        // bubbles and menus over the page included, a phone's screen too. A photograph of the page (CDP) left those
        // out, so the picture blinked between them, and re-rendered the live window while it was taken.
        capture: async () => {
            const at = region;
            if (at === undefined) {
                return undefined;
            }
            return (await grabStill(display, at, STILL_QUALITY))?.toString("base64");
        },
        send: (bytes) => {
            counts.stillsSent += 1;
            sink.send(encodeFrame({ bytes, format: "webp" }));
        },
    });

    // Every frame is judged for motion, then either sent or dropped: a socket holding more than a second of video is
    // slower than the picture, and sending on would only put the pointer further ahead of what the owner sees. The
    // gate restarts the stream for a keyframe once the socket drains (videocast.ts); `run` is declared below.
    const gate = frameGate({ backlog: () => sink.backlog?.() ?? 0, restart: () => run() });
    const deliver = (frame: VideoFrame): void => {
        const quiet = stills.noteFrame({ key: frame.key, bytes: frame.bytes.byteLength }) === "quiet";
        if (!gate.admit(frame)) {
            counts.framesDropped += 1;
            return;
        }
        counts.framesSent += 1;
        sink.send(encodeVideo(frame, quiet));
    };

    // (Re)starts the grab on the current region; every start is a fresh stream, announced to the client by its own
    // `ready`, so a resize or a window change costs one keyframe and nothing else.
    const run = (): void => {
        const at = region;
        if (at === undefined || paused || stopped) {
            return;
        }
        cast?.stop();
        gate.started();
        cast = startVideocast(display, at, {
            onFrame: deliver,
            onCodec: (codec) =>
                sink.send(JSON.stringify({ type: "ready", kind: "video", width: at.width, height: at.height, scale: at.scale, codec } satisfies LiveReady)),
            onExit: (reason) => {
                if (!paused && !stopped) {
                    onError(reason);
                }
            },
        });
        stills.reset();
    };

    // Re-reads where the shown page's viewport is; a change (a resize, fullscreen, a popup's own chrome) restarts the
    // grab there. Nothing changes while the read fails, since a page mid-navigation still occupies the same window.
    // `fresh` restarts it even unchanged (video-window.ts).
    const refit = async (fresh = false): Promise<void> => {
        const page = current;
        if (page === undefined || stopped) {
            return;
        }
        const worn = sizing.phone();
        const next = await sizing.measure(page);
        // A read begun before a phone went on or came off describes the other picture.
        if (next === undefined || current !== page || sizing.phone() !== worn) {
            return;
        }
        if (!fresh && region !== undefined && regionsEqual(region, next)) {
            return;
        }
        region = next;
        run();
    };

    // The window's size and the phone, if the owner asked for one.
    const sizing = videoWindow({ screen, shown: () => (current === undefined || session === undefined ? undefined : { page: current, session }), refit });

    const attach = async (page: Page, reason: FollowReason): Promise<void> => {
        if (stopped || current === page) {
            return;
        }
        // Each switch said with its cause, since a picture jumping between tabs is otherwise only seen, never recorded:
        // the one time it was chased, every tab claimed to be visible (front-tab.ts).
        counts.tabSwitches += 1;
        log(
            { reason, target: knownTargetId(page), url: sanitizeUrl(page.url()), from: current === undefined || current.isClosed() ? undefined : sanitizeUrl(current.url()) },
            "live view: following another tab",
        );
        current = page;
        selectFocused = false;
        const previous = session;
        session = undefined;
        // The phone follows the view: off the page it leaves, onto the one it shows next.
        if (previous !== undefined) {
            await sizing.leaving(previous);
        }
        await previous?.detach().catch(() => undefined);
        const next = await context.newCDPSession(page).catch(() => undefined);
        if (next === undefined) {
            return;
        }
        if (current !== page || stopped) {
            await next.detach().catch(() => undefined);
            return;
        }
        session = next;
        // The previous page's still says nothing about this one; the same region keeps its stream.
        stills.reset();
        if (!(await sizing.arrived())) {
            await refit();
        }
    };

    // The tab Chromium shows, followed when the picture addresses another: an agent switching tabs, a tab closing. Where
    // that cannot be read (front-tab.ts), the view keeps the page it addresses, and only one that closed is replaced,
    // by the newest still open.
    const followFront = async (): Promise<void> => {
        const before = current;
        const fronted = options.front === undefined ? await frontTab(context, endpoint) : options.front.page();
        const front = fronted ?? (before === undefined || before.isClosed() ? context.pages().at(-1) : undefined);
        // A page attached while this was asking (a tab just opened, a tab the owner picked) is newer than the answer,
        // which was read before it; the next tick asks again.
        if (front === undefined || stopped || current !== before) {
            return;
        }
        await attach(front, fronted === undefined ? "replaced" : "front");
    };

    const watchClose = (page: Page): void => {
        page.on("close", () => {
            if (current === page && !stopped) {
                current = undefined;
                void followFront();
            }
        });
    };
    // A page Chromium just opened is the one in front, tab and popup alike.
    const follow = (page: Page): void => {
        watchClose(page);
        void attach(page, "opened");
    };
    context.on("page", follow);
    for (const page of context.pages()) {
        watchClose(page);
    }
    void followFront();
    const unwatchFront = options.front?.watch(() => void followFront());

    const ticker = setInterval(() => {
        if (paused || stopped) {
            return;
        }
        void followFront().then(() => refit());
    }, FOLLOW_MS);

    const probeSelect = (): void => {
        const page = current;
        if (page === undefined) {
            return;
        }
        void selectFocusedIn(page).then((focused) => {
            if (current === page) {
                selectFocused = focused;
            }
        });
    };

    const mouse = (message: MouseMessage): void => {
        const at = region;
        if (at === undefined) {
            return;
        }
        // A bare pointer move answers with hover at most; a click, a drag or a wheel can answer with a change too small
        // to read as motion (a ticked box, a selection), so the still is withdrawn before the page sees it.
        if (message.action === "move" && (message.buttons ?? 0) === 0) {
            stills.noteInput();
        } else {
            stills.noteAction();
        }
        pointer(input, message, at, { session: selectFocused ? undefined : session, shrunk: at.scale * (sizing.phone()?.fit ?? 1) });
        if (message.action === "move" && session !== undefined) {
            // Fire-and-forget and throttled, so the cursor shape never blocks the next input; the page is asked in its
            // own CSS pixels, a phone's shrinking undone.
            const shrunk = at.scale * (sizing.phone()?.fit ?? 1);
            reportCursor(session, message.x / shrunk, message.y / shrunk);
        } else if (message.action === "up") {
            probeSelect();
        }
    };

    const keys = async (message: Extract<ScreencastClientMessage, { type: "text" | "key" }>): Promise<void> => {
        // A typed character is a few hundred bytes of video, far below motion: without this it stays under the still.
        stills.noteAction();
        // On the display when asked (Chromium's find bar) or when a native menu has the keyboard; on the page otherwise,
        // where a CDP key event lands whatever the browser itself has focused and arrives as exact text.
        if (message.raw === true || selectFocused) {
            if (message.type === "text") {
                input.type(message.text);
            } else {
                input.key(chordOf(message));
            }
        } else if (session !== undefined) {
            await dispatchInput(session, message).catch((error: unknown) => onError(errorMessage(error)));
        }
        if (message.type === "key") {
            // Tab and Escape move focus into and out of controls; the next keystroke must know where it is.
            probeSelect();
        }
    };

    return {
        page: () => current,
        bind: async (page) => {
            // The owner picked a tab: brought in front for real, since the picture is the display and shows only that.
            await page.bringToFront().catch(() => undefined);
            await attach(page, "picked");
        },
        setPaused: async (next) => {
            if (paused === next) {
                return;
            }
            paused = next;
            // Pausing kills the encoder, since an idle one still costs a core; resuming starts fresh with a keyframe.
            stills.setPaused(next);
            if (next) {
                cast?.stop();
                cast = undefined;
            } else {
                run();
            }
        },
        input: async (message) => {
            if (message.type === "mouse") {
                mouse(message);
            } else if (message.type === "text" || message.type === "key") {
                await keys(message);
            } else if (message.type === "resize") {
                // The window is sized to the client's box, then the picture refits to it; a phone defers the box.
                await sizing.resize(message);
            } else if (message.type === "emulate") {
                const asked = askedDevice(message);
                if (asked !== "invalid") {
                    await sizing.emulate(asked);
                }
            } else if (message.type === "keyframe") {
                gate.askKey();
            } else if (message.type === "newTab") {
                const page = await openTab(context, message.url);
                if (page !== undefined) {
                    await attach(page, "newTab");
                }
            } else if (isSteer(message)) {
                steer(current, message);
            }
        },
        selection: async () => (current === undefined ? "" : readSelection(current)),
        // The native menu is in the picture and XTEST clicks it, so nothing ever asks for this here.
        chooseOption: async () => {},
        capture: async (rect, picture) => (region === undefined ? undefined : captureRegion(display, region, rect, picture)),
        stop: async () => {
            stopped = true;
            log(counts, "live view: stopped");
            clearInterval(ticker);
            unwatchFront?.();
            context.off("page", follow);
            gate.stop();
            cast?.stop();
            cast = undefined;
            stills.stop();
            input.stop();
            // The phone was this socket's, not the browser's: the agent's own next use finds the page as it was.
            await sizing.stop();
            const open = session;
            session = undefined;
            await open?.detach().catch(() => undefined);
        },
    };
};

// Both coordinates finite, or the event names no point on the display: a client that cannot measure its picture
// sends null, and `Math.round(null)` is 0, which replays as a real click in the top-left corner.
const aimed = (message: MouseMessage): boolean => Number.isFinite(message.x) && Number.isFinite(message.y);

// Where a wheel lands: the page's session, absent while a native menu has the keyboard (and so the wheel), and the page's
// own CSS pixels per picture pixel (the display's scale, a phone's shrinking).
interface WheelTarget {
    readonly session: CDPSession | undefined;
    readonly shrunk: number;
}

// A pointer event, in the picture's own coordinates, moved to the display's by the region's origin: the space the grab
// and XTEST share. A wheel scrolls the page through CDP by its exact pixel deltas, so a trackpad scrolls as smoothly as
// it would locally, not awaited, so a page mid-navigation never holds the next input; X knows only whole notches, which
// a native menu (a <select> with the keyboard) gets, counted in the page's CSS pixels.
const pointer = (input: XInput, message: MouseMessage, region: Region, wheel: WheelTarget): void => {
    if (!aimed(message)) {
        return;
    }
    const x = message.x + region.x;
    const y = message.y + region.y;
    if (message.action === "wheel" && wheel.session !== undefined) {
        // allow(silent-catch): a page gone mid-scroll has nothing left to scroll, and one dropped step is all it costs.
        void dispatchWheel(wheel.session, message, wheel.shrunk).catch(() => undefined);
        return;
    }
    if (message.action === "wheel") {
        input.wheel(x, y, (message.deltaX ?? 0) / wheel.shrunk, (message.deltaY ?? 0) / wheel.shrunk);
        return;
    }
    if (message.action === "move") {
        input.move(x, y);
        return;
    }
    // Double click is replayed as two clicks, since X has no clickCount field, same as a real mouse.
    const repeat = message.action === "down" ? Math.min(3, Math.max(1, message.clickCount ?? 1)) : 1;
    for (let index = 0; index < repeat; index++) {
        if (message.action === "down") {
            input.down(x, y, message.button);
        } else {
            input.up(x, y, message.button);
        }
    }
};

// Modifiers join a keysym with plus signs (xdotool syntax); names mostly match the DOM's, letters pass through.
// The zoom chords' characters are keysyms by name (`ctrl+equal`), since xdotool reads `=` as no key at all.
const XKEYS: Record<string, string> = {
    Enter: "Return",
    Backspace: "BackSpace",
    Delete: "Delete",
    Escape: "Escape",
    Tab: "Tab",
    " ": "space",
    "=": "equal",
    "+": "plus",
    "-": "minus",
};

export const chordOf = (message: { readonly key: string; readonly ctrl?: boolean; readonly shift?: boolean; readonly alt?: boolean }): string => {
    const held = [message.ctrl === true ? "ctrl" : undefined, message.alt === true ? "alt" : undefined, message.shift === true ? "shift" : undefined];
    return [...held.filter((name) => name !== undefined), XKEYS[message.key] ?? message.key].join("+");
};

const startFramesView = async (context: BrowserContext, sink: Sink, onError: (reason: string) => void): Promise<LiveView> => {
    // The phone the owner asked for, while they ask: put on every page the screencast binds, taken off every page it
    // lets go. CDP input is in the picture's pixels whatever the scale, so only the page-side reads below are rescaled.
    let phone: Phone | undefined;
    const cast: Screencast = await startScreencast(context, (frame) => sink.send(encodeFrame(frame)), {
        bound: async (session) => {
            if (phone !== undefined) {
                await putPhoneOn(session, phone);
            }
        },
        unbinding: async (session, page) => {
            if (phone !== undefined) {
                await takePhoneOff(session, page);
            }
        },
        sharp: () => phone === undefined,
    });
    // Cursor shape is asked for here, since a compositor surface has none; reported as it changes.
    const reportCursor = cursorReporter((cursor) => sink.send(JSON.stringify({ type: "cursor", cursor })));
    // The picture's size: the fixed viewport (VIEW_WIDTH × VIEW_HEIGHT), or the fitted phone, which is exactly what
    // Chromium's frames of it measure.
    const announce = (): void => {
        const size = phone?.size ?? PHONE_BOX;
        sink.send(JSON.stringify({ type: "ready", kind: "frames", width: size.width, height: size.height, scale: 1 } satisfies LiveReady));
    };
    announce();
    // Through the screencast, which keeps the change clear of a still capture that would undo it (Screencast.dress).
    const emulate = async (asked: Device | undefined): Promise<void> => {
        if (asked === undefined && phone === undefined) {
            return;
        }
        const next = asked === undefined ? undefined : phoneFor(asked, PHONE_BOX);
        phone = next;
        // allow(silent-catch): a page that closed under the change is followed by the next one, which is dressed then.
        await cast.dress((session, page) => (next === undefined ? takePhoneOff(session, page) : putPhoneOn(session, next))).catch(() => undefined);
        announce();
    };
    // A pointer or keystroke to the page's CDP session, and what the surface owes after it.
    const dispatch = async (message: ScreencastClientMessage): Promise<void> => {
        const session = cast.attached();
        if (session === undefined) {
            return;
        }
        // Told before the dispatch, or the answering frame reads as a camera shake and gets dropped.
        cast.noteInput();
        await dispatchInput(session, message).catch((error: unknown) => onError(errorMessage(error)));
        if (message.type !== "mouse") {
            return;
        }
        const fit = phone?.fit ?? 1;
        if (message.action === "move") {
            // Fire-and-forget and throttled, so the cursor shape never blocks the next input; asked in the page's own
            // CSS pixels, a phone's shrinking undone.
            reportCursor(session, message.x / fit, message.y / fit);
        } else if (message.action === "up") {
            // A click may open a drop-down no frame shows, since Chromium draws it outside the page.
            const page = cast.page();
            // allow(silent-catch): a page that closed under the click has no drop-down to show, so none is sent.
            const menu = page === undefined ? undefined : await readSelect(page).catch(() => undefined);
            // Anchored in the picture's pixels, which a phone shrinks from the page's.
            const placed =
                menu === undefined
                    ? null
                    : { ...menu, rect: { x: menu.rect.x * fit, y: menu.rect.y * fit, width: menu.rect.width * fit, height: menu.rect.height * fit } };
            sink.send(JSON.stringify({ type: "select", menu: placed }));
        }
    };
    return {
        page: () => cast.page(),
        bind: (page: Page) => cast.bind(page, true),
        setPaused: (paused: boolean) => cast.setPaused(paused),
        input: async (message: ScreencastClientMessage) => {
            if (message.type === "newTab") {
                await openTab(context, message.url);
            } else if (message.type === "emulate") {
                const asked = askedDevice(message);
                if (asked !== "invalid") {
                    await emulate(asked);
                }
            } else if (isSteer(message)) {
                steer(cast.page(), message);
            } else if (message.type !== "resize" && message.type !== "keyframe") {
                // A compositor surface is photographed whole at its fixed size: a resize or a keyframe is nothing here.
                await dispatch(message);
            }
        },
        selection: async () => {
            const page = cast.page();
            return page === undefined ? "" : readSelection(page);
        },
        chooseOption: async (index: number) => {
            const page = cast.page();
            if (page !== undefined) {
                await applySelect(page, index);
            }
        },
        // No display behind this picture: the page's compositor is asked for the rectangle.
        capture: async (rect: PictureRect, picture: PictureSize) => {
            const session = cast.attached();
            const bytes = session === undefined ? undefined : await captureFromPage(session, rect, picture);
            return bytes === undefined ? undefined : { bytes, mime: "image/png" };
        },
        stop: () => cast.stop(),
    };
};

export interface LiveViewOptions {
    // The window's own word on which tab it has in front, and a way to hear when that changes (browser-sessions.ts):
    // what the video path follows for a window the browsers list holds, so every viewer and the tab strip agree.
    readonly front?: { readonly page: () => Page | undefined; readonly watch: (changed: () => void) => () => void } | undefined;
    // The browser's DevTools HTTP endpoint (http://127.0.0.1:<port>), asked each second (front-tab.ts) where there is no
    // `front` to follow. Without either the picture follows only what the view itself opens, binds and loses.
    readonly endpoint?: string | undefined;
    // Debug lines from the video path: each tab the picture follows and why, and what it sent and dropped when it
    // stops. Absent logs nothing.
    readonly log?: ((fields: Record<string, unknown>, message: string) => void) | undefined;
    // The viewer can dial a media socket (`media=1` on its socket's query): only such a viewer is handed one, since an
    // editor from before castd would be left with no picture at all.
    readonly media?: boolean | undefined;
    // The viewer may watch and not drive: its media token says so, and castd ignores its input.
    readonly readOnly?: boolean | undefined;
}

// Shows `context` on `sink`, the best way its browser allows: on a media socket of its own when castd serves its
// display (media-view.ts: this socket then carries no picture), else as video off the display, else as frames. `key`
// names the display it was allocated under; this only asks whether one exists, since starting one now would put it on
// a display the browser isn't. A castd that will not come up leaves the window on the video path.
export const startLiveView = async (
    context: BrowserContext,
    key: string,
    sink: Sink,
    onError: (reason: string) => void,
    options: LiveViewOptions = {},
): Promise<LiveView> => {
    const display = displayOf(key);
    if (display === undefined) {
        return startFramesView(context, sink, onError);
    }
    const media = options.media === true && castdAvailable() ? await startMediaView(context, key, display, sink, options) : undefined;
    return media ?? startVideoView(context, display, sink, onError, options);
};
