import type { ComputedRef, Ref } from "vue";
import { ref, watch } from "vue";
import type { TouchPhase } from "../../models/browsers/liveInput";
import { pickedControl, type RefTarget, useKeyboardRoom, useStageDot, useStageField } from "../../models/browsers/stageField";
import type { BrowserView } from "./useBrowserView";

// The live browser's stage as an input surface (LiveBrowser.vue binds `listeners` on it): the hidden field that holds the
// keyboard whenever the stage has focus (stageField.ts), a finger on the picture, and room for a phone's keyboard. What
// each event means for the page is the view's (useBrowserView, liveInput.ts); this is only where it happens.

export interface StageInputOptions {
    readonly view: BrowserView;
    readonly stage: Ref<HTMLElement | null>;
    // What pointer coordinates are measured against: the canvas or img painting the picture.
    readonly picture: ComputedRef<HTMLElement | undefined>;
}

// A page this much another shape is laid out afresh (taken over for this screen, the phone turned): what was magnified in
// it is elsewhere now.
const RESHAPED = 0.05;

// The stage's own events: focus passing on to the field, the keyboard leaving the picture, and a finger.
const stageListeners = (
    view: BrowserView,
    stage: Ref<HTMLElement | null>,
    focusSink: () => void,
    touch: (phase: TouchPhase, event: PointerEvent) => void,
) => ({
    // Focus reaching the stage itself (a click, Tab, the pane putting it there) goes on to the field.
    focus: (event: FocusEvent): void => {
        if (event.target === event.currentTarget) {
            focusSink();
        }
    },
    // The keyboard left the picture for the chrome or another window: nothing held stays down on the page.
    focusout: (event: FocusEvent): void => {
        const next = event.relatedTarget;
        if (!(next instanceof Node && stage.value?.contains(next) === true)) {
            view.releaseInput();
        }
    },
    pointerdown: (event: PointerEvent): void => touch(`down`, event),
    pointermove: (event: PointerEvent): void => touch(`move`, event),
    pointerup: (event: PointerEvent): void => touch(`up`, event),
    pointercancel: (event: PointerEvent): void => touch(`cancel`, event),
    // A finger on the picture is a gesture and nothing else: no focus moving, no mouse events made up from it, no click.
    touchstart: (event: TouchEvent): void => {
        if (!pickedControl(event.target)) {
            event.preventDefault();
        }
    },
});

export const useStageInput = (options: StageInputOptions) => {
    const { view, stage } = options;
    const field = useStageField(stage);
    // The box a pinch magnifies (viewZoom.ts).
    const zoomEl = ref<HTMLElement | null>(null);
    // Where the picture was last touched, which is what is being typed into once the keyboard comes up over it.
    let touched: { readonly x: number; readonly y: number } | undefined;

    const touch = (phase: TouchPhase, event: PointerEvent): void => {
        const picture = options.picture.value;
        if (event.pointerType !== `touch` || picture === undefined || zoomEl.value === null || pickedControl(event.target)) {
            return;
        }
        if (phase === `down`) {
            field.touchSeen.value = true;
            field.place(event);
            field.focus();
        }
        touched = { x: event.clientX, y: event.clientY };
        view.onTouch(phase, event, picture, zoomEl.value);
    };

    watch(view.picture.painted, (now, before) => {
        if (now !== undefined && before !== undefined && Math.abs((now.width * before.height) / (now.height * before.width) - 1) > RESHAPED) {
            view.resetZoom();
        }
    });

    useKeyboardRoom((open) => {
        if (options.picture.value !== undefined && zoomEl.value !== null) {
            view.refit(options.picture.value, zoomEl.value, open ? touched : undefined);
        }
    });

    return {
        field,
        bindZoom: (element: RefTarget): void => {
            zoomEl.value = element instanceof HTMLElement ? element : null;
        },
        // A mouse press on the picture: the keyboard stays in the field rather than passing through the stage on every
        // click, which would end an input method's composition, and the field moves beside the click.
        press: (event: MouseEvent): void => {
            if (!pickedControl(event.target)) {
                event.preventDefault();
                field.place(event);
                field.focus();
            }
        },
        // Trackpad mode's cursor, where the stage draws it.
        trackpadDot: useStageDot(stage, view.trackpadCursor),
        listeners: stageListeners(view, stage, field.focus, touch),
    };
};

export type StageInput = ReturnType<typeof useStageInput>;
