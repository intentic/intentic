<!-- Measure anchored overlays against their trigger's document. -->
<script setup lang="ts">
import { computed, type CSSProperties, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useOverlayLeave } from "../../composables/leaveAsk.js";
import { useBackDismiss } from "../../composables/useBackDismiss.js";
import { useDevice } from "../../composables/useDevice.js";
import { type Cross, placeAnchored, type Placement, type Side } from "../../lib/anchorPlacement.js";
import { useOverlayNest } from "./overlayNest.js";
import { provideSurfaceGround } from "./surfaceGround.js";

const {
    anchor,
    side = `top`,
    cross = `start`,
    gap = 8,
    edge = 8,
    restoreFocus = true,
    menu = false,
    beside,
} = defineProps<{
    // The element the panel hangs off: also the window it opens in, and the click that never dismisses it.
    anchor: HTMLElement | null | undefined;
    side?: Side;
    cross?: Cross;
    gap?: number;
    edge?: number;
    // Whether closing hands focus back to the anchor. Off for a panel the pointer raised without a press (a hover
    // preview), whose anchor never had focus to get back: focusing it would move the keyboard's place on a mouse's
    // say-so.
    restoreFocus?: boolean;
    // A menu-like panel: no frame, the shadow alone sets it off.
    menu?: boolean;
    // A selector for what stands on the page beside this panel and writes the same pick (the account rows beside the model
    // picker): a press there is an answer to this panel, which stays to show it, rather than a press away from it.
    beside?: string;
}>();

// A popover and a sheet are a surface: what lies on them draws none of its own (surfaceGround.ts).
provideSurfaceGround();

const open = defineModel<boolean>({ required: true });

// However it is put away, a form in it holding a secret asks first (leaveAsk.ts).
const { asks, asking, leave } = useOverlayLeave();
const dismiss = (): void => leave(() => (open.value = false));

// On a phone back closes the panel, as it does a sheet: it left the page under one that has no press to close it but a
// press away.
const { mobile } = useDevice();
useBackDismiss(computed({ get: () => mobile.value && open.value && anchor !== undefined && anchor !== null, set: dismiss }), asks);

const box = ref<HTMLElement>();
// Panels opened from inside this one (a picker in a popover) count as inside it (overlayNest.ts).
const nest = useOverlayNest(() => box.value);
// Undefined until measured; parked off-screen via one :style binding, never written to imperatively.
const placement = ref<Placement>();

/* THE LAYER IT PAINTS ON: one above whatever layer its anchor sits in. The panel goes to <body>, out of its anchor's
   stacking, so a fixed tier loses to any layer above it: a modal's mask (PrimeVue stacks those from 1101) covered a
   caret's model picker opened from inside the Run dialog. The overlay tier (1000) stays the floor, so a modal raised
   from a page-level panel still lands above it, and inside one modal the panel stays under the tooltips (1200). */
const OVERLAY_TIER = 1000;
const layer = ref(OVERLAY_TIER);

/* WHERE IT IS DRAWN: <body>, or the element filling the screen around its anchor, since nothing outside that one shows
   (a computer's screen in full screen, whose Keys menu opened behind it). */
const hostOf = (from: HTMLElement): HTMLElement => {
    const { body, documentElement } = from.ownerDocument;
    // Undefined, not null, in a browser that has no full screen (an iPhone's).
    const full: Element | null | undefined = from.ownerDocument.fullscreenElement;
    // SAFETY: what holds an HTML anchor, and fills the screen, is an HTML element.
    return full && full !== documentElement && full.contains(from) ? (full as HTMLElement) : body;
};

const layerAbove = (from: HTMLElement): number => {
    const view = from.ownerDocument.defaultView;
    let top = OVERLAY_TIER - 1;
    if (view === null) {
        return OVERLAY_TIER;
    }
    for (let el = from.parentElement; el !== null; el = el.parentElement) {
        const z = Number.parseInt(view.getComputedStyle(el).zIndex, 10);
        if (Number.isFinite(z) && z > top) {
            top = z;
        }
    }
    return top + 1;
};

const style = computed<CSSProperties>(() =>
    placement.value === undefined
        ? { transform: `translate(-200vw, -200vh)`, pointerEvents: `none`, zIndex: layer.value }
        : {
              left: `${Math.round(placement.value.left)}px`,
              top: `${Math.round(placement.value.top)}px`,
              maxHeight: `${Math.round(placement.value.maxHeight)}px`,
              zIndex: layer.value,
              "--ui-anchored-arrow": `${Math.round(placement.value.arrow)}px`,
          },
);

const reposition = (): void => {
    const el = box.value;
    const view = anchor?.ownerDocument.defaultView;
    if (el === undefined || anchor === undefined || anchor === null || view === null || view === undefined) {
        return;
    }
    const rect = anchor.getBoundingClientRect();
    // A zero-size anchor (hidden, unmounted, scrolled away) has nothing to point at; close instead of guessing.
    if (rect.width === 0 && rect.height === 0) {
        open.value = false;
        return;
    }
    placement.value = placeAnchored({
        anchor: rect,
        box: el.getBoundingClientRect(),
        view: { width: view.innerWidth, height: view.innerHeight },
        side,
        cross,
        gap,
        edge,
    });
};

// The page scrolled under its anchor. A list scrolled in the panel itself moves nothing, and is not to be measured at every line.
const onScroll = (event: Event): void => {
    const view = anchor?.ownerDocument.defaultView ?? window;
    if (!(event.target instanceof view.Node && box.value?.contains(event.target) === true)) {
        reposition();
    }
};

// Tracks which document/window are armed, so disarming still works if the anchor later moves elsewhere.
let armed: { readonly doc: Document; readonly view: Window; readonly observer: ResizeObserver } | undefined;

const onPointerDown = (event: Event): void => {
    const view = anchor?.ownerDocument.defaultView ?? window;
    const target = event.target;
    if (!(target instanceof view.Node)) {
        return;
    }
    // Excludes the anchor so its own click still toggles, rather than dismissing right before it reopens.
    if (nest.holds(target) || anchor?.contains(target) === true) {
        return;
    }
    if (beside !== undefined && target instanceof view.Element && target.closest(beside) !== null) {
        return;
    }
    dismiss();
};

// Capture-phase Escape for keys pressed OUTSIDE the panel (e.g. while focus is still on the trigger): closes this panel
// and stops propagation before an underlying modal's document listener hears it. Keys pressed INSIDE the panel pass
// through to the panel's own controls first (e.g. PickerPanel clearing its search query) and are stopped by `onOwnEscape`.
const onKeydown = (event: KeyboardEvent): void => {
    // Over the question itself, Escape is the question's to hear.
    if (event.key !== `Escape` || nest.covered() || asking()) {
        return;
    }
    const view = anchor?.ownerDocument.defaultView ?? window;
    if (event.target instanceof view.Node && nest.holds(event.target)) {
        return;
    }
    event.stopPropagation();
    event.preventDefault();
    dismiss();
};

// An Escape pressed INSIDE the panel ends here, before it reaches the document: a modal the panel was opened from
// listens there too, registered first, so it heard the key before `onKeydown` did and closed under the panel (the Run
// dialog went with its model picker).
const onOwnEscape = (event: KeyboardEvent): void => {
    if (nest.covered()) {
        return;
    }
    event.stopPropagation();
    dismiss();
};

// A window that loses focus closes its menus: the one dismissal a listener inside this window can't see (e.g. a
// popped-out panel). One holding a secret stays, since going to another window to copy it is how it is filled in.
const onBlur = (): void => {
    if (!asks()) {
        open.value = false;
    }
};

const disarm = (): void => {
    if (armed === undefined) {
        return;
    }
    armed.doc.removeEventListener(`pointerdown`, onPointerDown, true);
    armed.doc.removeEventListener(`keydown`, onKeydown, true);
    armed.doc.removeEventListener(`scroll`, onScroll, true);
    armed.view.removeEventListener(`resize`, reposition);
    armed.view.removeEventListener(`blur`, onBlur);
    armed.observer.disconnect();
    armed = undefined;
    nest.closed();
};

const arm = (): void => {
    const doc = anchor?.ownerDocument;
    const view = doc?.defaultView;
    if (doc === undefined || view === null || view === undefined || box.value === undefined) {
        return;
    }
    // Capture phase: a panel that stops its own clicks can't also block this from dismissing or repositioning.
    doc.addEventListener(`pointerdown`, onPointerDown, true);
    doc.addEventListener(`keydown`, onKeydown, true);
    doc.addEventListener(`scroll`, onScroll, true);
    view.addEventListener(`resize`, reposition);
    view.addEventListener(`blur`, onBlur);
    // Repositions on the panel's own resize (content growing, a group expanding) to keep it off the window edge.
    // Observed via the anchor's window: this window paints nothing while behind a pop-out.
    const observer = new view.ResizeObserver(() => reposition());
    observer.observe(box.value);
    armed = { doc, view, observer };
    nest.opened();
};

watch(
    [open, () => anchor],
    async ([isOpen], previous) => {
        const wasOpen = previous?.[0];
        disarm();
        placement.value = undefined;
        if (!isOpen) {
            // If focus fell to <body> when the panel closed, return it to the anchor so Tab doesn't restart at the
            // document top.
            // Left alone if the user has already focused something else since. And only on a close: the anchor
            // arriving (a template ref filling in after mount) runs this too, with the panel shut, and focusing it then
            // put a focus ring and its tooltip on the page's first control (a sandbox's logo said "Add logo" on arrival).
            const doc = anchor?.ownerDocument;
            if (wasOpen === true && restoreFocus && doc !== undefined && doc.activeElement === doc.body) {
                anchor?.focus();
            }
            return;
        }
        if (anchor === undefined || anchor === null) {
            return;
        }
        layer.value = layerAbove(anchor);
        await nextTick(); // The box exists, and has a size, only after this render.
        if (!open.value || anchor === undefined || anchor === null) {
            return;
        }
        reposition();
        arm();
    },
    { flush: `post`, immediate: true },
);

watch(
    () => [side, cross, gap, edge] as const,
    () => {
        if (open.value) {
            reposition();
        }
    },
);

onBeforeUnmount(disarm);
</script>

<template>
    <Teleport v-if="open && anchor !== undefined && anchor !== null" :to="hostOf(anchor)">
        <div
            ref="box"
            class="ui-anchored"
            :class="[`ui-anchored-${placement?.side ?? side}`, menu && `ui-anchored-menu`]"
            :style="style"
            role="dialog"
            aria-modal="false"
            :data-area="menu ? `menu` : `popover`"
            @keydown.esc="onOwnEscape"
        >
            <!-- This div is the surface that paints and clips; the frame around it must not, or it would cut off its own arrow. -->
            <div class="ui-anchored-surface">
                <slot />
            </div>
        </div>
    </Teleport>
</template>
