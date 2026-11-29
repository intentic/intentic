<!-- INTENTIC OS'S BAR (osShell.ts): one thin strip across the top of the screen beside the rail, with no ground of its own.
     It lies over the top of the sandbox's columns, and the open view's own surface runs up under it, the way a desktop's
     picture runs under a menu bar; every row it lies over keeps its height clear (osBand.ts). On the left the reader's
     sandboxes, one logo each, in their own order, which is the order Super+1–9 counts (the roster the app keeps is this
     order: desktopRoster.ts); the one open now is underlined, and its logo also heads the rail below. Each carries what
     waits for its reader there, and one whose machine does not answer is drawn faded, as the phone's sandbox bar does
     (rail/phone/PhoneSandboxBar.vue). A press moves the screen to that sandbox's Space, as Super+N does. In the middle the
     reader's own apps (OsPersonal.vue). On the right, quiet, what this computer is doing (an update ready, the network,
     the sound, the battery) and the clock: one press target, which opens This computer, where each of them is changed. -->
<script setup lang="ts">
import type { TooltipValue } from "@intentic/ui";
import { SandboxLogo, ui } from "@intentic/ui";
import { formatWeekdayTime } from "@intentic/ui/format";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeMount, onUnmounted, useTemplateRef } from "vue";
import { localFace } from "../../app/environments/local";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { heldLocalRoster } from "../../features/sandbox/gates/localRoster";
import { useSandboxAttention } from "../../features/sandbox/overview/sandboxAttention";
import { arrangedSandboxes } from "../../models/home/sandboxOrder";
import { useHomeAttention } from "../../models/home/useHomeAttention";
import { useRequestAddSandbox, warmAddSandbox } from "../../models/sandbox/addSandbox";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import { useOsBand } from "./osBand";
import OsPersonal from "./OsPersonal.vue";
import { openSandboxSpace, openThisComputerSpace, type OsSignWords, osSignsOf, useMinuteClock, useOsStatus } from "./osShell";

const t = useT();
const sandbox = useSandbox();
// This computer's own window (local/LocalShell.vue) reaches no sandbox's daemon: it lists the sandboxes and opens them,
// and is itself the place lit on the right.
const local = localFace() !== undefined;

const bar = useTemplateRef<HTMLElement>(`bar`);
useOsBand(bar);
// Said on the document while the bar is up, from before its first frame (styles.css `[data-os-bar]`): its height, and the
// window's own buttons put away, which do nothing on this screen (the app refuses them in kiosk mode) and would stand on
// the clock.
onBeforeMount(() => document.documentElement.setAttribute(`data-os-bar`, ``));
onUnmounted(() => document.documentElement.removeAttribute(`data-os-bar`));

interface BarBox {
    readonly id: string;
    readonly name: string;
    readonly image: string | null;
}
// Until the platform's list answers in This computer's window, the app's record of what the workspace last listed.
const boxes = computed<readonly BarBox[]>(() => {
    const recorded = heldLocalRoster.value?.sandboxes ?? [];
    if (!sandbox.listAnswered.value && recorded.length > 0) {
        return recorded.map((entry) => ({ id: entry.id, name: entry.name, image: entry.image ?? null }));
    }
    return arrangedSandboxes(sandbox.sandboxes.value).map((box) => ({ id: box.id, name: box.name, image: box.image ?? null }));
});
const current = computed(() => (local ? undefined : sandbox.activeSandboxId.value));

// The others' counts at the across-sandboxes store's ambient pace; the open one's own, as its rail's logo wears it.
const readings = local ? undefined : useHomeAttention({ everyMs: 45_000, skip: () => sandbox.activeSandboxId.value });
const own = local ? undefined : useSandboxAttention().badge;
const waitingFor = (id: string): number => readings?.value.get(id)?.needsYou ?? 0;
const badgeOf = (id: string) => (id === current.value ? own?.value : waitingFor(id) > 0 ? { count: waitingFor(id) } : undefined);
const unreachable = (id: string): boolean => readings?.value.get(id)?.unreachable === true;

const tipOf = (box: BarBox, index: number): TooltipValue => {
    const count = waitingFor(box.id);
    const parts = [
        count > 0 && box.id !== current.value ? t(`home.otherSandboxes.needing`, { count }, count) : undefined,
        index < 9 ? t(`shell.os.shortcut`, { number: index + 1 }) : undefined,
    ].filter((part) => part !== undefined);
    return parts.length === 0 ? box.name : { title: box.name, note: parts.join(` · `) };
};
const labelOf = (box: BarBox): string => {
    const count = waitingFor(box.id);
    return count > 0 ? `${box.name} · ${t(`home.otherSandboxes.needing`, { count }, count)}` : box.name;
};

const add = useRequestAddSandbox();

const status = useOsStatus();
const now = useMinuteClock();
const words = computed<OsSignWords>(() => ({
    update: t(`shell.os.update`),
    offline: t(`shell.os.offline`),
    wired: t(`shell.os.wired`),
    wifi: (name) => (name === null || name === `` ? t(`shell.os.wifiUnnamed`) : t(`shell.os.wifi`, { name })),
    muted: t(`shell.os.muted`),
    volume: (percent) => t(`shell.os.volume`, { percent }),
    battery: (percent) => t(`shell.os.battery`, { percent }),
    charging: (percent) => t(`shell.os.charging`, { percent }),
}));
const signs = computed(() => osSignsOf(status.value, words.value));
const clock = computed(() => formatWeekdayTime(now.value));
const systemTip = computed<TooltipValue>(() => ({
    title: t(`sandbox.sandboxSwitcher.thisComputer`),
    note: signs.value.map((sign) => sign.label).join(` · `) || clock.value,
}));
const systemLabel = computed(() => [t(`sandbox.sandboxSwitcher.thisComputer`), ...signs.value.map((sign) => sign.label), clock.value].join(` · `));
</script>

<template>
    <header ref="bar" class="os-bar">
        <nav class="scrollbar-none flex min-w-0 items-center gap-0.5 justify-self-start overflow-x-auto" :aria-label="t(`shared.sandboxes`)">
            <button
                v-for="(box, index) in boxes"
                :key="box.id"
                type="button"
                class="icon-rail-tile relative flex shrink-0 items-center justify-center rounded-md transition-colors hover:bg-overlay"
                :class="{ 'opacity-40 grayscale': unreachable(box.id) }"
                :aria-label="labelOf(box)"
                :aria-current="box.id === current ? `true` : undefined"
                v-tooltip.bottom="tipOf(box, index)"
                @click="openSandboxSpace(box.id)"
            >
                <span class="icon-rail-picture flex items-center justify-center overflow-hidden rounded">
                    <SandboxLogo :image="box.image" :name="box.name" />
                </span>
                <ViewBadgeChip :badge="badgeOf(box.id)" class="icon-rail-mark pointer-events-none absolute -right-0.5 -top-0.5" aria-hidden="true" />
                <!-- The open one: a short line under it, the way a tab bar marks the tab in front. -->
                <span v-if="box.id === current" class="absolute -bottom-px left-1/4 right-1/4 h-0.5 rounded-full bg-content" aria-hidden="true"></span>
            </button>
            <button
                v-if="!local"
                type="button"
                class="icon-rail-tile flex shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-overlay hover:text-content"
                :aria-label="t(`sandbox.words.addSandbox`)"
                v-tooltip.bottom="t(`sandbox.words.addSandbox`)"
                @pointerenter="warmAddSandbox"
                @focus="warmAddSandbox"
                @click="add"
            >
                <Icon name="plus" class="icon-rail-glyph" aria-hidden="true" />
            </button>
        </nav>
        <OsPersonal class="justify-self-center">
            <template #signIn><slot name="signIn"></slot></template>
        </OsPersonal>
        <!-- One press target for the whole corner: each sign is changed in This computer's cards, not here. -->
        <button
            type="button"
            :class="ui.textButton({ tone: `quiet`, flush: true }, `os-bar-system shrink-0 justify-self-end rounded-md px-1.5 hover:bg-overlay`, local && `bg-overlay`)"
            :aria-label="systemLabel"
            :aria-current="local ? `page` : undefined"
            v-tooltip.bottom="systemTip"
            @click="openThisComputerSpace"
        >
            <span class="flex items-center gap-2.5" aria-hidden="true">
                <span v-for="sign in signs" :key="sign.id" class="flex items-center gap-1" :class="{ 'text-warning': sign.warn }">
                    <Icon :name="sign.icon" class="text-sm" />
                    <span v-if="sign.text !== undefined" class="tabular-nums">{{ sign.text }}</span>
                </span>
                <time class="tabular-nums">{{ clock }}</time>
            </span>
        </button>
    </header>
</template>

<style scoped>
/* Over the columns, from the rail's edge to the screen's, in the shell's one row: placed by lines rather than an area,
   so the shell's own areas stay what they are without the bar. Three groups with the middle one centred on the screen
   whatever the outer two hold. Only what is drawn takes a press: the strip between them is the page's under it. */
.os-bar {
    grid-row: 1;
    grid-column: workspace-start / side-end;
    align-self: start;
    position: relative;
    z-index: 30;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 0.75rem;
    height: var(--os-band);
    padding-inline: 0.375rem 0.5rem;
    pointer-events: none;
    /* The rail's measures at the bar's size, so a tile, a logo, the avatar and a glyph here are the rail's own, smaller.
       Divided out of --ui-scale as the rail's are (railFrame.ts): chrome does not grow with the app's text size. */
    --icon-rail-tile-size: calc(1.625rem / var(--ui-scale));
    --icon-rail-picture-size: calc(1.125rem / var(--ui-scale));
    --icon-rail-glyph-size: calc(1rem / var(--ui-scale));
    --icon-rail-mark-size: calc(0.5rem / var(--ui-scale));
    /* What a badge's ring is cut from: the canvas, the ground most of what lies under the bar is closest to. */
    --ui-tile-ground: var(--color-canvas);
}

.os-bar > * {
    pointer-events: auto;
}

.os-bar-system {
    height: var(--icon-rail-tile-size);
}

/* On a wallpaper the clock and signs stand on the picture: the halo the board's own words wear there (skins/wallpapers.css).
   Only theirs. A count badge is its own plate, and the 10px glow on the whole bar smeared its 8px digits; nothing that
   draws its own ground (badges, menus) takes it, as a card on the board does not.
   Written without `:global()`: in a scoped block `:global([data-wallpaper]) .os-bar` compiles to a bare `[data-wallpaper]`
   (Vue drops what follows it), which put the halo on <html> and so on every word of the app, the rail's badges included.
   The scope id lands on the last compound only, so the ancestor attribute matches <html> as written. */
[data-wallpaper] .os-bar-system {
    text-shadow: var(--wallpaper-ink-shadow);
}
</style>
