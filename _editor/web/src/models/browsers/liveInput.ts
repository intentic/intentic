import { tick } from "@intentic/ui/motion";
import { ref, type Ref, watch } from "vue";
import { armedKeys, type ArmedKeys, type TypedKey } from "./armedKeys";
import { inputSink, pngOfImage, type PasteEvent } from "./inputSink";
import type { InputMessage, InputPort, MouseMessage } from "./inputWire";
import type { BrowserCommand } from "./keyIntent";
import { MULTI_TAP_MS, touchGestures, type Point } from "./touchGestures";
import { paintedBox, pictureScale, viewportCoords } from "./viewportCoords";
import { viewZoom, zoomFrame, zoomStyle } from "./viewZoom";
import { wheelCoalescer, wheelPixels, type ScrollStep } from "./wheelSteps";

// ONE LIVE BROWSER'S INPUT, END TO END: the keyboard's hidden field (inputSink.ts), the wheel and trackpad
// (wheelSteps.ts), a finger (touchGestures.ts) and a pinch (viewZoom.ts), all turned into the media vocabulary and
// handed to one port (inputWire.ts), which says it on whichever socket the picture rides. Nothing is sent unless the
// person is driving; a pinch, which only magnifies the view here, works while watching too.

export interface LiveInputOptions {
    readonly port: InputPort;
    readonly driving: Ref<boolean>;
    // The picture's size in its own pixels, which every point and distance sent is measured in.
    readonly size: () => { readonly width: number; readonly height: number };
    // A press of a pointer button or a finger, before it is sent: the page has the keyboard again after one.
    readonly onPress?: () => void;
    // A finger tapped a picture the person only watches, and was not on its way to a double tap (which magnifies it).
    readonly onWatchTap?: (() => void) | undefined;
    // Whether a phone's on-screen keyboard is what types (inputSink.ts).
    readonly soft?: (() => boolean) | undefined;
    readonly isMac?: boolean | undefined;
}

// The transform a pinch draws the surface with, and how it gets there when no finger is moving it.
// A type rather than an interface, which a template's `:style` takes.
export type ZoomStyle = {
    readonly transform?: string;
    readonly transformOrigin: string;
    readonly transition?: string;
};
const GLIDE = `transform 200ms ease-out`;

// Which phase of a touch the stage saw.
export type TouchPhase = `down` | `move` | `up` | `cancel`;

export interface LiveInput {
    // A pointer event the screencast built (pointerFrame.ts); a wheel goes by `onWheel` instead.
    readonly pointer: (message: MouseMessage) => void;
    readonly onKeyDown: (event: KeyboardEvent, onCommand?: (command: BrowserCommand) => void) => void;
    readonly onBeforeInput: (event: InputEvent) => void;
    readonly onInput: (event: Event) => void;
    readonly onCompositionUpdate: (event: CompositionEvent) => void;
    readonly onCompositionEnd: (event: CompositionEvent) => void;
    readonly onPaste: (event: PasteEvent) => void;
    readonly onWheel: (event: WheelEvent, picture: HTMLElement) => void;
    // A touch on the stage: `picture` is what points are measured against, `surface` the box a pinch transforms.
    readonly onTouch: (phase: TouchPhase, event: PointerEvent, picture: HTMLElement, surface: HTMLElement) => void;
    // The stage changed size under the picture: the view fits it again, with `keep` (a client point of it) in sight.
    readonly refit: (picture: HTMLElement, surface: HTMLElement, keep?: Point) => void;
    // A key a phone's keyboard has not got, from the row over it (parts/live-stage/StageKeys.vue), and the modifiers that
    // row arms for the next key typed.
    readonly pressKey: (key: TypedKey) => void;
    readonly armed: ArmedKeys;
    // The picture lost the keyboard (focus went to the chrome, or away from the window): nothing stays held down.
    readonly release: () => void;
    // The pinch's transform for the surface; undefined at rest.
    readonly zoom: Ref<ZoomStyle | undefined>;
    // Back to its resting size: what was magnified is laid out afresh.
    readonly resetZoom: () => void;
    // How many times its resting size the view is magnified to; 1 at rest.
    readonly magnified: Readonly<Ref<number>>;
    readonly trackpad: Ref<boolean>;
    readonly setTrackpad: (on: boolean) => void;
    // Trackpad mode's cursor, in client pixels, for the stage to draw; undefined outside the mode.
    readonly trackpadCursor: Ref<Point | undefined>;
    // Another browser: no zoom, no scroll waiting to go, no gesture under way.
    readonly reset: () => void;
}

// The modifier keys a scroll can carry, as the keys that hold them down: Ctrl turns a wheel into zoom on the page and
// Shift turns it sideways, so they are put down around the scroll as a person's hand would.
const SCROLL_MODIFIERS = [
    { flag: `ctrl`, key: `Control`, code: `ControlLeft` },
    { flag: `shift`, key: `Shift`, code: `ShiftLeft` },
    { flag: `alt`, key: `Alt`, code: `AltLeft` },
] as const;

const scrollMessages = (step: ScrollStep): InputMessage[] => {
    const held = SCROLL_MODIFIERS.filter((modifier) => step[modifier.flag] === true);
    return [
        ...held.map((modifier): InputMessage => ({ type: `key`, key: modifier.key, code: modifier.code, action: `down` })),
        { type: `scroll`, x: step.x, y: step.y, dx: step.dx, dy: step.dy },
        ...held.map((modifier): InputMessage => ({ type: `key`, key: modifier.key, code: modifier.code, action: `up` })),
    ];
};

// Everything lies where it does at rest, from the elements as they are on screen; a glide under way is finished first, or
// it would be measured half way.
const layOut = (
    zoom: ReturnType<typeof viewZoom>,
    size: { readonly width: number; readonly height: number },
    picture: HTMLElement,
    surface: HTMLElement,
): void => {
    const stage = surface.parentElement ?? surface;
    for (const glide of surface.getAnimations?.() ?? []) {
        glide.finish();
    }
    zoom.lay(zoomFrame(surface.getBoundingClientRect(), paintedBox(picture, size.width, size.height), stage.getBoundingClientRect(), zoom.state()));
};

// The gesture machine over this view's picture: its points become pointer messages, its scrolls go through the wheel's
// frame, and its pinch drives the zoom.
const touchesOver = (
    options: LiveInputOptions,
    emit: (message: InputMessage) => void,
    scroll: (at: Point, dx: number, dy: number, picture: HTMLElement) => void,
    zoom: ReturnType<typeof viewZoom>,
    trackpadCursor: Ref<Point | undefined>,
) => {
    let target: { picture: HTMLElement; surface: HTMLElement } | undefined;
    let watchTap: number | undefined;
    const gestures = touchGestures({
        pointer: (action, at, button, buttons, clickCount) => {
            const picture = target?.picture;
            const point =
                picture === undefined
                    ? undefined
                    : viewportCoords({ clientX: at.x, clientY: at.y }, picture, options.size().width, options.size().height);
            if (point === undefined) {
                return;
            }
            const message: MouseMessage = { type: `mouse`, action, ...point, buttons };
            if (action !== `move`) {
                message.button = button;
                options.onPress?.();
            }
            if (clickCount > 0) {
                message.clickCount = clickCount;
            }
            emit(message);
        },
        scroll: (dx, dy, at) => {
            if (target !== undefined) {
                scroll(at, dx, dy, target.picture);
            }
        },
        // On a picture the person only watches a tap has nothing to click: twice magnifies it there, once says why.
        tap: (at, count) => {
            window.clearTimeout(watchTap);
            if (options.driving.value) {
                return false;
            }
            if (count > 1) {
                zoom.toggle(at.x, at.y);
            } else {
                watchTap = window.setTimeout(() => options.onWatchTap?.(), MULTI_TAP_MS);
            }
            return true;
        },
        zoom,
        // The picture as far as it is on screen: magnified, it runs past the box that clips it, and a cursor out there
        // would be one nobody can see.
        bounds: () => {
            const picture = target?.picture.getBoundingClientRect();
            const clip = target?.surface.parentElement?.getBoundingClientRect() ?? picture;
            return picture === undefined || clip === undefined
                ? undefined
                : {
                      left: Math.max(picture.left, clip.left),
                      top: Math.max(picture.top, clip.top),
                      right: Math.min(picture.right, clip.right),
                      bottom: Math.min(picture.bottom, clip.bottom),
                  };
        },
        cursor: (at) => (trackpadCursor.value = at),
        now: () => performance.now(),
        later: (run, ms) => {
            const timer = window.setTimeout(run, ms);
            return () => window.clearTimeout(timer);
        },
        frame: (run) => {
            const frame = requestAnimationFrame(run);
            return () => cancelAnimationFrame(frame);
        },
        buzz: () => {
            if (options.driving.value) {
                tick();
            }
        },
    });
    return {
        gestures,
        on: (phase: TouchPhase, event: PointerEvent, picture: HTMLElement, surface: HTMLElement): void => {
            target = { picture, surface };
            if (phase === `down`) {
                layOut(zoom, options.size(), picture, surface);
            }
            gestures[phase](event);
        },
    };
};

export const liveInput = (options: LiveInputOptions): LiveInput => {
    const { port, driving } = options;
    const armed = armedKeys();
    const emit = (message: InputMessage): void => {
        if (driving.value) {
            port.send(armed.over(message));
        }
    };
    const sink = inputSink({ send: emit, pngOf: pngOfImage, isMac: options.isMac, ...(options.soft === undefined ? {} : { soft: options.soft }) });
    const wheel = wheelCoalescer((step) => scrollMessages(step).forEach(emit));
    // A distance on screen, at a point on screen, as the page's own: the picture's pixels.
    const scrollAt = (at: Point, dx: number, dy: number, picture: HTMLElement, modifiers: Partial<ScrollStep> = {}): void => {
        const { width, height } = options.size();
        const scale = pictureScale(picture, width, height);
        const point = viewportCoords({ clientX: at.x, clientY: at.y }, picture, width, height);
        if (scale !== undefined && point !== undefined) {
            wheel.add({ ...modifiers, ...point, dx: dx / scale, dy: dy / scale });
        }
    };
    const zoom = ref<ZoomStyle | undefined>();
    const magnified = ref(1);
    const zoomer = viewZoom((state, glide) => {
        magnified.value = state.scale;
        const style = zoomStyle(state);
        // At rest there is no transform, and it glides there all the same.
        zoom.value = glide ? { transformOrigin: `0 0`, ...style, transition: GLIDE } : style;
    });
    const trackpad = ref(false);
    const trackpadCursor = ref<Point | undefined>();
    const touches = touchesOver(options, emit, scrollAt, zoomer, trackpadCursor);
    // A picture only watched has no cursor to move: a finger scrolls and magnifies there, whatever mode it drives in.
    const asTrackpad = (): boolean => trackpad.value && driving.value;
    watch(asTrackpad, (on) => touches.gestures.setTrackpad(on), { flush: `sync` });

    // Only while driving: the field's keys belong to the host otherwise.
    const whileDriving =
        <Event>(handle: (event: Event) => void) =>
        (event: Event): void => {
            if (driving.value) {
                handle(event);
            }
        };

    return {
        pointer: emit,
        onKeyDown: (event, onCommand) => {
            if (driving.value) {
                sink.keydown(event, onCommand);
            }
        },
        onBeforeInput: whileDriving(sink.beforeinput),
        // Always: the field is emptied whoever typed into it.
        onInput: sink.input,
        onCompositionUpdate: whileDriving(sink.compositionupdate),
        onCompositionEnd: whileDriving(sink.compositionend),
        onPaste: whileDriving(sink.paste),
        onWheel: (event, picture) => {
            if (!driving.value) {
                return;
            }
            event.preventDefault();
            const { dx, dy } = wheelPixels(event, picture.getBoundingClientRect().height);
            // allow(modifier-tiers): the page is Linux, where a Mac's ⌘-wheel and a PC's Ctrl-wheel are both its Ctrl-wheel.
            const ctrl = event.ctrlKey || event.metaKey;
            scrollAt({ x: event.clientX, y: event.clientY }, dx, dy, picture, { ctrl, shift: event.shiftKey, alt: event.altKey });
        },
        onTouch: (phase, event, picture, surface) => {
            if (event.pointerType !== `touch`) {
                return;
            }
            event.preventDefault();
            touches.on(phase, event, picture, surface);
        },
        refit: (picture, surface, keep) => {
            touches.gestures.stop();
            layOut(zoomer, options.size(), picture, surface);
            if (keep !== undefined) {
                zoomer.show(keep.x, keep.y);
            }
        },
        resetZoom: zoomer.reset,
        pressKey: (key) => emit({ type: `key`, ...key, action: `press` }),
        armed,
        release: () => {
            wheel.flush();
            emit({ type: `releaseAll` });
        },
        zoom,
        magnified,
        trackpad,
        setTrackpad: (on) => {
            trackpad.value = on;
        },
        trackpadCursor,
        reset: () => {
            wheel.cancel();
            zoomer.reset();
            armed.clear();
            touches.gestures.setTrackpad(asTrackpad());
        },
    };
};
