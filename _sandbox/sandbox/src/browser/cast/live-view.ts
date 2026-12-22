import type { BrowserViewClientMessage, PictureRect, PictureSize } from "@intentic/sandbox-contract/browser-wire";
import type { BrowserContext, CDPSession, Page } from "playwright";
import sharp from "sharp";
import { castdMediaKey } from "../media/castd.js";
import { castWindow, type CastWindow } from "../media/cast-window.js";
import { handOutTokens } from "../media/media-token.js";
import { frontTab } from "../state/front-tab.js";
import type { Display } from "./display.js";
import { type Device, putPhoneOn, takePhoneOff } from "./emulation.js";
import { followPicture } from "./picture-follow.js";
import { askedDevice, isSteer, openTab, readSelection, steer } from "./view-steering.js";

/* One live browser window over one socket. Its picture, sound, pointer, keys and clipboard travel on a media socket of
   the window's own, castd's: the socket here sends `media {path, token, expiresAt}` and no picture. What drives the
   browser as a program stays here: which tab is in front, addresses and history, new tabs, the selection, a phone, and
   a still of what a person points at. The chrome is the client's (tabs, address bar, navigation), fed by the session
   (browser-view.ts); the picture carries the page alone.

   Or a phone (emulation.ts): castd pins the screen at the device's size and the page wears the device, so the picture is
   the device's screen alone. The viewer's box is ignored while the device decides the size, and asked again when the
   phone comes off. Taken off when the view stops, whatever the client did.

   castd is the one way a window is shown, so a window it cannot show is refused in words the viewer reads. Until
   2026-12-22 one without it was filmed off its display by ffmpeg with xdotool for hands, and one without a display was
   photographed by its compositor: two more pictures with sizing and input of their own, which kept undoing castd's (a
   window they had sized was found out of fullscreen, and its castd restarted without end). */

// Socket-shaped, so this module never imports hono. Both routes hand it their `ws`.
export interface Sink {
    readonly send: (data: string) => void;
}

export interface LiveView {
    // What the picture is of, for clipboard/address; undefined before the first page or after the last closes.
    readonly page: () => Page | undefined;
    readonly bind: (page: Page) => Promise<void>;
    // A navigation, a new tab, a phone, a fresh token, or whether anyone sees the view (`pause`, `resume`). Pointer, keys and the box are castd's, on the media socket: one
    // sent here is dropped.
    readonly input: (message: BrowserViewClientMessage) => Promise<void>;
    readonly selection: () => Promise<string>;
    // A sharp still of `rect` of the picture, in its own pixels of a picture `picture` big (what a person pointing hands
    // an agent): off castd's picture, so the page is not touched. Undefined when none could be taken.
    readonly capture: (rect: PictureRect, picture: PictureSize) => Promise<Still | undefined>;
    readonly stop: () => Promise<void>;
}

// An image and its type.
export interface Still {
    readonly bytes: Buffer;
    readonly mime: string;
}

export interface LiveViewOptions {
    // The window's own word on which tab it has in front, and a way to hear when that changes (browser-sessions.ts):
    // what the picture follows for a window the browsers list holds, so every viewer and the tab strip agree.
    readonly front?: { readonly page: () => Page | undefined; readonly watch: (changed: () => void) => () => void } | undefined;
    // The browser's DevTools HTTP endpoint (http://127.0.0.1:<port>), asked each second (front-tab.ts) where there is no
    // `front` to follow. Without either the picture follows only what the view itself opens, binds and loses.
    readonly endpoint?: string | undefined;
    // The viewer may watch and not drive: its media token says so, and castd ignores its input.
    readonly readOnly?: boolean | undefined;
}

// Why a window has no live picture, in words for whoever opened it: sent as the socket's `error`, which every editor
// shows in the picture's place.
export interface Refusal {
    readonly refusal: string;
}

/**
 * Refuses a viewer that did not ask for a media socket (`media=1` on its socket's query), undefined for one that did: an
 * editor asks without it once its media socket never opened or its browser could not play the stream
 * (screencastMedia.ts), as one from before castd always did.
 */
export const refuseWithoutMedia = (params: URLSearchParams): Refusal | undefined =>
    params.get("media") === "1" ? undefined : { refusal: "This page could not open the connection the live picture comes over, or could not play it. Reload the page to try again." };

export const NO_CASTD: Refusal = { refusal: "This sandbox's image does not have castd, which shows its windows live. Update the sandbox to a newer image." };
export const CASTD_SILENT: Refusal = { refusal: "The live picture did not start (castd is not answering). Open it again to retry." };
const NO_DISPLAY: Refusal = { refusal: "This browser runs without a display, so there is no live picture of it." };

// The page the picture follows, with its session: what a phone is put on.
interface Shown {
    readonly page: Page;
    readonly session: CDPSession;
}

// The window kept as castd's picture is made of it: covering its screen, and dressed as a phone while one is asked for.
interface Screen {
    readonly arrived: () => Promise<void>;
    readonly leaving: (shown: Shown) => Promise<void>;
    readonly emulate: (device: Device | undefined) => Promise<void>;
    readonly cover: () => Promise<void>;
    readonly stop: () => Promise<void>;
}

const keepScreen = (window: CastWindow, shown: () => Shown | undefined): Screen => {
    let phone: Device | undefined;
    let wearer: Shown | undefined;
    const dress = async (): Promise<void> => {
        const at = shown();
        if (phone === undefined || at === undefined || wearer?.page === at.page) {
            return;
        }
        // allow(silent-catch): a page closed under the phone is followed by the next one, dressed then.
        await putPhoneOn(at.session, phone).catch(() => undefined);
        wearer = at;
    };
    const undress = async (): Promise<void> => {
        const worn = wearer;
        wearer = undefined;
        // allow(silent-catch): a page that closed while dressed has nothing left to take off.
        await (worn === undefined ? undefined : takePhoneOff(worn.session, worn.page).catch(() => undefined));
    };
    // A window someone took out of fullscreen (Esc held, the menu's "Exit full screen") would show its toolbar in the
    // picture, wherever it was left: it is put back, and fitted to the screen again. On every look at the picture, its
    // page's arrival included, since a window left so before the view opened moves nothing that would set off a look.
    const cover = async (): Promise<void> => {
        const at = shown();
        // allow(silent-catch): a page gone mid-read has no window to put back; the next look asks again.
        const target = await at?.session.send("Browser.getWindowForTarget").catch(() => undefined);
        if (at === undefined || target === undefined || target.bounds.windowState === "fullscreen") {
            return;
        }
        // allow(silent-catch): as above, a window closed between the read and the change.
        await at.session.send("Browser.setWindowBounds", { windowId: target.windowId, bounds: { windowState: "fullscreen" } }).catch(() => undefined);
        await window.fit();
    };
    return {
        arrived: async () => {
            await cover();
            await dress();
        },
        leaving: async (left) => {
            if (wearer?.page === left.page) {
                await undress();
            }
        },
        emulate: async (device) => {
            await undress();
            phone = device;
            await window.phone(device === undefined ? undefined : { width: device.width, height: device.height });
            await dress();
        },
        cover,
        stop: async () => {
            if (phone !== undefined) {
                phone = undefined;
                await undress();
                await window.phone(undefined);
            }
        },
    };
};

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

// What a pointed-at part of the picture is encoded at: an agent reads it once and closely.
const CAPTURE_QUALITY = 95;

// `rect` of castd's picture as it is now, at its own pixels: the same share of it as `rect` is of the picture the
// viewer measured it on, kept inside it and at least two pixels each way.
const stillOf = async (window: CastWindow, rect: PictureRect, picture: PictureSize): Promise<Still | undefined> => {
    const shot = picture.width > 0 && picture.height > 0 ? await window.castd.control.screenshot() : undefined;
    if (shot === undefined) {
        return undefined;
    }
    const whole = sharp(shot.png);
    const { width, height } = await whole.metadata();
    const left = clamp(Math.round((rect.x * width) / picture.width), 0, width - 2);
    const top = clamp(Math.round((rect.y * height) / picture.height), 0, height - 2);
    const part = {
        left,
        top,
        width: clamp(Math.round((rect.width * width) / picture.width), 2, width - left),
        height: clamp(Math.round((rect.height * height) / picture.height), 2, height - top),
    };
    return { bytes: await whole.extract(part).webp({ quality: CAPTURE_QUALITY }).toBuffer(), mime: "image/webp" };
};

// Watches a window only while its view is seen. The media socket pauses castd itself; what this side reads of the window
// (its screen, whether it covers it, its tab in front) waits until the view is seen again, and is read at once then
// (`again`).
const whileSeen = (window: CastWindow, again: () => Promise<void>) => {
    let stopped = false;
    let unwatch: (() => void) | undefined = window.watch();
    const leave = (): void => {
        unwatch?.();
        unwatch = undefined;
    };
    return {
        seen: (): boolean => unwatch !== undefined,
        setPaused: async (paused: boolean): Promise<void> => {
            if (paused) {
                leave();
            } else if (!stopped && unwatch === undefined) {
                unwatch = window.watch();
                await again();
            }
        },
        stop: (): void => {
            stopped = true;
            leave();
        },
    };
};

const viewOf = (context: BrowserContext, window: CastWindow, display: string, sink: Sink, options: LiveViewOptions, firstFront: Page | undefined): LiveView => {
    let stopped = false;
    let current: Page | undefined;
    let session: CDPSession | undefined;
    const shown = (): Shown | undefined => (current === undefined || session === undefined ? undefined : { page: current, session });
    const screen = keepScreen(window, shown);

    const tokens = handOutTokens(window, castdMediaKey(), (text) => sink.send(text), () => options.readOnly === true);
    const watched = whileSeen(window, async () => {
        await screen.cover();
        await followFront();
    });

    const attach = async (page: Page): Promise<void> => {
        if (stopped || current === page) {
            return;
        }
        const left = shown();
        current = page;
        session = undefined;
        if (left !== undefined) {
            await screen.leaving(left);
            // allow(silent-catch): detaching from a page already gone.
            await left.session.detach().catch(() => undefined);
        }
        // allow(silent-catch): a page that closed as it was picked has no session; the follow finds the next one.
        const next = await context.newCDPSession(page).catch(() => undefined);
        if (next === undefined || current !== page || stopped) {
            // allow(silent-catch): detaching from a page already gone.
            await next?.detach().catch(() => undefined);
            return;
        }
        session = next;
        following.attached(next);
        await screen.arrived();
    };

    // The tab Chromium shows, followed so the phone and the stills are of the page seen.
    const followFront = async (): Promise<void> => {
        const before = current;
        const fronted = options.front === undefined ? await frontTab(context, options.endpoint) : options.front.page();
        const front = fronted ?? (before === undefined || before.isClosed() ? context.pages().at(-1) : undefined);
        if (front !== undefined && !stopped && current === before) {
            await attach(front);
        }
    };
    const opened = (page: Page): void => void attach(page);
    context.on("page", opened);
    // The tab in front, and the window kept over its screen, followed on what says they changed.
    const following = followPicture({ display, refit: () => screen.cover(), followFront, watchFront: options.front?.watch, endpoint: options.endpoint, active: watched.seen });
    void (firstFront === undefined ? followFront() : attach(firstFront));

    return {
        page: () => current,
        bind: async (page) => {
            // Brought in front for real: the picture is the display, and shows only that.
            // allow(silent-catch): a tab closed as it was picked cannot come in front, and the view follows the next.
            await page.bringToFront().catch(() => undefined);
            await attach(page);
        },
        input: async (message) => {
            if (message.type === "newTab") {
                const page = await openTab(context, message.url);
                if (page !== undefined) {
                    await attach(page);
                }
            } else if (message.type === "emulate") {
                const asked = askedDevice(message);
                if (asked !== "invalid") {
                    await screen.emulate(asked);
                }
            } else if (message.type === "media") {
                // The viewer must dial again and its token lapsed: a fresh one now, not at the next refresh.
                tokens.send();
            } else if (message.type === "pause" || message.type === "resume") {
                await watched.setPaused(message.type === "pause");
            } else if (isSteer(message)) {
                steer(current, message);
            }
        },
        selection: async () => (current === undefined ? "" : readSelection(current)),
        capture: (rect, picture) => stillOf(window, rect, picture),
        stop: async () => {
            stopped = true;
            tokens.stop();
            following.stop();
            watched.stop();
            context.off("page", opened);
            await screen.stop();
            const open = session;
            session = undefined;
            // allow(silent-catch): detaching from a page already gone.
            await open?.detach().catch(() => undefined);
        },
    };
};

/**
 * Shows `context` to `sink`'s viewer, or says why it cannot. `display` is the one the browser was started on, allocated
 * under `key` (display.ts); undefined for a headless one.
 */
export const startLiveView = async (
    context: BrowserContext,
    key: string,
    display: Display | undefined,
    sink: Sink,
    options: LiveViewOptions = {},
): Promise<LiveView | Refusal> => {
    if (display === undefined) {
        return NO_DISPLAY;
    }
    const window = castWindow(key, display);
    if (window === undefined) {
        return NO_CASTD;
    }
    const firstFront = options.front?.page() ?? (await frontTab(context, options.endpoint)) ?? context.pages().at(-1);
    return (await window.ready()) ? viewOf(context, window, display.name, sink, options, firstFront) : CASTD_SILENT;
};
