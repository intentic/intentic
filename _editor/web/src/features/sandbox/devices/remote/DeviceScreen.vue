<!-- One of the owner's computers' screens, live, to see and use from here (useDeviceScreen.ts on the media path every
     live picture in the editor takes). The toolbar says how it is connected and holds what remote desktop needs beside the
     picture: which monitor, how it is scaled, watching without touching, the chords a browser cannot send, sound, the
     pointer held in the picture, full screen with every key going to the far computer, and the moves to wherever else
     it can be drawn (screenPlaces.ts: a tab beside any section, a window of its own, back from that window). In a tab of
     the side panel the toolbar rides the panel's own bar beside its tab (sideBar.ts), so the screen has one bar over it
     wherever it is drawn. On a phone or tablet a finger is its mouse or its trackpad, and its on-screen keyboard types
     over there. -->
<script setup lang="ts">
import { Button, Icon, Picker, SegmentedControl, StatusBadge, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onScreen } from "../../../../workbench/window/onScreen";
import { isApplePlatform } from "@intentic/ui/keys";
import { computed, onScopeDispose, ref, watch } from "vue";
import { type RouteLocationRaw, RouterLink } from "vue-router";
import { useBusySince, useLineWithElapsed } from "../../../../components/progress/useProgress";
import { useSideBarSeat } from "../../../../workbench/side/sideBar";
import { usePixelSnap } from "../../../../models/browsers/media/pixelSnap";
import { windowOf } from "../../../../models/browsers/media/pixelRatio";
import { type RemoteMonitor, useRemoteApi } from "../../../../models/sandbox/devices/remote/remoteApi";
import type { ScreenMoves } from "../../../../models/sandbox/devices/remote/screenPlaces";
import ConnectionBadge from "./ConnectionBadge.vue";
import ScreenMore from "./ScreenMore.vue";
import SendKeysMenu from "./SendKeysMenu.vue";
import { useFullscreenLock } from "./fullscreenLock";
import { useRemoteCursor } from "./remoteCursor";
import { askedBox, placePicture, type ScreenScale } from "./screenFit";
import { useScreenInput } from "./screenInput";
import { useDeviceScreen } from "./useDeviceScreen";

const {
    device,
    name,
    monitors,
    screenReason,
    place = `page`,
    back,
    visible = true,
    moves,
} = defineProps<{
    // The connection whose screen this is (`rog`).
    device: string;
    // The computer, as its page names it.
    name: string;
    monitors: readonly RemoteMonitor[];
    // Why the computer has no screen to show (its remote status's screenReason): said, and nothing dialled, until it has one.
    screenReason?: string | undefined;
    // Where it is drawn: its full page in Devices, a tab beside a section, or a window of its own.
    place?: `page` | `beside` | `window`;
    // The full page's way back to the computer's page.
    back?: RouteLocationRaw;
    // False for a tab behind another: the computer stops sending until it is in front again.
    visible?: boolean;
    moves?: ScreenMoves;
}>();
const monitor = defineModel<string | undefined>("monitor");

const t = useT();
const { mobile } = useDevice();

const rootEl = ref<HTMLElement | null>(null);
const stageEl = ref<HTMLElement | null>(null);
const zoomEl = ref<HTMLElement | null>(null);
const canvasEl = ref<HTMLCanvasElement | null>(null);
// Where the pictures are shown when they ride the peer's video track (useDeviceScreen asks for one); the canvas keeps
// its place under it, since every point the person sends is measured against it.
const videoEl = ref<HTMLVideoElement | null>(null);
// Over the `<video>`: what has gone still, exact, which video never quite is.
const overlayEl = ref<HTMLCanvasElement | null>(null);

const shown = computed(() => monitors.find((each) => each.id === monitor.value) ?? monitors.find((each) => each.primary) ?? monitors[0]);
const activeMonitor = computed(() => shown.value?.id ?? monitor.value);
const screen = useDeviceScreen(() => device, activeMonitor, {
    api: useRemoteApi(),
    shown: () => visible,
    noScreen: () => (monitors.length === 0 ? screenReason : undefined),
});
const { picture, status } = screen;
watch(canvasEl, (canvas) => picture.attach(canvas));
watch(videoEl, (video) => picture.attachVideo(video));
watch(overlayEl, (overlay) => picture.attachOverlay(overlay));

// Watching without touching: the computer's own grant, or the person's choice here.
const viewOnly = ref(false);
const driving = computed(() => status.value.kind === `live` && !screen.readOnly.value && !viewOnly.value);
const input = useScreenInput({ picture, driving, stage: stageEl, canvas: canvasEl, zoomBox: zoomEl, isMac: isApplePlatform() });
watch(viewOnly, (on) => on && input.releaseAll());

const lock = useFullscreenLock(rootEl, stageEl);
watch(lock.pointerLocked, (on) => input.lockPointer(on));

// In a tab of the side panel the toolbar hangs in the panel's bar after the tabs, not in a second bar under it
// (sideBar.ts); in full screen it comes back into the screen, which is then all there is.
const seat = useSideBarSeat();
const hoisted = computed(() => seat.value !== undefined && !lock.fullscreen.value);

// The picture's place on the stage (screenFit.ts), from the stage's size, the picture's pixels and this screen's ratio.
const scale = ref<ScreenScale>(`fit`);
const stage = ref({ width: 0, height: 0 });
const ratio = ref(1);
const observer = new ResizeObserver(([entry]) => {
    if (entry !== undefined) {
        stage.value = { width: entry.contentRect.width, height: entry.contentRect.height };
        ratio.value = windowOf(stageEl.value).devicePixelRatio;
    }
});
watch(stageEl, (element, before) => {
    if (before) {
        observer.unobserve(before);
    }
    if (element) {
        observer.observe(element);
    }
});
onScopeDispose(() => observer.disconnect());

// The toolbar's room: the stage's width, less what shares its bar: in the side panel's, about what the tabs and the
// panel's own presses beside it take; on its own, the way back or the computer's name. A tab beside a section is often a
// third of the window: there the toolbar keeps its words for the tips, and below that drops the scale (fitted is the one
// that reads in so little room).
const BAR_NEIGHBOURS = 240;
const BAR_LEAD = 140;
const room = computed(() => stage.value.width - (hoisted.value ? BAR_NEIGHBOURS : back !== undefined || place === `window` ? BAR_LEAD : 0));
const narrow = computed(() => mobile.value || (stage.value.width > 0 && room.value < 720));
const scaled = computed(() => !mobile.value && !(stage.value.width > 0 && room.value < 520));
// Slimmer still, the monitor, the chords and the occasional presses fold behind one ⋯ (ScreenMore.vue), and in the
// slimmest the connection and watching say themselves by colour and glyph, their words in the tips.
const folded = computed(() => stage.value.width > 0 && room.value < 360);
const bare = computed(() => folded.value && room.value < 200);
watch(scaled, (on) => {
    if (!on) {
        scale.value = `fit`;
    }
});

const pictureSize = computed(() => picture.painted.value ?? (picture.hello.value === undefined ? undefined : { width: picture.hello.value.width, height: picture.hello.value.height }));
const box = computed(() => (pictureSize.value === undefined ? undefined : placePicture(scale.value, pictureSize.value, stage.value, ratio.value)));
// The whole box a 1:1 picture scrolls over; the stage's own box otherwise.
const canvasBox = computed(() => {
    const at = box.value;
    return at === undefined ? undefined : { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` };
});
const scrollBox = computed(() =>
    scale.value === `actual` && box.value !== undefined
        ? { width: `${Math.max(stage.value.width, box.value.width)}px`, height: `${Math.max(stage.value.height, box.value.height)}px` }
        : undefined,
);
// The `<video>` and the canvas over it share the picture canvas's place, so its nudge onto the device's pixels is theirs.
const snapStyle = usePixelSnap(canvasEl, computed(() => ({ painted: picture.painted.value, box: canvasBox.value })));

// Asks the computer for the picture this scale wants: the stage's size to fit, its whole screen otherwise.
watch(
    [stage, scale, shown, ratio],
    () => {
        if (stage.value.width > 0 && stage.value.height > 0) {
            const asked = askedBox(scale.value, stage.value, shown.value, ratio.value);
            picture.requestSize(asked.width, asked.height);
        }
    },
    { deep: true },
);

const cursor = computed(() => (lock.pointerLocked.value ? `none` : driving.value ? picture.cursor.value : `default`));
// The computer's own pointer where it is not this viewer's (remoteCursor.ts).
const sprite = useRemoteCursor({ pointer: picture.pointer, look: picture.cursorLook, hidden: picture.cursorHidden, size: pictureSize, box, driving, stage: stageEl });
// The kept cursor while the pointer is locked, on the stage.
const lockedDot = computed(() => {
    const at = input.lockedCursor.value;
    const size = picture.hello.value;
    if (at === undefined || size === undefined || box.value === undefined) {
        return undefined;
    }
    return { left: `${box.value.left + (at.x * box.value.width) / size.width}px`, top: `${box.value.top + (at.y * box.value.height) / size.height}px` };
});

const scales = computed(() => [
    { value: `fit` as const, label: t(`sandbox.deviceScreen.scaleFit`) },
    { value: `actual` as const, label: `1:1` },
    { value: `fill` as const, label: t(`sandbox.deviceScreen.scaleFill`) },
]);
const monitorOptions = computed(() =>
    monitors.map((each) => ({ value: each.id, label: each.name, description: `${each.width}×${each.height}`, icon: `screen` as const })),
);
const moreMonitors = computed(() => (monitors.length > 1 ? monitorOptions.value.map((each) => ({ ...each, id: each.value })) : []));

// The sentence over the stage while there is no picture, after how long it has been on its way.
const message = computed(() => {
    switch (status.value.kind) {
        case `opening`:
        case `connecting`:
            return t(`sandbox.deviceScreen.connectingTo`, { name });
        case `reconnecting`:
            return t(`sandbox.deviceScreen.reconnecting`);
        case `waiting`:
            return t(`sandbox.deviceScreen.noScreenYet`, { name, reason: status.value.reason });
        case `failed`:
            return status.value.reason;
        default:
            if (picture.pictured.value) {
                return undefined;
            }
            // Out of sight the computer is told to stop sending (useDeviceScreen), so no picture comes: say that, not
            // that it is still connecting.
            return onScreen.value ? t(`sandbox.deviceScreen.connectingTo`, { name }) : t(`sandbox.deviceScreen.pausedHidden`, { name });
    }
});
const waiting = computed(() => message.value !== undefined && status.value.kind !== `failed`);
const messageLine = useLineWithElapsed(message, useBusySince(() => waiting.value));

// Full screen's own line, said for a few seconds as it starts: where the keys go, and the way out.
const fullscreenNote = ref(false);
let noteTimer: number | undefined;
watch(lock.fullscreen, (on) => {
    fullscreenNote.value = on;
    window.clearTimeout(noteTimer);
    noteTimer = on ? window.setTimeout(() => (fullscreenNote.value = false), 4000) : undefined;
    input.focus();
});
const soundLabel = computed(() => (picture.sound.muted.value ? t(`browsers.media.unmute`) : t(`browsers.media.mute`)));

// The browser's popup blocker refused the window: said for a few seconds where full screen's line goes, the screen
// staying where it is.
const blocked = ref(false);
let blockedTimer: number | undefined;
const toWindow = (): void => {
    if (moves?.window?.() === false) {
        blocked.value = true;
        window.clearTimeout(blockedTimer);
        blockedTimer = window.setTimeout(() => (blocked.value = false), 6000);
    }
};
onScopeDispose(() => {
    window.clearTimeout(noteTimer);
    window.clearTimeout(blockedTimer);
});
// The toolbar in full screen: hidden until the pointer reaches the top edge.
const toolbarShown = ref(false);

// What the folded toolbar keeps behind its ⋯ besides the monitor and the chords: the presses it no longer draws.
const moreActions = computed(() => [
    ...(picture.hello.value?.audio !== undefined
        ? [{ id: `sound`, label: soundLabel.value, icon: picture.sound.muted.value ? (`volume-off` as const) : (`volume-up` as const), run: () => picture.sound.toggleMute() }]
        : []),
    ...(!mobile.value && !screen.readOnly.value
        ? [{ id: `lock`, label: t(`sandbox.deviceScreen.lockPointer`), icon: `unlock` as const, disabled: !driving.value, run: () => lock.lockPointer() }]
        : []),
    ...(moves?.window && !mobile.value ? [{ id: `window`, label: t(`sandbox.deviceScreen.newWindow`), icon: `external-link` as const, run: toWindow }] : []),
]);
</script>

<template>
    <!-- Black in full screen: there Chromium on Windows may hand the video to a hardware overlay that paints the bars
         around it black, and fall back to painting the page whenever something is drawn over the picture (the cursor,
         a click), so bars of the theme's own ground flickered between the two. -->
    <div ref="rootEl" class="relative flex h-full min-h-0 flex-col" :class="lock.fullscreen.value ? 'bg-black' : 'bg-terminal'">
        <!-- In full screen the toolbar waits behind the top edge; a pointer reaching it brings it down. -->
        <div v-if="lock.fullscreen.value" class="absolute inset-x-0 top-0 z-20 h-1.5" @pointerenter="toolbarShown = true" />
        <!-- `.view-header`, so the desktop app's window buttons take their corner from this bar when it reaches it, and its
             ground and line are every column top's, which matters here: the screen under it is another machine's. In a tab
             of the side panel it is part of that panel's bar instead. -->
        <Teleport defer :to="seat ?? `body`" :disabled="!hoisted">
            <header
                class="flex shrink-0 items-center gap-2"
                :class="[
                    hoisted ? 'min-w-0' : 'view-header view-header-wrap z-20 min-h-10 px-2 py-1',
                    lock.fullscreen.value ? ['absolute inset-x-0 top-0 shadow-lg transition-transform', toolbarShown ? '' : '-translate-y-full'] : '',
                ]"
                @pointerleave="toolbarShown = false"
            >
                <RouterLink v-if="back" :to="back" :class="ui.textButton({ size: `xs` }, `inline-flex shrink-0 items-center`)">
                    <Icon name="chevron-right" class="rotate-180 text-2xs" aria-hidden="true" />
                    <span class="max-w-32 truncate">{{ name }}</span>
                </RouterLink>
                <!-- A window of its own has nothing around it to say whose screen it is; beside, the tab says so. -->
                <span v-else-if="place === 'window'" class="max-w-40 shrink-0 truncate pl-1 text-xs font-medium text-content">{{ name }}</span>
                <Picker
                    v-if="monitors.length > 1 && !folded"
                    :model-value="shown?.id"
                    :options="monitorOptions"
                    variant="ghost"
                    class="min-w-0"
                    :aria-label="t(`sandbox.deviceScreen.monitor`)"
                    :header="t(`sandbox.deviceScreen.monitor`)"
                    @update:model-value="(id: string | undefined) => (monitor = id)"
                />
                <!-- One monitor is no choice; beside its tab, which names the computer, its name is one word too many. -->
                <span v-else-if="shown && !hoisted" class="min-w-0 truncate text-xs text-muted">{{ shown.name }}</span>
                <ConnectionBadge :picture="picture" :status="status" :compact="narrow" :bare="bare" />
                <StatusBadge
                    v-if="screen.readOnly.value"
                    variant="neutral"
                    icon="eye"
                    size="xs"
                    class="shrink-0"
                    v-tooltip.bottom="{ title: t(`sandbox.deviceScreen.watchingTitle`), note: t(`sandbox.deviceScreen.watchingNote`) }"
                >
                    <span :class="bare ? `sr-only` : ``">{{ t(`sandbox.deviceScreen.watching`) }}</span>
                </StatusBadge>

                <div class="ml-auto flex shrink-0 items-center gap-1">
                    <SegmentedControl v-if="scaled" v-model="scale" :options="scales" size="xs" />
                    <button
                        v-if="!screen.readOnly.value"
                        type="button"
                        :class="ui.chip({ on: viewOnly }, `shrink-0 font-medium`, !viewOnly && `text-content`)"
                        :aria-pressed="viewOnly"
                        :aria-label="narrow ? t(`sandbox.deviceScreen.viewOnly`) : undefined"
                        v-tooltip.bottom="{ title: t(`sandbox.deviceScreen.viewOnly`), note: t(`sandbox.deviceScreen.viewOnlyNote`) }"
                        @click="viewOnly = !viewOnly"
                    >
                        <Icon name="eye" class="text-2xs" aria-hidden="true" />
                        <span v-if="!narrow">{{ t(`sandbox.deviceScreen.viewOnly`) }}</span>
                    </button>
                    <SendKeysMenu v-if="!screen.readOnly.value && !folded" :disabled="!driving" @send="input.sendChord" />
                    <!-- The computer's sound, where it sends any: on until muted (mediaSound.ts). -->
                    <button
                        v-if="picture.hello.value?.audio && !folded"
                        type="button"
                        :class="ui.iconButton({ size: `md`, round: !hoisted })"
                        :aria-pressed="picture.sound.muted.value"
                        :aria-label="soundLabel"
                        v-tooltip.bottom="soundLabel"
                        @click="picture.sound.toggleMute()"
                    >
                        <Icon :name="picture.sound.muted.value ? `volume-off` : `volume-up`" class="text-xs" />
                    </button>
                    <button
                        v-if="!mobile && !screen.readOnly.value && !folded"
                        type="button"
                        :class="ui.iconButton({ on: lock.pointerLocked.value, size: `md`, round: !hoisted })"
                        :disabled="!driving"
                        :aria-pressed="lock.pointerLocked.value"
                        :aria-label="t(`sandbox.deviceScreen.lockPointer`)"
                        v-tooltip.bottom="{ title: t(`sandbox.deviceScreen.lockPointer`), note: t(`sandbox.deviceScreen.lockPointerNote`) }"
                        @click="lock.pointerLocked.value ? lock.unlockPointer() : lock.lockPointer()"
                    >
                        <Icon :name="lock.pointerLocked.value ? `lock` : `unlock`" class="text-xs" />
                    </button>
                    <!-- Where else it can be drawn, beside full screen: in a tab beside any section, in a window of its own, and
                         from that window back into the app's. -->
                    <button
                        v-if="moves?.beside && !mobile"
                        type="button"
                        :class="ui.iconButton({ size: `md`, round: !hoisted })"
                        :aria-label="t(`sandbox.deviceScreen.openBeside`)"
                        v-tooltip.bottom="{ title: t(`sandbox.deviceScreen.openBeside`), note: t(`sandbox.deviceScreen.openBesideNote`) }"
                        @click="moves?.beside?.()"
                    >
                        <Icon name="layout-right" class="text-xs" />
                    </button>
                    <button
                        v-if="moves?.window && !mobile && !folded"
                        type="button"
                        :class="ui.iconButton({ size: `md`, round: !hoisted })"
                        :aria-label="t(`sandbox.deviceScreen.newWindow`)"
                        v-tooltip.bottom="{ title: t(`sandbox.deviceScreen.newWindow`), note: t(`sandbox.deviceScreen.newWindowNote`) }"
                        @click="toWindow"
                    >
                        <Icon name="external-link" class="text-xs" />
                    </button>
                    <button
                        v-if="moves?.home"
                        type="button"
                        :class="ui.iconButton({ size: `md`, round: !hoisted })"
                        :aria-label="t(`sandbox.deviceScreen.bringBack`)"
                        v-tooltip.bottom="{ title: t(`sandbox.deviceScreen.bringBack`), note: t(`sandbox.deviceScreen.bringBackNote`) }"
                        @click="moves?.home?.()"
                    >
                        <Icon name="sign-in" class="text-xs" />
                    </button>
                    <ScreenMore
                        v-if="folded && (moreMonitors.length > 0 || !screen.readOnly.value || moreActions.length > 0)"
                        :monitors="moreMonitors"
                        :monitor="shown?.id"
                        :keys="screen.readOnly.value ? undefined : { disabled: !driving }"
                        :actions="moreActions"
                        @monitor="(id) => (monitor = id)"
                        @send="input.sendChord"
                    />
                    <button
                        v-if="lock.canFullscreen"
                        type="button"
                        :class="ui.iconButton({ size: `md`, round: !hoisted })"
                        :aria-label="lock.fullscreen.value ? t(`sandbox.deviceScreen.exitFullscreen`) : t(`sandbox.deviceScreen.fullscreen`)"
                        v-tooltip.bottom="{ title: lock.fullscreen.value ? t(`sandbox.deviceScreen.exitFullscreen`) : t(`sandbox.deviceScreen.fullscreen`) }"
                        @click="lock.fullscreen.value ? lock.exit() : void lock.enter()"
                    >
                        <Icon :name="lock.fullscreen.value ? `compress` : `expand`" class="text-xs" />
                    </button>
                </div>
            </header>
        </Teleport>

        <div
            ref="stageEl"
            tabindex="0"
            data-quiet-focus
            :aria-label="t(`sandbox.deviceScreen.stageLabel`, { name })"
            class="relative min-h-0 flex-1 select-none outline-none"
            :class="[scale === 'actual' ? 'overflow-auto' : 'overflow-hidden', driving ? 'touch-none' : '']"
            v-on="input.stageListeners"
            @focus="input.focus()"
        >
            <div ref="zoomEl" class="absolute left-0 top-0" :class="scrollBox ? '' : 'h-full w-full'" :style="[scrollBox, input.zoom.value]">
                <canvas ref="canvasEl" class="absolute" :class="picture.tracked.value ? 'invisible' : ''" :style="[canvasBox, snapStyle, { cursor }]" />
                <video
                    v-show="picture.tracked.value"
                    ref="videoEl"
                    class="absolute"
                    :style="[canvasBox, snapStyle, { cursor }]"
                    muted
                    autoplay
                    playsinline
                    disablepictureinpicture
                    :aria-label="t(`sandbox.deviceScreen.stageLabel`, { name })"
                />
                <canvas v-show="picture.tracked.value" ref="overlayEl" aria-hidden="true" class="pointer-events-none absolute" :style="[canvasBox, snapStyle]" />
            </div>
            <!-- Typing, an input method, a paste and a phone's keyboard land here and go to the computer (screenInput.ts). -->
            <!-- allow(inputs): never seen, a field only so the person's browser has somewhere to type; the design system's fields are for what a reader sees -->
            <textarea
                :ref="input.bindSink"
                tabindex="-1"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                :inputmode="input.touchSeen.value && !input.softKeyboard.value ? 'none' : undefined"
                :aria-label="t(`sandbox.deviceScreen.keyboardField`)"
                class="pointer-events-none absolute z-0 h-px w-px resize-none overflow-hidden opacity-0"
                :style="input.sinkAt.value"
                v-on="input.sinkListeners"
            />
            <div
                v-if="input.trackpadDot.value"
                class="pointer-events-none absolute z-[2] h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-black/60 shadow"
                :style="input.trackpadDot.value"
            />
            <div v-if="sprite && !lockedDot" class="pointer-events-none absolute z-[2]" :style="{ left: `${sprite.left}px`, top: `${sprite.top}px` }">
                <img
                    v-if="sprite.image"
                    :src="sprite.image.url"
                    alt=""
                    class="max-w-none"
                    :style="{ width: `${sprite.image.width}px`, transform: `translate(${-sprite.image.hotX}px, ${-sprite.image.hotY}px)` }"
                />
                <svg v-else width="12" height="19" viewBox="0 0 12 19" aria-hidden="true" class="drop-shadow">
                    <path d="M0.5 0.5 L0.5 16 L4.5 12.2 L7.2 18.2 L9.4 17.2 L6.8 11.4 L11.5 11.4 Z" fill="black" stroke="white" stroke-width="1" />
                </svg>
            </div>
            <div
                v-if="lockedDot"
                class="pointer-events-none absolute z-[2] h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-black/70"
                :style="lockedDot"
            />

            <div v-if="message" class="pointer-events-none absolute inset-0 flex items-center justify-center px-4">
                <div class="pointer-events-auto flex max-w-md flex-col items-center gap-2 rounded-md bg-card px-3 py-2 text-center">
                    <span class="text-xs" :class="status.kind === 'failed' ? 'text-content' : 'text-muted'">{{ messageLine }}</span>
                    <Button v-if="status.kind === 'failed'" size="small" tier="accent" :label="t(`sandbox.deviceScreen.tryAgain`)" @click="screen.reopen()" />
                    <Button
                        v-else-if="status.kind === 'reconnecting'"
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.deviceScreen.reconnectNow`)"
                        @click="screen.reopen()"
                    />
                </div>
            </div>

            <!-- Where the keys go now, and the way out, as full screen starts; or why no window opened. -->
            <div v-if="fullscreenNote || blocked" class="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center px-4">
                <span class="rounded-md bg-card/90 px-3 py-1.5 text-xs text-content shadow-lg">
                    <template v-if="fullscreenNote">{{
                        lock.keysCaptured.value ? t(`sandbox.deviceScreen.keysCaptured`, { name }) : t(`sandbox.deviceScreen.keysNotCaptured`)
                    }}</template>
                    <template v-else>{{ t(`sandbox.deviceScreen.windowBlocked`) }}</template>
                </span>
            </div>

            <!-- A finger's two modes and its keyboard, once a finger has touched the picture. -->
            <div v-if="input.touchSeen.value && driving" class="absolute bottom-3 right-3 z-[2] flex gap-2">
                <Button
                    size="small"
                    :tier="input.softKeyboard.value ? 'accent' : 'boring'"
                    :aria-pressed="input.softKeyboard.value"
                    :label="t(`sandbox.deviceScreen.keyboard`)"
                    @click="input.toggleKeyboard"
                />
                <Button
                    size="small"
                    :tier="input.trackpad.value ? 'accent' : 'boring'"
                    :aria-pressed="input.trackpad.value"
                    :label="t(`sandbox.deviceScreen.trackpad`)"
                    @click="input.setTrackpad(!input.trackpad.value)"
                />
            </div>
        </div>
    </div>
</template>
