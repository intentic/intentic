import { errorMessage } from "@intentic/base/errors";
import type { BrowserViewClientMessage } from "@intentic/sandbox-contract/browser-wire";
import { type BrowserSession, BrowserSessionSchema } from "@intentic/sandbox-contract/schemas/terminal";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, onScopeDispose, ref, type Ref, watch } from "vue";
import { z } from "zod";
import type { PasteEvent } from "../../models/browsers/inputSink";
import { mediaInput, viewInput, type InputPort, type ViewInputOptions } from "../../models/browsers/inputWire";
import type { BrowserCommand } from "../../models/browsers/keyIntent";
import { liveInput, type LiveInput } from "../../models/browsers/liveInput";
import { pointerFrame, type PointerAction } from "../../models/browsers/pointerFrame";
import type { Point } from "../../models/browsers/touchGestures";
import { selectionCopy } from "../../models/browsers/selectionCopy";
import type { MediaPicture } from "../../models/browsers/media/mediaPicture";
import type { Box } from "../../models/browsers/boxAsker";
import { type PaintedPicture, type ScreencastMessage, useScreencast } from "../../models/browsers/useScreencast";
import { socketUrl as wsSocketUrl } from "../../client/sandbox/streams/wsTicket";
import type { RunnerOpenViewInput } from "@intentic/sandbox-contract/schemas/runner-views";
import { runnerSocketUrl } from "../../models/runners/runnerViews";
import { runnerViewOf } from "./browsersQuery";
import { useLineWithElapsed } from "../../components/progress/useProgress";
import { viewAsks, type PointQuestions } from "./pointing/viewAsks";

// One live view of the agent's browser over /system/browser-view. Its `media` names castd's media socket, which carries
// the picture, sound and input (useScreencast.ts, which also reads the picture an older daemon sends here), and this
// socket keeps the tabs, addresses, dialogs and the phone. Kind and geometry always come off the wire. The chrome around the picture
// is the pane's own, steered by the verbs below. No scrollback to preserve like a terminal, so this is plain reactive
// state, and nothing is sent to the page until the user takes control.

// compat(daemon<1.468.0): an open <select> a browser without a display reported, since no picture of the page shows it.
const SelectMenuSchema = z.object({
    options: z.array(z.object({ label: z.string(), disabled: z.boolean() })).readonly(),
    selected: z.number(),
    rect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
});
export type SelectMenu = z.infer<typeof SelectMenuSchema>;

export interface BrowserView {
    // The window whole (its tabs, the one in front, a dialog), as its own socket last sent it: newer than the browsers
    // list whenever its `seq` is higher. Undefined until the socket says, and from a sandbox too old to.
    readonly session: Ref<BrowserSession | undefined>;
    // Which picture this is, so the pane mounts its canvas; undefined until castd's `hello` (or an older `ready`).
    readonly kind: Ref<"video" | "frames" | "media" | undefined>;
    // The media path: its canvas, sound, stats and cursor, while `kind` is `media`.
    readonly media: MediaPicture | undefined;
    // Remote geometry pointer coordinates map onto (the page's viewport, in the display's pixels on video); off the
    // wire, never assumed.
    readonly viewWidth: Ref<number>;
    readonly viewHeight: Ref<number>;
    // Display pixels per CSS pixel of the picture: shown at width/scale CSS px, the page is 1:1.
    readonly viewScale: Ref<number>;
    // The video frame as painted, which trails viewWidth/viewHeight while a new stream's first frame decodes: what the
    // pane sizes the picture by and colours the stage around it with (pictureFit.ts).
    readonly picture: PaintedPicture;
    // Where the video and its still paint; the pane hands its canvases over on mount, nothing else uses them. Null is
    // the pane's canvases going away, which is how a template ref reads once unmounted.
    readonly attachCanvases: (video: HTMLCanvasElement | null, still: HTMLCanvasElement | null) => void;
    // What to say while there's no picture: connecting, reconnecting, or why there never will be one.
    readonly status: Ref<string | undefined>;
    // When the current wait for a picture began (connecting, the first frame, a reconnect, a retried session); undefined
    // once one lands, or once `status` says why none ever will. What the pane's "so far" counts from.
    readonly waitingSince: Ref<number | undefined>;
    // `status` with how long that wait has run once it outlasts a blip ("Reconnecting… · 1m 5s"), for the pane's line.
    readonly statusWithElapsed: ComputedRef<string | undefined>;
    // True while the user's input is being forwarded; off by default.
    readonly driving: Ref<boolean>;
    // CSS cursor from the daemon or castd: the picture carries no pointer, the pane draws the local one in this shape.
    readonly cursor: Readonly<Ref<string>>;
    // Stream a specific page instead of following the agent; brings it in front.
    readonly bindPage: (pageId: string) => void;
    // A native <select> renders outside the page, so no frame shows it; the daemon reports options instead.
    readonly select: Ref<SelectMenu | undefined>;
    readonly chooseOption: (index: number) => void;
    readonly closeSelect: () => void;
    // No-op unless `driving`, so taking control is a state flip, not a listener rebuild; no window where a
    // half-attached pane double-handles events.
    readonly onMouseMove: (event: MouseEvent, frame: HTMLElement) => void;
    readonly onMouseDown: (event: MouseEvent, frame: HTMLElement) => void;
    readonly onMouseUp: (event: MouseEvent, frame: HTMLElement) => void;
    // Exact pixel deltas, a frame at a time, nothing rounded away (wheelSteps.ts).
    readonly onWheel: (event: WheelEvent, frame: HTMLElement) => void;
    // The keyboard's hidden field (inputSink.ts). The chrome's own verbs (keyIntent's `command`) go to `onCommand`, which
    // the pane answers with its tabs and address bar; the page's keys go to the browser.
    readonly onKeyDown: (event: KeyboardEvent, onCommand?: (command: BrowserCommand) => void) => void;
    // What an input method, an emoji panel, dictation or a phone's keyboard commits into the field.
    readonly onBeforeInput: (event: InputEvent) => void;
    readonly onInput: (event: Event) => void;
    readonly onCompositionUpdate: LiveInput[`onCompositionUpdate`];
    readonly onCompositionEnd: (event: CompositionEvent) => void;
    // Left to the host: the remote clipboard is the sandbox's own, and the host's paste event carries the real one.
    readonly onPaste: (event: PasteEvent) => void;
    // A finger on the stage (touchGestures.ts): `surface` is the box a pinch magnifies.
    readonly onTouch: LiveInput[`onTouch`];
    // The stage changed size under a picture that kept its own (a phone's keyboard).
    readonly refit: LiveInput[`refit`];
    readonly resetZoom: LiveInput[`resetZoom`];
    // A key from the row over a phone's keyboard, and the modifiers it arms for the next one typed.
    readonly pressKey: LiveInput[`pressKey`];
    readonly armed: LiveInput[`armed`];
    // The picture lost the keyboard: every button and key held for the person is let go.
    readonly releaseInput: () => void;
    // A pinch's magnification of the picture here, as the surface's style; undefined at rest.
    readonly zoom: LiveInput[`zoom`];
    // Trackpad mode for a finger, and its cursor in client pixels while on.
    readonly trackpad: Ref<boolean>;
    readonly setTrackpad: (on: boolean) => void;
    readonly trackpadCursor: Ref<Point | undefined>;
    // Chromium's own zoom of the page, by its own chords on the display.
    readonly zoomPage: (step: `in` | `out` | `reset`) => void;
    // The tab the picture shows, or the one `pageId` names: a tab the picture may not be on yet (one just opened).
    readonly navigate: (url: string, pageId?: string) => void;
    readonly back: () => void;
    readonly forward: () => void;
    readonly reload: () => void;
    readonly stop: () => void;
    readonly newTab: (url?: string) => void;
    readonly closeTab: (pageId: string) => void;
    // Chromium's own find bar: opened on the display, and fed every keystroke there until Escape or a click.
    readonly find: () => void;
    // The picture box's size in CSS px; the daemon sizes the browser window so the viewport is exactly that.
    readonly requestSize: (width: number, height: number) => void;
    // Renders the page as a phone would (its CSS viewport, a touch screen, its user agent), or as itself again with
    // none. While a device is set, the device decides the picture's size and `requestSize` waits.
    readonly emulate: (device: EmulatedDevice | undefined) => void;
    // Answers the dialog the session lists; `text` is a prompt's reply.
    readonly answerDialog: (accept: boolean, text?: string) => void;
    // Point mode (pointing/): the element at a point of the picture, and a still of part of it, in the picture's own
    // pixels; undefined when the sandbox did not answer. Asked whether or not the person drives, since neither touches
    // the page.
    readonly inspect: PointQuestions[`inspect`];
    readonly capture: PointQuestions[`capture`];
}

// What `emulate` asks the daemon to render as: a phone's CSS viewport in portrait, as a touch screen, under its UA.
export interface EmulatedDevice {
    readonly width: number;
    readonly height: number;
    readonly mobile: boolean;
    readonly userAgent?: string | undefined;
}

export interface BrowserViewOptions {
    // Whether anyone can see the picture (its tab in front, its view not parked): the daemon stops sending frames while
    // not, as it does for a hidden document, and resumes one frame away.
    readonly visible?: Ref<boolean>;
    // The window belongs to someone else (an agent) and has a size of its own, which this screen is too small to take
    // from it: it is asked for the stage's only while the person drives, and given its own back when they are done.
    readonly borrowed?: Ref<boolean>;
    // A finger tapped the picture while the person only watches.
    readonly onWatchTap?: () => void;
    // Whether a phone's on-screen keyboard is what types.
    readonly soft?: () => boolean;
    // What a runner's window's picture is opened with (`runners.openView`), undefined for this sandbox's own; read at
    // every dial, since a ticket opens one socket.
    readonly runnerView?: (name: string) => RunnerOpenViewInput | undefined;
    // Where a runner's view socket dials, given what it is opened with; a test's to replace.
    readonly runnerUrl?: (input: RunnerOpenViewInput) => Promise<string | undefined>;
}

// The window a `state` message carries, if it is the one this view watches; anything else is not this view's to show.
const windowOf = (message: ScreencastMessage, name: string | undefined): BrowserSession | undefined => {
    const parsed = BrowserSessionSchema.safeParse(message[`session`]);
    return parsed.success && parsed.data.name === name ? parsed.data : undefined;
};

// Whether two devices render a page the same way; none is the page as itself.
const sameDevice = (next: EmulatedDevice | undefined, device: EmulatedDevice | undefined): boolean =>
    next === device ||
    (next !== undefined &&
        device !== undefined &&
        next.width === device.width &&
        next.height === device.height &&
        next.mobile === device.mobile &&
        next.userAgent === device.userAgent);

// Authenticated wss URL, or undefined if unreachable/not signed in; base and token are read together after the
// token await, from one active-sandbox snapshot.
const socketUrl = (name: string): Promise<string | undefined> => wsSocketUrl(`/system/browser-view`, { session: name });

// The pane's one line and how long it has been a wait. A line that is still a wait (a connect, the first frame, a retry
// after a drop) keeps the start of the wait under way, since a retry is the same wait to the reader; a picture, or a
// line saying why there will never be one, ends it. `restart` begins a new wait outright, for a switch to another browser.
const statusLine = (first: string) => {
    const status = ref<string | undefined>(first);
    const waitingSince = ref<number | undefined>(Date.now());
    return {
        // What the view hands its pane.
        line: { status, waitingSince, statusWithElapsed: useLineWithElapsed(status, waitingSince) } satisfies Pick<
            BrowserView,
            `status` | `waitingSince` | `statusWithElapsed`
        >,
        say: (text: string | undefined, waiting: boolean): void => {
            status.value = text;
            waitingSince.value = waiting ? (waitingSince.value ?? Date.now()) : undefined;
        },
        restart: (text: string | undefined): void => {
            status.value = text;
            waitingSince.value = text === undefined ? undefined : Date.now();
        },
    };
};

// The person's input on the view socket (inputWire.ts). Keys go raw to the display while Chromium's find bar has them,
// until an Escape closes it or a press puts the keyboard back on the page; handing the wheel back lets go of whatever
// the person still held, and nothing else is sent once they stop driving.
const viewSocketInput = (options: {
    readonly send: (message: BrowserViewClientMessage) => void;
    // The media socket while it carries the picture: then input goes there, in its own vocabulary, and castd types it.
    readonly media: () => InputPort | undefined;
    readonly driving: Ref<boolean>;
    readonly copy: NonNullable<ViewInputOptions[`copy`]>;
    readonly raw: { readonly on: () => boolean; readonly off: () => void };
    readonly size: () => { readonly width: number; readonly height: number };
    readonly onWatchTap: BrowserViewOptions[`onWatchTap`];
    readonly soft: BrowserViewOptions[`soft`];
}): LiveInput => {
    const { raw } = options;
    const viewPort = viewInput(options.send, { raw: raw.on, copy: options.copy });
    const port: InputPort = {
        send: (message) => {
            (options.media() ?? viewPort).send(message);
            if (raw.on() && message.type === `key` && message.key === `Escape`) {
                raw.off();
            }
        },
    };
    // Synchronous, so a hand-back within the tick it was taken in is not read as no change at all.
    watch(
        options.driving,
        (now, before) => {
            if (before && !now) {
                port.send({ type: `releaseAll` });
            }
        },
        { flush: `sync` },
    );
    return liveInput({ port, driving: options.driving, size: options.size, onPress: raw.off, onWatchTap: options.onWatchTap, soft: options.soft });
};

// Chromium's zoom chords, sent to the display so the browser itself zooms the page as it would under a local Ctrl+=.
const ZOOM_CHORDS = { in: `=`, out: `-`, reset: `0` } as const;

// A chord for Chromium itself (its find bar, its zoom): on the media socket a key castd types on the display, on the
// view socket a raw key the daemon sends there. Answers whether the media socket took it.
const chromeChord = (media: MediaPicture | undefined, send: (message: BrowserViewClientMessage) => void, key: string): boolean => {
    if (media?.live.value === true) {
        media.send({ type: `key`, key, ctrl: true });
        return true;
    }
    send({ type: `key`, key, ctrl: true, raw: true });
    return false;
};

// The tab a `state` says the window has in front, as the media path's stills know it: window and page.
const frontKey = (window: BrowserSession): string | undefined => {
    const page = window.pages.find((candidate) => candidate.active);
    return page === undefined ? undefined : `${window.name}\n${page.id}`;
};

// The size of a window this view borrows (`borrowed`): remembered as the window first showed it, before anything was
// asked, and given back once the person lets go of the window or leaves it.
const borrowedSize = (options: {
    readonly borrowed: () => boolean;
    readonly driving: Ref<boolean>;
    readonly painted: () => Box | undefined;
    readonly give: (box: Box) => void;
    readonly ask: () => void;
}) => {
    let own: Box | undefined;
    let taken = false;
    const giveBack = (): void => {
        if (taken && own !== undefined) {
            options.give(own);
        }
        taken = false;
    };
    const take = (): void => {
        if (options.borrowed() && options.driving.value && !taken) {
            own = options.painted() ?? own;
            taken = own !== undefined;
            options.ask();
        }
    };
    watch(options.driving, (now) => (now ? take() : giveBack()), { flush: `sync` });
    return {
        // Whether the window is to keep the size it has.
        kept: (): boolean => options.borrowed() && !taken,
        // The picture's size is known, which the person may have been waiting on with the wheel already theirs.
        take,
        giveBack,
        forget: (): void => {
            own = undefined;
            taken = false;
        },
    };
};

// Follows `name` as the view switches browsers; a change tears the old socket down and opens a new one, with
// nothing to preserve across the switch.
export const useBrowserView = (name: Ref<string | undefined>, options: BrowserViewOptions = {}): BrowserView => {
    const { line, say, restart } = statusLine(t(`browsers.browserView.connecting`));
    const driving = ref(false);
    const cursor = ref(`default`);
    const select = ref<SelectMenu | undefined>();
    const streamed = ref<BrowserSession | undefined>();
    // The page the user picked, re-sent on every reconnect to a sandbox too old to send `state`, so a dropped socket
    // doesn't silently switch them back; one that sends it says which tab is in front, and that is what is shown.
    let pinned: string | undefined;
    // Keystrokes go to the display rather than the page while Chromium's find bar has them; see `find`.
    let rawKeys = false;
    // The device the page is rendered as, re-said on every reconnect like the pin; none is the page as itself.
    let device: EmulatedDevice | undefined;

    // The screencast below; declared ahead so every verb can say something on it.
    const send = (message: object): void => cast.live.send(message);
    const copy = selectionCopy(send);
    const asks = viewAsks(send);
    // The element the last keystroke landed on: a copy's clipboard write goes through its window (selectionCopy.ts).
    let keyTarget: Element | undefined;
    const mediaPort = mediaInput((message) => cast.media?.send(message));
    const input = viewSocketInput({
        send,
        media: () => (cast.media?.live.value === true ? mediaPort : undefined),
        driving,
        copy: (chord) => void copy.copyOut(chord, keyTarget),
        raw: { on: () => rawKeys, off: () => (rawKeys = false) },
        size: () => ({ width: cast.width.value, height: cast.height.value }),
        onWatchTap: options.onWatchTap,
        soft: options.soft,
    });

    // The daemon knows this session is done for good; reconnecting would only ask the same dead question.
    const onError = (reason: string | undefined): void => {
        cast.live.end();
        say(reason ?? t(`browsers.browserView.sessionGone`), false);
    };

    // Everything on this socket besides a picture and `ready`, kept separate so each message type is one branch.
    const onMessage = (message: ScreencastMessage): void => {
        switch (message.type) {
            case `cursor`:
                // compat(daemon<1.468.0): castd's is on the media socket. What the remote page shows under the pointer, sent only on change (see `cursor` in the interface).
                cursor.value = message.cursor ?? `default`;
                break;
            case `selection`:
                copy.answer(message.text);
                break;
            case `state`: {
                streamed.value = windowOf(message, name.value) ?? streamed.value;
                const key = streamed.value === undefined ? undefined : frontKey(streamed.value);
                if (key !== undefined) {
                    cast.media?.fronted(key);
                    cast.media?.showPage(key, false);
                }
                break;
            }
            case `select`:
                // Sent after every release: a menu to draw, or null to close one the user clicked away from.
                select.value = SelectMenuSchema.nullable().catch(null).parse(message[`menu`]) ?? undefined;
                break;
            case `gone`:
                // The tab closed between relist and click; drop the pin so the stream follows the agent again.
                pinned = undefined;
                break;
            case `error`:
                onError(message.message);
                break;
            default:
                break;
        }
    };

    // Ahead of the screencast's own clean-up, which closes the socket this is said on.
    onScopeDispose(() => size.giveBack());

    // The daemon pongs every ping, and a still page sends no frames, so the silence clock is the plain one.
    const cast = useScreencast({
        mint: async () => {
            const session = name.value;
            const runner = session === undefined ? undefined : (options.runnerView ?? runnerViewOf)(session);
            return session === undefined ? undefined : runner === undefined ? socketUrl(session) : (options.runnerUrl ?? runnerSocketUrl)(runner);
        },
        pointer: pointerFrame,
        media: true,
        onMediaDrop: () => say(t(`browsers.browserView.reconnecting`), true),
        visible: options.visible,
        holdSize: () => device !== undefined,
        leaveSize: () => size.kept(),
        onMessage: (message) => void (asks.answer(message) || onMessage(message)),
        onReady: () => {
            say(t(`browsers.browserView.waiting`), true);
            size.take();
        },
        onUnsupported: () => {
            say(t(`browsers.browserView.unsupported`), false);
        },
        onVideoError: (message) => {
            say(message, false);
        },
        onPicture: () => {
            say(undefined, false);
        },
        socket: {
            onMintFailed: (error) => {
                // A session that couldn't be minted (sandbox restarting, network down) retries like a drop; nothing else would.
                console.warn(`browser ${name.value ?? ``}: authorizing the view's socket failed`, error);
                say(t(`browsers.browserView.authFailed`, { reason: errorMessage(error) }), true);
            },
            onUnreachable: () => {
                say(t(`browsers.browserView.unreachable`), true);
            },
            onOpen: () => {
                if (pinned !== undefined && streamed.value === undefined) {
                    send({ type: `bind`, pageId: pinned });
                }
                if (device !== undefined) {
                    send({ type: `emulate`, device });
                }
                // A newly (re)opened socket starts out streaming; the daemon can't know otherwise until told.
                cast.syncVisibility();
            },
            onDrop: () => {
                say(t(`browsers.browserView.reconnecting`), true);
            },
        },
    });

    const size = borrowedSize({
        borrowed: () => options.borrowed?.value === true,
        driving,
        painted: () =>
            cast.kind.value === undefined
                ? undefined
                : {
                      width: Math.round(cast.width.value / cast.scale.value),
                      height: Math.round(cast.height.value / cast.scale.value),
                      scale: cast.scale.value,
                  },
        give: cast.giveSize,
        ask: cast.askSize,
    });

    const teardown = (): void => {
        size.giveBack();
        size.forget();
        copy.cancel();
        asks.cancel();
        cast.live.close();
    };

    watch(
        name,
        () => {
            teardown();
            pinned = undefined;
            streamed.value = undefined;
            rawKeys = false;
            // Each window is its own; the next one starts as itself, and the caller says again if it should not.
            device = undefined;
            driving.value = false;
            // Nothing of the browser being left carries over: its picture, its decoder, the box asked of it.
            cast.reset();
            // A shape from the browser being left describes nothing in the next one, not driven yet anyway.
            cursor.value = `default`;
            // A menu from the browser being left has nothing left to point at.
            select.value = undefined;
            // Nor a magnified view or a scroll on its way.
            input.reset();
            restart(name.value === undefined ? undefined : t(`browsers.browserView.connecting`));
            cast.media?.sound.window(name.value);
            if (name.value !== undefined) {
                cast.live.connect();
            }
        },
        { immediate: true },
    );

    onScopeDispose(teardown);

    // Every pointer event routes through here, so `driving` is checked once and a frame built in one place
    // (pointerFrame); nothing reaches the page while only watching.
    const sendPointer = (action: PointerAction, event: MouseEvent, element: HTMLElement): void => {
        if (!driving.value) {
            return;
        }
        // Undefined while the picture has no box: sending would aim at the remote origin instead of where the user
        // pointed.
        const pointer = cast.pointerAt(action, event, element);
        if (pointer !== undefined) {
            input.pointer(pointer);
        }
    };

    return {
        session: streamed,
        kind: cast.kind,
        media: cast.media,
        viewWidth: cast.width,
        viewHeight: cast.height,
        viewScale: cast.scale,
        picture: cast.picture,
        attachCanvases: cast.video.attach,
        ...line,
        driving,
        cursor: computed(() => (cast.kind.value === `media` ? (cast.media?.cursor.value ?? `default`) : cursor.value)),
        bindPage: (pageId) => {
            // Another tab: the still over the picture is of the one being left.
            if (pinned !== pageId) {
                cast.video.dropStill();
                cast.media?.showPage(`${name.value ?? ``}\n${pageId}`, true);
            }
            pinned = pageId;
            send({ type: `bind`, pageId });
        },
        select,
        // Closed here, not on the daemon's word: the pick applies to what the owner is looking at, and waiting for
        // confirmation would read as a click that did nothing.
        chooseOption: (index) => {
            select.value = undefined;
            send({ type: `selectOption`, index });
        },
        closeSelect: () => (select.value = undefined),
        onMouseMove: (event, element) => sendPointer(`move`, event, element),
        onMouseDown: (event, element) => {
            // A click puts the keyboard back on the page, wherever the find bar left it.
            rawKeys = false;
            cast.media?.gesture();
            sendPointer(`down`, event, element);
        },
        onMouseUp: (event, element) => sendPointer(`up`, event, element),
        onWheel: input.onWheel,
        // Which half of the keyboard a keystroke belongs to is keyIntent's call (paste stays with the host, select-all
        // doesn't, a browser verb is the pane's); nothing happens unless the user has taken the wheel.
        onKeyDown: (event, onCommand) => {
            keyTarget = event.target instanceof Element ? event.target : undefined;
            cast.media?.gesture();
            input.onKeyDown(event, onCommand);
        },
        onBeforeInput: input.onBeforeInput,
        onInput: input.onInput,
        onCompositionUpdate: input.onCompositionUpdate,
        onCompositionEnd: input.onCompositionEnd,
        onPaste: input.onPaste,
        onTouch: input.onTouch,
        refit: input.refit,
        resetZoom: input.resetZoom,
        pressKey: input.pressKey,
        armed: input.armed,
        releaseInput: input.release,
        zoom: input.zoom,
        trackpad: input.trackpad,
        setTrackpad: input.setTrackpad,
        trackpadCursor: input.trackpadCursor,
        zoomPage: (step) => chromeChord(cast.media, send, ZOOM_CHORDS[step]),
        navigate: (url, pageId) => send(pageId === undefined ? { type: `navigate`, url } : { type: `navigate`, url, pageId }),
        back: () => send({ type: `back` }),
        forward: () => send({ type: `forward` }),
        reload: () => send({ type: `reload` }),
        stop: () => send({ type: `stop` }),
        newTab: (url) => send(url === undefined ? { type: `newTab` } : { type: `newTab`, url }),
        closeTab: (pageId) => send({ type: `closeTab`, pageId }),
        find: () => {
            rawKeys = !chromeChord(cast.media, send, `f`);
        },
        requestSize: cast.requestSize,
        emulate: (next) => {
            if (sameDevice(next, device)) {
                return;
            }
            device = next;
            send(next === undefined ? { type: `emulate` } : { type: `emulate`, device: next });
            // Back to itself, the page is sized to the box again: the daemon has the box it had before, but asking is
            // what a fresh box is, so the last one asked is forgotten.
            if (next === undefined) {
                cast.askSizeAgain();
            }
        },
        answerDialog: (accept, text) => send(text === undefined ? { type: `dialog`, accept } : { type: `dialog`, accept, text }),
        ...asks.view,
    };
};
