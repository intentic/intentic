import { errorMessage } from "@intentic/base/errors";
import { onScopeDispose, ref, type Ref, watch } from "vue";
import {
    desktopPort,
    keyMessage,
    pointerMessage,
    wheelGauge,
    type DesktopKey,
    type DesktopMouse,
    type DesktopPointerAction,
    type DesktopText,
} from "./desktopInput";
import type { PasteEvent } from "../../models/browsers/inputSink";
import { type LiveInput, liveInput } from "../../models/browsers/liveInput";
import { mediaKey, mediaPointer, mediaScroll } from "../../models/browsers/media/mediaHands";
import type { MediaPicture } from "../../models/browsers/media/mediaPicture";
import { type Screencast, type ScreencastMessage, useScreencast } from "../../models/browsers/useScreencast";
import { desktopSocketUrl } from "./runnerDesktops";

// The sandbox's own desktop over /system/desktop-view (the daemon's desktop/desktop-view.ts): H.264 of the whole
// display, or of one window on it, into a canvas, and, once the owner takes over, their pointer and keys back onto it.
// Where castd serves the display, the picture and the owner's hands travel on its media socket instead
// (useScreencast's media path, mediaHands.ts); the hold and the window's comings and goings stay on this socket.
// One desktop per sandbox, so the only thing followed is which sandbox is active; nothing reaches the desktop until the
// owner takes over.

// compat(daemon<1.468.0): how long such a daemon's hold outlives the owner's last input. It announces a hold when it
// starts and never when it lapses, so the view lets it lapse by the same clock rather than show one that is gone.
const HOLD_MS = 20_000;
// What the daemon closes with when the ticket is not enough to drive the desktop: a policy refusal, not a drop.
const CLOSE_REFUSED = 1008;

// What to say while there is no picture; the view words it. `detail` is the failure's own sentence. `between`: the window
// closed and its app is about to show another (an updater giving way to the app itself).
export type DesktopStatus =
    | { readonly kind: `connecting` | `reconnecting` | `unreachable` | `waiting` | `unsupported` | `refused` | `between` | `gone` }
    | { readonly kind: `authFailed` | `failed`; readonly detail: string };

// The daemon's own word on the window, over what a socket reports after it: the media socket drops a moment after `gone`,
// and "Reconnecting…" written over it stayed on screen for good (2026-12-27).
const SETTLED: ReadonlySet<DesktopStatus[`kind`]> = new Set([`between`, `gone`, `failed`, `refused`]);

// Everything this view says to the daemon besides what every screencast says (useScreencast.ts).
type Outgoing = { readonly type: `control`; readonly driving: boolean } | DesktopMouse | DesktopKey | DesktopText;

export interface DesktopView {
    readonly status: Ref<DesktopStatus | undefined>;
    // The window the picture is of: the one asked for, then each that took its place. Undefined for the whole display.
    readonly window: Readonly<Ref<string | undefined>>;
    // The picture's size in its own pixels, off `ready`; pointer coordinates are mapped onto it.
    readonly width: Ref<number>;
    readonly height: Ref<number>;
    // True while this view forwards the owner's input.
    readonly driving: Ref<boolean>;
    // True while the owner holds the desktop and the agent's own desktop tools are refused.
    readonly held: Ref<boolean>;
    // Which picture this is: the daemon's video, or castd's (drawn by the media path's worker on its own canvas).
    readonly kind: Ref<`video` | `frames` | `media` | undefined>;
    readonly media: MediaPicture | undefined;
    // Where the video paints; null is the canvas going away, as a template ref reads once unmounted.
    readonly attachCanvas: (canvas: HTMLCanvasElement | null) => void;
    readonly takeOver: () => void;
    readonly handBack: () => void;
    // No-ops unless driving, so taking over is a state flip rather than a listener rebuild.
    readonly onPointer: (action: DesktopPointerAction, event: MouseEvent, picture: HTMLElement) => void;
    readonly onWheel: (event: WheelEvent, picture: HTMLElement) => void;
    readonly onKeyDown: (event: KeyboardEvent) => void;
    readonly onPaste: (event: PasteEvent) => void;
    // A finger, a phone's keyboard, and what an input method commits, as every live picture takes them (liveInput.ts).
    readonly touch: LiveInput;
}

// The hold as the daemon keeps it: set when it says so, renewed by each input, gone HOLD_MS after the last one.
interface HoldClock {
    readonly set: (owner: boolean) => void;
    readonly renew: () => void;
}
const holdClock = (held: Ref<boolean>): HoldClock => {
    let timer: number | undefined;
    const renew = (): void => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => (held.value = false), HOLD_MS);
    };
    return {
        set: (owner) => {
            held.value = owner;
            if (owner) {
                renew();
            } else {
                window.clearTimeout(timer);
            }
        },
        renew,
    };
};

export interface DesktopViewOptions {
    // One window on the desktop, by its id (DesktopWindow.id): the picture is that window alone, following it as it
    // moves and on to the one its app puts in its place; the view ends with `gone` once it closes and none comes. Absent
    // for the whole display.
    readonly window?: string | undefined;
    // The runner whose desktop this is, for a conversation that runs there (runnerDesktops.ts); absent for this sandbox's.
    readonly runner?: string | undefined;
    // Whether anyone can see the picture (its tab in front, its view not parked): the daemon stops grabbing the display
    // while not, as it does for a hidden document, and a hold taken here is handed back.
    readonly visible?: Ref<boolean>;
    // A finger tapped the picture while the owner only watches.
    readonly onWatchTap?: () => void;
    // Whether a phone's on-screen keyboard is what types.
    readonly soft?: () => boolean;
}

// The owner's hands onto whichever socket carries the picture: castd's media socket in its own vocabulary while it is
// live (mediaHands.ts), the daemon's otherwise. Nothing goes unless driving; each input renews the hold.
const desktopHands = (
    cast: Screencast<DesktopPointerAction, DesktopMouse, Outgoing>,
    driving: Ref<boolean>,
    sendInput: (message: DesktopMouse | DesktopKey | DesktopText) => void,
    renew: () => void,
    options: DesktopViewOptions,
): Pick<DesktopView, `onPointer` | `onWheel` | `onKeyDown` | `onPaste` | `touch`> => {
    const wheel = wheelGauge();
    const onDaemon = desktopPort(sendInput);
    const media = (): Pick<MediaPicture, `send`> | undefined => (cast.media?.live.value === true ? cast.media : undefined);
    const toMedia = (message: Parameters<MediaPicture[`send`]>[0] | undefined): void => {
        if (message !== undefined && driving.value) {
            media()?.send(message);
            renew();
        }
    };
    return {
        touch: liveInput({
            port: { send: (message) => (media() === undefined ? onDaemon.send(message) : toMedia(message)) },
            driving,
            size: () => ({ width: cast.width.value, height: cast.height.value }),
            onPress: () => cast.media?.gesture(),
            onWatchTap: options.onWatchTap,
            soft: options.soft,
        }),
        onPointer: (action, event, picture) => {
            // Undefined for a move inside the throttle of the desktop's own socket; castd's takes every move.
            const message = cast.pointerAt(action, event, picture);
            if (message !== undefined && media() !== undefined) {
                toMedia(mediaPointer(action, event, picture, cast.width.value, cast.height.value));
            } else if (message !== undefined) {
                sendInput(message);
            }
        },
        onWheel: (event, picture) => {
            if (!driving.value) {
                return;
            }
            event.preventDefault();
            if (media() !== undefined) {
                toMedia(mediaScroll(event, picture, cast.width.value, cast.height.value));
                return;
            }
            const notches = wheel(event);
            const at = notches === undefined ? undefined : pointerMessage(`move`, event, picture, cast.width.value, cast.height.value);
            if (notches !== undefined && at !== undefined) {
                sendInput({ ...at, action: `wheel`, ...notches });
            }
        },
        onKeyDown: (event) => {
            if (!driving.value) {
                return;
            }
            const onMedia = media() === undefined ? undefined : mediaKey(event);
            const typed = media() === undefined ? keyMessage(event) : undefined;
            if (onMedia !== undefined || typed !== undefined) {
                event.preventDefault();
            }
            toMedia(onMedia);
            if (typed !== undefined) {
                sendInput(typed);
            }
        },
        onPaste: (event) => {
            const text = event.clipboardData?.getData(`text/plain`);
            if (!driving.value || text === undefined || text === ``) {
                return;
            }
            event.preventDefault();
            if (media() === undefined) {
                sendInput({ type: `text`, text });
            } else {
                toMedia({ type: `text`, text });
            }
        },
    };
};

// Follows `sandbox` (any value that changes when the active sandbox does): a change tears the socket down and dials
// the new one's desktop. Undefined dials nothing.
export const useDesktopView = (sandbox: Ref<string | undefined>, options: DesktopViewOptions = {}): DesktopView => {
    const status = ref<DesktopStatus | undefined>({ kind: `connecting` });
    const driving = ref(false);
    const held = ref(false);
    const hold = holdClock(held);

    // The screencast below, declared ahead so every verb can say something on it.
    const send = (message: Outgoing): void => cast.live.send(message);

    // Each input renews the daemon's hold, so the local one is renewed with it; a lapsed one comes back as `held`.
    const sendInput = (message: DesktopMouse | DesktopKey | DesktopText): void => {
        if (!driving.value) {
            return;
        }
        send(message);
        if (held.value) {
            hold.renew();
        }
    };

    const shown = ref(options.window);
    // What the sockets report of themselves, which is not news while the daemon's own word stands (SETTLED).
    const report = (next: DesktopStatus | undefined): void => {
        if (status.value === undefined || !SETTLED.has(status.value.kind)) {
            status.value = next;
        }
    };
    // Nothing more to dial: the last word stays.
    const end = (last: DesktopStatus): void => {
        status.value = last;
        cast.live.end();
        cast.reset();
        driving.value = false;
    };

    const onMessage = (message: ScreencastMessage): void => {
        if (message.type === `held`) {
            hold.set(message.owner === true);
        } else if (message.type === `window`) {
            // The window closed (null), and then the one its app puts in its place, in the same picture.
            shown.value = message.window ?? shown.value;
            status.value = message.window === null ? { kind: `between` } : undefined;
        } else if (message.type === `gone`) {
            end({ kind: `gone` });
        } else if (message.type === `error`) {
            // The desktop could not start; dialling again would only ask the same question.
            end({ kind: `failed`, detail: message.message ?? `` });
        }
    };

    // The display, or one window on it, measured in the desktop's own pixels.
    const cast = useScreencast<DesktopPointerAction, DesktopMouse, Outgoing>({
        mint: () => desktopSocketUrl({ window: shown.value, runner: options.runner }),
        pointer: pointerMessage,
        media: true,
        onMediaDrop: () => report({ kind: `reconnecting` }),
        visible: options.visible,
        onMessage,
        onReady: () => report({ kind: `waiting` }),
        onUnsupported: () => report({ kind: `unsupported` }),
        onVideoError: () => report({ kind: `unsupported` }),
        onPicture: () => report(undefined),
        socket: {
            onMintFailed: (error) => report({ kind: `authFailed`, detail: errorMessage(error) }),
            onUnreachable: () => report({ kind: `unreachable` }),
            onOpen: () => {
                cast.syncVisibility();
                // A drop handed the desktop back; an owner still driving takes it again rather than clicking into nothing.
                if (driving.value) {
                    send({ type: `control`, driving: true });
                }
            },
            onDrop: (code) => {
                hold.set(false);
                if (code === CLOSE_REFUSED) {
                    end({ kind: `refused` });
                    return;
                }
                status.value = { kind: `reconnecting` };
            },
        },
    });
    const { video } = cast;

    // Out of sight is out of hand: a hold nobody can see is the agent kept waiting for nothing. (The picture's own
    // pause is the screencast's.)
    if (options.visible !== undefined) {
        watch(options.visible, (visible) => {
            if (!visible && driving.value) {
                driving.value = false;
                send({ type: `control`, driving: false });
            }
        });
    }

    watch(
        sandbox,
        () => {
            cast.live.close();
            // The old socket's close handed that desktop back; the next one is not being driven yet.
            driving.value = false;
            hold.set(false);
            cast.reset();
            shown.value = options.window;
            status.value = sandbox.value === undefined ? undefined : { kind: `connecting` };
            if (sandbox.value !== undefined) {
                cast.live.connect();
            }
        },
        { immediate: true },
    );

    onScopeDispose(() => {
        hold.set(false);
        cast.live.close();
    });

    return {
        status,
        window: shown,
        width: cast.width,
        height: cast.height,
        driving,
        held,
        kind: cast.kind,
        media: cast.media,
        attachCanvas: (canvas) => video.attach(canvas),
        takeOver: () => {
            driving.value = true;
            send({ type: `control`, driving: true });
        },
        handBack: () => {
            driving.value = false;
            send({ type: `control`, driving: false });
        },
        ...desktopHands(cast, driving, sendInput, () => held.value && hold.renew(), options),
    };
};
