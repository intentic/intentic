<!-- The sandbox's own desktop (the one the agent's `desktop` tools drive) as a Browsers tab, live, with a way to take it
     over: the whole display (`desktop://`), or one window on it (`app://`), cropped to that window and following it as
     it moves, and on to the one its app puts in its place. A window is drawn at its own size in the middle, smaller where
     it must be and never larger: a small one blown up to fill its tab reads as a bad picture of it (2026-12-27). No address bar or tabs of its own inside the picture, so every key and click the owner makes while driving
     is the desktop's; who has the wheel is said in the Browsers toolbar while this tab is in front, beside the press
     that quits the app a window is of (closing the tab leaves it running). -->
<script setup lang="ts">
import { Button, CopyButton, Icon, StatusBadge, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onScopeDispose, ref, toRef, watch } from "vue";
import { type DesktopStatus, useDesktopView } from "./useDesktopView";
import type { DesktopPointerAction } from "./desktopInput";
import type { TouchPhase } from "../../models/browsers/liveInput";
import { useDesktopQuery } from "./desktopQuery";
import { desktopStateOf } from "./runnerDesktops";
import { usePhoneStage } from "../../components/phoneStage";
import { pickedControl, type RefTarget, useKeyboardRoom, useStageDot, useStageField } from "../../models/browsers/stageField";
import StageField from "../../parts/live-stage/StageField.vue";
import StageKeys from "../../parts/live-stage/StageKeys.vue";
import StageTouch from "../../parts/live-stage/StageTouch.vue";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useTier } from "../../client/sandbox/useTier";
import { useTerminalPanel } from "../../models/terminal/useTerminalPanel";
import { useBusySince, useLineWithElapsed } from "../../components/progress/useProgress";
import { runOperation } from "../../workbench/operations/operations";

const {
    window: windowId,
    runner,
    active,
    toolsTo,
    atHand = false,
} = defineProps<{
    // The window on the desktop to open with, by its id; absent for the whole display. Fixed for the tab's life, as its
    // key is; `window` says when the picture has gone on to another.
    window?: string | undefined;
    // The runner whose desktop it is (runnerDesktops.ts), absent for this sandbox's own; fixed like the window.
    runner?: string | undefined;
    // In front and on screen: the picture streams, and this tab's verbs are in the toolbar.
    active: boolean;
    toolsTo: HTMLElement | undefined;
    // Opened to be used, in a tab of its own (AppWindow.vue): the first press into the picture takes it over, and what the
    // window leaves free is the wallpaper.
    atHand?: boolean;
}>();
// What stands there while the picture is on its way, in place of the line that says so.
const slots = defineSlots<{ arriving?: () => unknown }>();

// The window this tab was of has closed, and the reader wants the tab gone with it.
// `window`: the picture is of this one now, which its app put in the place of the last.
const emit = defineEmits<{ close: []; window: [id: string] }>();

const t = useT();
const { activeSandboxId } = useSandbox();
const stageEl = ref<HTMLElement | null>(null);
// Where the keyboard is while the picture has it, and what a finger does there (stageField.ts, liveInput.ts).
const field = useStageField(stageEl);
const { phone, sideways, touch } = usePhoneStage();
const watchHint = ref(false);
const view = useDesktopView(activeSandboxId, {
    window: windowId,
    runner,
    visible: toRef(() => active),
    onWatchTap: () => sayWatching(),
    soft: () => field.softKeyboard.value,
});
const { zoom, trackpad } = view.touch;
watch(view.window, (id) => id !== undefined && emit(`window`, id));
const canvasEl = ref<HTMLCanvasElement | null>(null);
watch(canvasEl, (canvas) => view.attachCanvas(canvas));
// castd's picture, where it carries the desktop: a canvas of its own, drawn by the media path's decode worker.
const mediaEl = ref<HTMLCanvasElement | null>(null);
watch(mediaEl, (canvas) => view.media?.attach(canvas));
const pictureEl = computed(() => mediaEl.value ?? canvasEl.value);
// castd sends the pointer's look rather than drawing it into the picture; the daemon's video has it drawn in.
const cursor = computed(() => (view.kind.value === `media` && view.driving.value ? { cursor: view.media?.cursor.value ?? `default` } : undefined));
// A window at its own size, or as much of it as there is room for; the whole display fills its box.
const size = computed(() => {
    const [width, height] = [view.width.value, view.height.value];
    return windowId === undefined
        ? { width: `100%`, height: `100%` }
        : { width: `min(${width}px, 100cqw, ${(100 * width) / height}cqh)`, height: `auto`, aspectRatio: `${width} / ${height}` };
});
// Nothing of the desktop shows through where a window was.
const picture = computed(() => ({
    [`shadow-2xl`]: windowId !== undefined && view.status.value === undefined,
    invisible: view.status.value?.kind === `between`,
}));

// The sentence over the picture while there is none; undefined once frames flow.
const message = computed<string | undefined>(() => {
    const status: DesktopStatus | undefined = view.status.value;
    if (status === undefined) {
        return undefined;
    }
    switch (status.kind) {
        case `connecting`:
            return t(`desktop.desktop.connecting`);
        case `reconnecting`:
            return t(`desktop.desktop.reconnecting`);
        case `waiting`:
            return t(`desktop.desktop.waiting`);
        case `between`:
            return t(`desktop.desktop.between`);
        case `unreachable`:
            return t(`desktop.desktop.unreachable`);
        case `unsupported`:
            return t(`desktop.desktop.unsupported`);
        case `refused`:
            return t(`desktop.desktop.refused`);
        case `gone`:
            return undefined;
        case `authFailed`:
            return t(`desktop.desktop.authFailed`, { reason: status.detail });
        default:
            // `failed`, in the daemon's own sentence ("The desktop could not start: …").
            return status.detail === `` ? t(`desktop.desktop.unavailable`) : status.detail;
    }
});
const gone = computed(() => view.status.value?.kind === `gone`);
const ARRIVING: ReadonlySet<DesktopStatus[`kind`] | undefined> = new Set([`connecting`, `waiting`, `between`]);
const arriving = computed(() => slots.arriving !== undefined && ARRIVING.has(view.status.value?.kind));

// How long the picture has been on its way, after the line that says so once it outlasts a blip: the reconnect loop never
// gives up. One wait runs from the connect through the first frame and every retry, and ends once frames flow or the
// line says why none will.
const WAITS: ReadonlySet<DesktopStatus[`kind`]> = new Set([`connecting`, `reconnecting`, `waiting`, `between`, `unreachable`, `authFailed`]);
const messageLine = useLineWithElapsed(
    message,
    useBusySince(() => view.status.value !== undefined && WAITS.has(view.status.value.kind)),
);

// An empty desktop is one black screen, the same picture as a stream that never came: once frames flow and the daemon
// counts no window on it, the view says so, and says how a window gets there. Never on an unknown count (a daemon too
// old to say, or a desktop with no window manager), since "nothing is open" would then be a guess; never for one
// window's tab, which is of something that is there.
const desk = useDesktopQuery();
const state = computed(() => desktopStateOf(desk.state.value, runner));
const empty = computed(() => windowId === undefined && view.status.value === undefined && state.value?.running === true && state.value.windows === 0);
// The do-it-yourself half is a shell's, so it goes to whoever has the rail's terminal (ShellDesktop.vue).
const { canShip } = useTier();
const terminal = useTerminalPanel();
const exportLine = computed(() => (state.value?.display === undefined ? undefined : `export DISPLAY=${state.value.display}`));

/* ---- Quit the app this window is of ------------------------------------------------------------------------------ */

// compat(daemon<1.469.0): POST /apps/stop (nativeApps.stop). An older daemon ends no app: the tab then has no Quit.
const quittable = computed(() => windowId !== undefined && runner === undefined && supportsRoute(`nativeApps.stop`));
const quitting = ref(false);
// It was asked to close and is still there, so the press now ends it. A click into the picture takes that back: the app
// asked something (unsaved work) and was answered.
const stillOpen = ref(false);
const quit = async (): Promise<void> => {
    const window = view.window.value;
    if (window === undefined || quitting.value) {
        return;
    }
    const force = stillOpen.value;
    quitting.value = true;
    // Unwatched, so a refusal is said as a notice; an app that went shows it here, where its window was.
    const started = await runOperation<{ readonly running: boolean }>(`workspace/desktop-quit/${window}`, {
        what: t(`desktop.desktop.quitting`),
        failed: t(`desktop.desktop.couldntQuit`),
        quietWhen: () => true,
        task: () => sandboxRpc.nativeApps.stop({ window, ...(force ? { force } : {}) }),
    });
    quitting.value = false;
    stillOpen.value = started.kind !== `refused` && started.run.value?.running === true;
};
const quitWords = computed(() =>
    stillOpen.value
        ? { title: t(`desktop.desktop.forceQuit`), note: t(`desktop.desktop.forceQuitNote`) }
        : { title: t(`desktop.desktop.quit`), note: t(`desktop.desktop.quitNote`) },
);

const toggle = async (): Promise<void> => {
    if (view.driving.value) {
        view.handBack();
        return;
    }
    view.takeOver();
    // The keyboard follows the hands: keys reach the desktop only while the picture has focus.
    await nextTick();
    field.focus();
};

// A tap on a desktop that is not the finger's to use does nothing, so it says why, and how to change that.
const HINT_MS = 3500;
let hintTimer: number | undefined;
const sayWatching = (): void => {
    watchHint.value = true;
    window.clearTimeout(hintTimer);
    hintTimer = window.setTimeout(() => (watchHint.value = false), HINT_MS);
};
onScopeDispose(() => window.clearTimeout(hintTimer));

// Pointer events rather than mouse events, for the capture: a drag released outside the picture still lets go of the
// button on the desktop instead of leaving it held there.
const zoomEl = ref<HTMLElement | null>(null);
const bindZoom = (element: RefTarget): void => {
    zoomEl.value = element instanceof HTMLElement ? element : null;
};
let touched: { readonly x: number; readonly y: number } | undefined;
const pointer = (phase: TouchPhase, event: PointerEvent): void => {
    if (pickedControl(event.target)) {
        return;
    }
    if (phase === `down`) {
        // A press is a gesture: a copy made on the desktop is written, and its sound may start.
        view.media?.gesture();
        if (atHand && !view.driving.value && !gone.value) {
            view.takeOver();
        }
        field.place(event);
    }
    if (pictureEl.value === null) {
        return;
    }
    // A finger scrolls, magnifies and taps (touchGestures.ts), watching or not; a mouse is the desktop's own.
    if (event.pointerType === `touch`) {
        if (phase === `down`) {
            field.touchSeen.value = true;
            stillOpen.value = false;
            field.focus();
        }
        touched = { x: event.clientX, y: event.clientY };
        if (zoomEl.value !== null) {
            view.touch.onTouch(phase, event, pictureEl.value, zoomEl.value);
        }
        return;
    }
    if (!view.driving.value) {
        return;
    }
    const action: DesktopPointerAction = phase === `cancel` ? `up` : phase;
    if (action === `down`) {
        stillOpen.value = false;
        // No text selection, middle-click autoscroll or drag image of ours; the focus they would have moved is moved here.
        event.preventDefault();
        field.focus();
        stageEl.value?.setPointerCapture(event.pointerId);
    }
    view.onPointer(action, event, pictureEl.value);
};
// A finger on the picture is a gesture and nothing else: no focus moving, no mouse made up from it.
const touchStart = (event: TouchEvent): void => {
    if (!pickedControl(event.target)) {
        event.preventDefault();
    }
};
useKeyboardRoom((open) => {
    if (pictureEl.value !== null && zoomEl.value !== null) {
        view.touch.refit(pictureEl.value, zoomEl.value, open ? touched : undefined);
    }
});
// Turned, the phone fits the picture to another width: what was magnified for the other one starts over.
watch(sideways, () => view.touch.resetZoom());
const trackpadDot = useStageDot(stageEl, view.touch.trackpadCursor);
const typing = {
    keydown: view.onKeyDown,
    beforeinput: view.touch.onBeforeInput,
    input: view.touch.onInput,
    compositionupdate: view.touch.onCompositionUpdate,
    compositionend: view.touch.onCompositionEnd,
    paste: view.onPaste,
};
const letGo = (event: FocusEvent): void => {
    const next = event.relatedTarget;
    if (!(next instanceof Node && stageEl.value?.contains(next) === true)) {
        view.touch.release();
    }
};
const wheel = (event: WheelEvent): void => {
    if (pictureEl.value !== null) {
        view.onWheel(event, pictureEl.value);
    }
};

// What the toolbar's own controls ask of this tab: the hand on the wheel, and where the keyboard goes.
defineExpose({ driving: view.driving, toggle, focus: () => field.focus() });
</script>

<template>
    <!-- Who has the desktop, and the one press that changes it, in the toolbar while this tab is in front. -->
    <Teleport v-if="active && toolsTo && !gone" :to="toolsTo">
        <!-- The daemon refuses the agent's desktop tools while the owner holds it; this says so, and lapses when the hold does.
             Loud: the agent is held until the hand goes back. -->
        <StatusBadge
            v-if="view.held.value && !(phone && view.driving.value)"
            variant="warning"
            size="xs"
            loud
            :label="view.driving.value ? t(`desktop.desktop.agentWaits`) : t(`desktop.desktop.heldElsewhere`)"
            class="shrink-0"
            v-tooltip.bottom="{ title: t(`desktop.desktop.heldTitle`), note: t(`desktop.desktop.heldNote`) }"
        />
        <Button
            v-if="phone"
            size="small"
            class="shrink-0"
            :tier="view.driving.value ? `boring` : `accent`"
            :label="view.driving.value ? t(`desktop.desktop.handBack`) : t(`desktop.desktop.takeOver`)"
            @click="toggle"
        />
        <button
            v-else
            type="button"
            :class="ui.chip({ on: view.driving.value }, `shrink-0 font-medium`, !view.driving.value && `text-content`)"
            :aria-pressed="view.driving.value"
            v-tooltip.bottom="
                view.driving.value
                    ? { title: t(`desktop.desktop.handBack`), note: t(`desktop.desktop.handBackNote`) }
                    : { title: t(`desktop.desktop.takeOver`), note: t(`desktop.desktop.takeOverNote`) }
            "
            @click="toggle"
        >
            <span v-if="view.driving.value" class="size-1.5 rounded-full bg-current"></span>
            {{ view.driving.value ? t(`desktop.desktop.handBack`) : t(`desktop.desktop.takeOver`) }}
        </button>
        <button
            v-if="quittable"
            type="button"
            :class="ui.chip({}, `shrink-0 font-medium`, stillOpen ? `text-danger` : `text-content`)"
            :disabled="quitting"
            :aria-busy="quitting || undefined"
            v-tooltip.bottom="quitWords"
            @click="quit"
        >
            {{ quitWords.title }}
        </button>
        <StageTouch v-if="phone && view.driving.value" :field="field" :trackpad="{ on: trackpad, set: view.touch.setTrackpad }" />
    </Teleport>

    <!-- Letterboxed into whatever box this is; clicks are aimed at the picture, not the box. -->
    <div class="flex h-full min-h-0 w-full flex-col" :class="atHand ? `os-desktop` : `bg-terminal`">
        <div class="relative min-h-0 flex-1">
            <div
                ref="stageEl"
                tabindex="0"
                data-quiet-focus
                :aria-label="t(`desktop.desktop.stageLabel`)"
                class="absolute inset-0 touch-none select-none overflow-hidden outline-none"
                @pointerdown="pointer(`down`, $event)"
                @pointermove="pointer(`move`, $event)"
                @pointerup="pointer(`up`, $event)"
                @pointercancel="pointer(`cancel`, $event)"
                @touchstart="touchStart"
                @wheel="wheel"
                @focus.self="field.focus()"
                @focusout="letGo"
                @contextmenu.prevent
            >
                <div :ref="bindZoom" class="absolute inset-0 [container-type:size]" :style="zoom">
                    <canvas
                        v-if="view.kind.value === 'media'"
                        ref="mediaEl"
                        class="absolute inset-0 m-auto object-contain"
                        :class="picture"
                        :style="[size, cursor]"
                    />
                    <canvas v-else ref="canvasEl" class="absolute inset-0 m-auto object-contain" :class="picture" :style="size" />
                </div>
                <StageField
                    :field="field"
                    :label="t(`desktop.desktop.stageLabel`)"
                    :listeners="typing"
                    :dot="view.driving.value ? trackpadDot : undefined"
                />
                <div v-if="message" class="pointer-events-none absolute inset-0 flex items-center justify-center px-4">
                    <slot v-if="arriving" name="arriving" />
                    <span v-else class="max-w-md rounded-md bg-card px-2 py-1 text-center text-xs text-muted">{{ messageLine }}</span>
                </div>
            </div>
            <!-- While driving, the picture rings: a stray keystroke is the one real mistake here. -->
            <div v-if="view.driving.value" class="pointer-events-none absolute inset-0 ring-2 ring-inset ring-primary-500" />

            <!-- Said on a tap that went nowhere: who has the desktop, and the way to use it. -->
            <div v-if="watchHint && !view.driving.value && !gone" class="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center px-3">
                <div class="pointer-events-auto flex min-h-9 items-center gap-3 rounded-full border border-line bg-card px-3.5 py-1 shadow-lg">
                    <span class="text-xs text-content">{{ t(`desktop.desktop.watchingOnly`) }}</span>
                    <!-- A phone has it in the bar under the picture. -->
                    <button v-if="!phone" type="button" :class="ui.chip({ on: true }, `-mr-2.5 shrink-0 font-medium`)" @click="toggle">
                        {{ t(`desktop.desktop.takeOver`) }}
                    </button>
                </div>
            </div>
            <div
                v-if="touch && !phone && view.driving.value"
                class="absolute bottom-3 right-3 z-[2] flex rounded-lg border border-line bg-card shadow-lg"
            >
                <StageTouch :field="field" :trackpad="{ on: trackpad, set: view.touch.setTrackpad }" />
            </div>

            <!-- The window closed under the tab: nothing left to show, and the one thing to do. -->
            <div v-if="gone" class="absolute inset-0 flex items-center justify-center p-4" :class="atHand ? `` : `bg-card`">
                <div class="flex max-w-sm flex-col items-center gap-2 text-center" :class="atHand ? `[text-shadow:var(--wallpaper-ink-shadow,none)]` : ``">
                    <Icon name="window-maximize" class="text-2xl text-subtle" />
                    <p class="text-sm font-medium text-content">{{ t(`browsers.app.closed`) }}</p>
                    <button type="button" class="ui-chip mt-1 font-medium" @click="emit(`close`)">{{ t(`browsers.browsers.closeTab`) }}</button>
                </div>
            </div>

            <!-- Beside the stage, not in it: a press on this card is the page's, never a click sent to the desktop. -->
            <div v-if="empty" class="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
                <div
                    class="pointer-events-auto flex max-w-sm flex-col items-center gap-2 rounded-lg border border-line bg-card px-5 py-4 text-center shadow-lg"
                >
                    <Icon name="screen" class="text-2xl text-subtle" />
                    <p class="text-sm font-medium text-content">{{ t(`desktop.desktop.emptyTitle`) }}</p>
                    <p class="text-xs text-muted">{{ t(`desktop.desktop.emptyNote`) }}</p>
                    <template v-if="canShip && exportLine !== undefined">
                        <p class="mt-1 text-xs text-muted">{{ t(`desktop.desktop.emptyYourself`) }}</p>
                        <div class="flex max-w-full items-center gap-1 rounded-md bg-overlay py-0.5 pl-2 pr-0.5">
                            <code class="truncate font-mono text-xs text-content">{{ exportLine }}</code>
                            <CopyButton :text="exportLine" />
                        </div>
                        <button type="button" class="ui-chip mt-1 font-medium" @click="terminal.setOpen(true)">
                            <Icon name="terminal" />
                            {{ t(`desktop.desktop.openTerminal`) }}
                        </button>
                    </template>
                </div>
            </div>
        </div>
        <StageKeys
            v-if="field.softKeyboard.value && view.driving.value"
            :field="field"
            :armed="view.touch.armed"
            :press-key="view.touch.pressKey"
            :paste="view.onPaste"
        />
    </div>
</template>
