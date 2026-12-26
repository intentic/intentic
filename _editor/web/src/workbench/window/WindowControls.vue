<script setup lang="ts">
import { useTheme } from "@intentic/ui";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import {
    announceDesktopMode,
    DESKTOP_WINDOW_EVENT,
    type DesktopWindowEvent,
    desktopFrameless,
    workDesktopWindow,
} from "../../app/environments/desktop";
import { onOsScreen } from "../../app/environments/osScreen";
import { announceBarReady } from "../../lib/windows/firstScreenDrawn";
import { BAR, type BarEdges, cameOrWent, type Corner, CORNER_MARK, cornerHolders, OCCUPANT, SURFACE } from "./controlsReserve";
import { handBackOwnPanel } from "./floating";
import { themeRowValue } from "../../skins/themeRow";
import { useSkin } from "../../skins/useSkin";
import { domLayout, pressOf, windowGesture } from "./windowGesture";
import { useT } from "@intentic/ui/i18n";

const t = useT();

/* THE WINDOW'S OWN THREE BUTTONS, FLOATING IN THE TOP-RIGHT CORNER OF A WINDOW THAT HAS NO FRAME — and the page under
   them read as the handle the frame used to be (windowGesture.ts). Nothing else is drawn: no bar, no strip, no fill. */

const frameless = desktopFrameless();
// On Intentic OS's screen every window of this kind is that screen, or stands in a tab of it, which is what closes it.
const drawn = frameless && !onOsScreen();
const maximized = ref(false);
const controls = ref<HTMLElement>();
/* The app's own screens follow this page's light; it cannot see this window's storage, so the scheme is announced, and
   the look the reader keeps here beside it, which the app's other pages adopt (desktop.ts `announceDesktopMode`). */
const { scheme, choice: schemeChoice } = useTheme();
const { skin, choice: skinChoice } = useSkin();
const look = computed(() => themeRowValue(schemeChoice.value, skinChoice.value, skin.value));
const route = useRoute();

/* A floating panel's × is its dock (windows.rs), said as one, so the workspace takes the panel back without waiting. */
const close = (): void => {
    if (!handBackOwnPanel()) {
        workDesktopWindow(`close`);
    }
};

/* --- The corner ---------------------------------------------------------------------------------------------- */

/* Measured rather than declared: which bar ends at the window's right edge is a fact about the layout (controlsReserve.ts).
   A bar gives up its right end; a surface with no bar along its top is handed the band's height to keep clear. A bar
   that stops short of the edge (a strip stands beyond it, or a page's title row ends a padding in) gives up only what
   the buttons still cover of it, so its last control keeps the same gap to them as a bar running to the edge. */
type Gives = `width` | `band`;
const PROPERTY = { width: `padding-inline-end`, band: `--window-band` } as const satisfies Record<Gives, string>;
const valueOf = (gives: Gives, short: number): string => {
    if (gives === `band`) {
        return `var(--bar-height)`;
    }
    return short <= 0 ? `var(--window-controls-width)` : `max(0px, calc(var(--window-controls-width) - ${Math.round(short)}px))`;
};
interface Reserved {
    readonly box: HTMLElement;
    readonly gives: Gives;
    readonly value: string;
}
let reserved: readonly Reserved[] = [];
/* Whether the corner's holders include a bar, whose controls run up to these buttons and so get a divider between the two groups. */
const besideBar = ref(false);
let scheduled = 0;

const release = (entry: Reserved): void => {
    entry.box.style.removeProperty(PROPERTY[entry.gives]);
    entry.box.removeAttribute(CORNER_MARK);
};

/* THE BARS, WATCHED FOR MOVING. */
let observer: ResizeObserver | undefined;
const watched = new Set<Element>();

/* THE DOCUMENT, WATCHED FOR BARS ARRIVING AND LEAVING. */
let arrivals: MutationObserver | undefined;

const watchBars = (bars: readonly HTMLElement[]): void => {
    if (observer === undefined) {
        return;
    }
    for (const bar of watched) {
        if (!bars.includes(bar as HTMLElement)) {
            observer.unobserve(bar);
            watched.delete(bar);
        }
    }
    for (const bar of bars) {
        if (!watched.has(bar)) {
            observer.observe(bar);
            watched.add(bar);
        }
    }
};

/// Where a bar that somehow has no box counts as being: outside the band, short of the corner.
const NOWHERE: BarEdges = { top: Number.POSITIVE_INFINITY, bottom: Number.NEGATIVE_INFINITY, right: Number.NEGATIVE_INFINITY };

/* The buttons' own box, which is both the corner a bar gives up and the band along the top edge that drags. */
const cornerOf = (): Corner & { readonly right: number } => {
    const box = controls.value?.getBoundingClientRect();
    return box === undefined
        ? { left: Number.POSITIVE_INFINITY, bottom: 0, right: Number.POSITIVE_INFINITY }
        : { left: box.left, bottom: box.bottom, right: box.right };
};

const measure = (): void => {
    scheduled = 0;
    const corner = cornerOf();
    const bars = [...document.querySelectorAll<HTMLElement>(BAR)];
    const surfaces = [...document.querySelectorAll<HTMLElement>(SURFACE)];
    const occupants = [...bars, ...surfaces];
    // One box per bar, read once: `getBoundingClientRect` is a layout flush, and this runs on resize frames.
    const boxes = new Map<HTMLElement, DOMRect>(occupants.map((bar) => [bar, bar.getBoundingClientRect()]));
    watchBars(occupants);
    // Out of sight holds nothing: a column kept laid out but hidden (the opened tabs tucked away), or parked
    // past the window's edge (the chat folded behind it, its bookmark halfway down the edge), both SidePanel.vue. Either would otherwise take the corner from
    // the bar on screen beside it, leaving that bar's controls under the buttons.
    const visible = (list: readonly HTMLElement[]): HTMLElement[] =>
        list.filter((box) => (boxes.get(box)?.left ?? 0) < corner.right && box.checkVisibility?.({ visibilityProperty: true }) !== false);
    const holders = cornerHolders(visible(bars), visible(surfaces), (bar) => boxes.get(bar) ?? NOWHERE, corner);
    const next = holders.map(({ box, gives }): Reserved => ({
        box,
        gives,
        value: valueOf(gives, corner.right - (boxes.get(box)?.right ?? corner.right)),
    }));
    const same =
        next.length === reserved.length &&
        next.every(
            (entry, index) => entry.box === reserved[index]?.box && entry.gives === reserved[index]?.gives && entry.value === reserved[index]?.value,
        );
    if (same) {
        return;
    }
    for (const entry of reserved) {
        release(entry);
    }
    for (const entry of next) {
        entry.box.style.setProperty(PROPERTY[entry.gives], entry.value);
        // Said on the box too, so a bar can lay itself out for the room it lost (ChatTabs.vue lets its title off centre).
        entry.box.setAttribute(CORNER_MARK, entry.gives);
    }
    reserved = next;
    besideBar.value = next.some((entry) => entry.gives === `width`);
};

/* One measurement per frame at most, and only after something that can have moved a bar: the window resizing, a bar resizing (the observer above). */
const schedule = (): void => {
    if (scheduled === 0) {
        scheduled = requestAnimationFrame(measure);
    }
};

// A bar arrives with its own controls at its right end, and every view mounts through a dynamic import (asyncView),
// so none of the events below is still pending when its bars land. Measured on the spot rather than on the next
// frame: this runs at the microtask checkpoint after the patch that inserted the bar, still before that patch is
// painted, so no frame paints a bar's control under the window's buttons.
const onArrivals = (records: MutationRecord[]): void => {
    if (!cameOrWent(records, OCCUPANT)) {
        return;
    }
    if (scheduled !== 0) {
        cancelAnimationFrame(scheduled);
    }
    measure();
};

/* --- The page as the handle ---------------------------------------------------------------------------------- */

/* A PRESS ASKS FOR THE WINDOW ONLY ONCE IT HAS BECOME A DRAG: the primary button still down after a few pixels of
   travel, with nothing on the page having taken the gesture in between (a `dragstart` is the page's own drag). Asking
   on the press itself was a freeze: the platform's move loop starts a moment later and asynchronously (a navigation,
   then `start_dragging` off the callback), and a press released before it began — a click on the background, a drag
   the page took over — left the window glued to the pointer with no release to end it (tauri-apps/tauri#10767). */
const DRAG_THRESHOLD_PX = 4;

/* AND IT SELECTS NOTHING WHILE IT IS DOWN. The webview answers a press on the background by anchoring a selection at
   the caret position NEAREST it — for a press on the empty band, a line of text elsewhere on the screen entirely —
   and extends it over the very travel that asks for the drag. Cancelling `selectstart` stops that and leaves the
   focus and the click alone, which cancelling the press itself would not; it also covers what the move loop leaves
   behind, since that loop swallows the button's release (`start_dragging`, windows.rs) and the webview goes on
   believing the button is down: a `selectstart` refused once is refused for the rest of that press, and the travel
   before the loop starts always draws one. */

/* A press this page took for the window, while it is still down; `armed` is where it landed, until it becomes a drag. */
let holding = false;
let armed: { readonly x: number; readonly y: number } | undefined;

const blockSelection = (event: Event): void => {
    event.preventDefault();
};

const letGo = (): void => {
    if (!holding) {
        return;
    }
    holding = false;
    armed = undefined;
    document.removeEventListener(`selectstart`, blockSelection, true);
    window.removeEventListener(`pointermove`, onHeldMove, true);
    window.removeEventListener(`pointerup`, letGo, true);
    window.removeEventListener(`pointercancel`, letGo, true);
    window.removeEventListener(`dragstart`, letGo, true);
    window.removeEventListener(`blur`, letGo);
};
const onHeldMove = (event: PointerEvent): void => {
    if (!holding) {
        return;
    }
    // The button is up and its release was never seen (the platform ate it): there is nothing to drag with.
    if ((event.buttons & 1) === 0) {
        letGo();
        return;
    }
    if (armed === undefined || Math.hypot(event.clientX - armed.x, event.clientY - armed.y) < DRAG_THRESHOLD_PX) {
        return;
    }
    // Asked once per press; the press stays held, so the selection stays blocked for the whole of the platform's move loop.
    armed = undefined;
    workDesktopWindow(`drag`);
};
/* Takes a press for the window: blocks the selection it would start, and arms the drag (a maximise has none to arm). */
const take = (x: number, y: number, drag: boolean): void => {
    letGo();
    holding = true;
    armed = drag ? { x, y } : undefined;
    document.addEventListener(`selectstart`, blockSelection, true);
    // Capture, so a surface that stops its own pointer events can neither hide the travel nor the release.
    window.addEventListener(`pointermove`, onHeldMove, true);
    window.addEventListener(`pointerup`, letGo, true);
    window.addEventListener(`pointercancel`, letGo, true);
    window.addEventListener(`dragstart`, letGo, true);
    window.addEventListener(`blur`, letGo);
};

const onPress = (event: MouseEvent): void => {
    // The primary button only: a right-press anywhere is that place's own context menu.
    if (event.button !== 0) {
        return;
    }
    const gesture = windowGesture(pressOf(event), domLayout(cornerOf().bottom));
    if (gesture === undefined) {
        return;
    }
    take(event.clientX, event.clientY, gesture === `drag`);
    // A maximise is a click, answered on the press; a drag is answered once it is one (the names are the app's own,
    // environments/desktop.ts `DesktopWindowVerb`).
    if (gesture === `maximize`) {
        workDesktopWindow(`maximize`);
    }
};

// What the window is doing to itself, which is most of what happens to it: Win+↑, a drag to the top edge, a
// snap layout, the platform's own restore. The glyph follows the window rather than the presses on this page.
const onWindowEvent = (event: Event): void => {
    maximized.value = (event as CustomEvent<DesktopWindowEvent>).detail?.maximized === true;
};

let stopWatching: (() => void) | undefined;
let stopAnnouncing: (() => void) | undefined;

/* The buttons have the corner of whichever bar ends there, and the page under them is the handle. */
const holdCorner = (): void => {
    observer = typeof ResizeObserver === `undefined` ? undefined : new ResizeObserver(schedule);
    arrivals = typeof MutationObserver === `undefined` ? undefined : new MutationObserver(onArrivals);
    arrivals?.observe(document.body, { childList: true, subtree: true });
    window.addEventListener(DESKTOP_WINDOW_EVENT, onWindowEvent);
    // Capture, because a surface's own handlers may stop a press from bubbling, and a window that cannot be
    // moved from part of its background is a window that feels stuck.
    window.addEventListener(`mousedown`, onPress, true);
    window.addEventListener(`resize`, schedule);
    window.addEventListener(`click`, schedule, true);
    window.addEventListener(`keyup`, schedule, true);
    stopWatching = watch(() => route.fullPath, schedule);
    schedule();
};

onMounted(() => {
    if (!frameless) {
        return;
    }
    // What turns the reserve on for every bar in this window, and clears the corner on the entry screens (styles.css, @intentic/entry-css).
    document.documentElement.setAttribute(`data-frameless`, drawn ? `` : `bare`);
    if (drawn) {
        holdCorner();
    }
    /* The app is waiting to hear this, and that the first screen will be said when drawn (lib/windows/firstScreenDrawn.ts). */
    announceBarReady();
    announceDesktopMode(scheme.value, look.value);
    stopAnnouncing = watch([scheme, look], ([nextScheme, nextLook]) => announceDesktopMode(nextScheme, nextLook));
});

onUnmounted(() => {
    if (!frameless) {
        return;
    }
    document.documentElement.removeAttribute(`data-frameless`);
    letGo();
    observer?.disconnect();
    observer = undefined;
    watched.clear();
    arrivals?.disconnect();
    arrivals = undefined;
    window.removeEventListener(DESKTOP_WINDOW_EVENT, onWindowEvent);
    window.removeEventListener(`mousedown`, onPress, true);
    window.removeEventListener(`resize`, schedule);
    window.removeEventListener(`click`, schedule, true);
    window.removeEventListener(`keyup`, schedule, true);
    stopWatching?.();
    stopAnnouncing?.();
    if (scheduled !== 0) {
        cancelAnimationFrame(scheduled);
    }
    for (const entry of reserved) {
        release(entry);
    }
    reserved = [];
});
</script>

<template>
    <!-- Fixed to the viewport, which is what keeps a press on them from being the window's (windowGesture.ts `inOverlay`). -->
    <div v-if="drawn" ref="controls" class="window-controls" :class="{ 'window-controls-beside-bar': besideBar }">
        <button type="button" class="window-control" :aria-label="t(`shell.windowControls.minimise`)" @click="workDesktopWindow(`minimize`)">
            <Icon name="minus" class="text-sm" />
        </button>
        <button
            type="button"
            class="window-control"
            :aria-label="maximized ? t(`shell.windowControls.restore`) : t(`shell.windowControls.maximise`)"
            @click="workDesktopWindow(`maximize`)"
        >
            <Icon :name="maximized ? `restore` : `square`" class="text-sm" />
        </button>
        <button type="button" class="window-control window-control-close" :aria-label="t(`ui.action.close`)" @click="close">
            <Icon name="times" class="text-sm" />
        </button>
    </div>
</template>

<style scoped>
/* Over whatever the layout put in the corner, on no ground of their own: the bar that ends there keeps this much of itself clear (controlsReserve.ts). */
.window-controls {
    position: fixed;
    inset-block-start: 0;
    inset-inline-end: 0;
    z-index: 40;
    display: flex;
    height: var(--bar-height);
}

/* A BAR'S OWN CONTROLS AND THE WINDOW'S, TOLD APART: a hairline centred in the gap the bar gives up beyond the buttons
   (`--window-controls-width` less `--window-controls-buttons`, styles.css), so a bar's last icon never reads as a fourth
   window button. Only beside a bar: a surface handed the band has no row of controls to divide from. Takes no presses, so
   the gap stays the window's handle. */
.window-controls-beside-bar::before {
    content: "";
    position: absolute;
    inset-block-start: 50%;
    inset-inline-start: calc((var(--window-controls-buttons) - var(--window-controls-width)) / 2);
    width: 1px;
    height: 1.125rem;
    translate: 0 -50%;
    background: var(--color-line-strong);
    pointer-events: none;
}

/* Each control fills the band's height for a reliable corner target. */
.window-control {
    display: flex;
    width: 2.5rem;
    align-items: center;
    justify-content: center;
    color: var(--color-muted);
    transition:
        background-color var(--motion-hover),
        color var(--motion-hover);
}

.window-control:hover {
    background: var(--color-overlay);
    color: var(--color-content);
}

/* The close control is red only while hovered. */
.window-control-close:hover {
    background: var(--color-danger-600);
    color: var(--color-danger-0);
}

.window-control:focus-visible {
    outline: 1px solid var(--color-primary-500);
    outline-offset: -2px;
}
</style>
