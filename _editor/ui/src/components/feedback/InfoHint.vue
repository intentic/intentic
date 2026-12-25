<!-- Inline (i) affordance revealing a hover/focus card, teleported and positioned via placeAnchored so it escapes ancestor overflow clipping. On a phone the card is a sheet. -->
<script setup lang="ts">
import { nextTick, onBeforeUnmount, reactive, ref, useId } from "vue";
import { useDevice } from "../../composables/useDevice.js";
import { placeAnchored } from "../../lib/anchorPlacement.js";
import BottomSheet from "../layout/BottomSheet.vue";
import Icon from "../primitives/Icon.vue";

// The card draws its idea rather than telling it: a headline of a few words, then a figure (a miniature of the thing, a
// flow of tiles, a before and after) and at most a few icon-led words. A card of sentences is the shape the owner sends
// back; RolesExplainer and the web app's explainerAtoms show the house way.
// Visible label beside the icon; use when content shouldn't be discoverable only by hovering.
// `wide` for a card that draws (which is nearly every card): a sentence wants none.
// `delay` (ms) for a trigger wide enough that a pointer crosses it on its way elsewhere (a row's name): the card waits for
// one that rests. Focus and a tap never wait.
const { label, text = ``, wide = false, delay = 0 } = defineProps<{ label: string; text?: string; wide?: boolean; delay?: number }>();

const NARROW = 288;
const WIDE = 416;
const GAP = 8;
const EDGE = 8;

const tipId = useId();
const trigger = ref<HTMLElement>();
const card = ref<HTMLElement>();
const open = ref(false);
const width = ref(NARROW);
const pos = reactive({ top: 0, left: 0 });
let hovered = false;
let focused = false;

// Placement's height comes from the rendered card, so this can't happen in one pass; placeAnchored handles flip/clamp,
// this handles the slide. A too-tall card pins to the top and overflows the bottom rather than mis-measuring.
const place = (): void => {
    const el = trigger.value;
    const view = el?.ownerDocument.defaultView;
    if (el === undefined || view === null || view === undefined) {
        return;
    }
    const rect = el.getBoundingClientRect();
    // Never wider than the window leaves room for: a wide card on a phone takes the window's width less its edges.
    width.value = Math.min(wide ? WIDE : NARROW, view.innerWidth - EDGE * 2);
    // Height is 0 before the card renders; the first pass sets the column, a second settles the row after nextTick.
    const height = card.value?.getBoundingClientRect().height ?? 0;
    const placement = placeAnchored({
        anchor: rect,
        box: { width: width.value, height },
        view: { width: view.innerWidth, height: view.innerHeight },
        side: `bottom`,
        cross: `start`,
        gap: GAP,
        edge: EDGE,
    });
    pos.left = placement.left;
    pos.top = height === 0 ? placement.top : Math.max(EDGE, Math.min(placement.top, view.innerHeight - height - EDGE));
};

// Listener set while the card is up, remembered by doc/view so it disarms even after the trigger moves away.
let armed: { readonly doc: Document; readonly view: Window } | undefined;

const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === `Escape`) {
        event.stopPropagation();
        hovered = false;
        focused = false;
        hide();
    }
};

const disarm = (): void => {
    if (armed === undefined) {
        return;
    }
    // Capture phase: the scroll container is <main>, not the window, so a bubbling listener would not fire.
    armed.doc.removeEventListener(`scroll`, place, true);
    armed.doc.removeEventListener(`keydown`, onKeydown, true);
    armed.view.removeEventListener(`resize`, place);
    armed = undefined;
};

// A PHONE HAS NO HOVER, and the card a tap raised there could not be scrolled: it takes no pointer, so a tall one ran off
// the foot of the screen with its end unread. A tap opens a sheet of it instead, named by the (i)'s own label.
const { mobile } = useDevice();
const sheetOpen = ref(false);
const openSheet = (event: Event): void => {
    // The (i) often stands in something that is pressed itself: a row that opens, a label whose switch would flip.
    event.preventDefault();
    event.stopPropagation();
    sheetOpen.value = true;
};

const show = (): void => {
    place();
    open.value = true;
    // The card exists only now, so this is the first moment its height can be read.
    void nextTick(() => {
        if (open.value) {
            place();
        }
    });
    disarm();
    const doc = trigger.value?.ownerDocument;
    const view = doc?.defaultView;
    if (doc === undefined || view === null || view === undefined) {
        return;
    }
    doc.addEventListener(`scroll`, place, true);
    doc.addEventListener(`keydown`, onKeydown, true);
    view.addEventListener(`resize`, place);
    armed = { doc, view };
};

let resting: ReturnType<typeof setTimeout> | undefined;
const hide = (): void => {
    clearTimeout(resting);
    open.value = false;
    disarm();
};

const onMouseEnter = (): void => {
    hovered = true;
    if (delay === 0) {
        show();
        return;
    }
    clearTimeout(resting);
    resting = setTimeout(show, delay);
};
const onMouseLeave = (): void => {
    hovered = false;
    if (!focused) {
        hide();
    }
};
const onFocusIn = (): void => {
    focused = true;
    show();
};
const onFocusOut = (event: FocusEvent): void => {
    const view = trigger.value?.ownerDocument.defaultView ?? window;
    const next = event.relatedTarget;
    if (next instanceof view.Node && trigger.value?.contains(next) === true) {
        return;
    }
    focused = false;
    if (!hovered) {
        hide();
    }
};

onBeforeUnmount(hide);
</script>

<template>
    <span v-if="mobile" class="relative inline-flex">
        <span
            class="touch-target -m-1.5 inline-flex cursor-pointer items-center gap-1.5 p-1.5 text-muted active:text-content"
            role="button"
            tabindex="0"
            :aria-label="label"
            aria-haspopup="dialog"
            :aria-expanded="sheetOpen"
            @click="openSheet"
            @keydown.enter="openSheet"
            @keydown.space="openSheet"
        >
            <slot name="trigger">
                <Icon name="info-circle" />
                <span v-if="text" class="text-xs font-medium">{{ text }}</span>
            </slot>
        </span>
        <!-- `.stop`: what is pressed in the sheet was not pressed in whatever the (i) stands in. -->
        <BottomSheet v-model="sheetOpen" :header="label">
            <div v-if="sheetOpen" class="px-2 pb-4" @click.stop><slot /></div>
        </BottomSheet>
    </span>
    <span
        v-else
        ref="trigger"
        class="relative inline-flex"
        @mouseenter="onMouseEnter"
        @mouseleave="onMouseLeave"
        @focusin="onFocusIn"
        @focusout="onFocusOut"
    >
        <!-- `-m-1.5 p-1.5`: bigger tap target around the icon at no layout cost; padding is what a tap must land in. -->
        <span
            class="-m-1.5 inline-flex cursor-help items-center gap-1.5 p-1.5 text-muted transition-colors hover:text-content"
            tabindex="0"
            :aria-describedby="open ? tipId : undefined"
        >
            <!-- `#trigger` replaces the glyph with what the hint explains (a status pill), for a state whose reasons belong behind it. -->
            <slot name="trigger">
                <Icon name="info-circle" role="img" :aria-label="label" />
                <span v-if="text" class="text-xs font-medium">{{ text }}</span>
            </slot>
        </span>
        <!-- Teleports into the trigger's document, not necessarily this module's. -->
        <Teleport v-if="trigger !== undefined" :to="trigger.ownerDocument.body">
            <!-- z-[1200], the tooltip tier: a hint inside an overlay (1000) or modal must still paint above it. -->
            <span
                v-if="open"
                :id="tipId"
                ref="card"
                role="tooltip"
                class="pointer-events-none fixed z-[1200] rounded-xl border border-line-strong bg-overlay p-4 text-left shadow-xl shadow-black/30"
                :style="{ top: `${pos.top}px`, left: `${pos.left}px`, width: `${width}px` }"
            >
                <slot />
            </span>
        </Teleport>
    </span>
</template>
