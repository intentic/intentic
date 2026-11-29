<!-- INTENTIC OS'S SYSTEM BAR (osShell.ts), drawn by the page across the top of the screen beside the rail. On the left the
     reader's sandboxes, one logo each, in their own order, which is the order Super+1–9 counts (the roster the app keeps
     is this order: desktopRoster.ts); the one open now is underlined, and its logo also heads the rail below. Each carries
     what waits for its reader there, and one whose machine does not answer is drawn faded, as the phone's sandbox bar
     does (rail/phone/PhoneSandboxBar.vue). A press moves the screen to that sandbox's Space, as Super+N does. On the
     right, quiet, what this computer is doing (an update ready, the network, the sound, the battery) and the clock: one
     press target, which opens This computer, where each of them is changed. -->
<script setup lang="ts">
import type { TooltipValue } from "@intentic/ui";
import { SandboxLogo, ui } from "@intentic/ui";
import { formatWeekdayTime } from "@intentic/ui/format";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { localFace } from "../../app/environments/local";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { heldLocalRoster } from "../../features/sandbox/gates/localRoster";
import { useSandboxAttention } from "../../features/sandbox/overview/sandboxAttention";
import { arrangedSandboxes } from "../../models/home/sandboxOrder";
import { useHomeAttention } from "../../models/home/useHomeAttention";
import { useRequestAddSandbox, warmAddSandbox } from "../../models/sandbox/addSandbox";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import { openSandboxSpace, openThisComputerSpace, type OsSignWords, osSignsOf, useMinuteClock, useOsStatus } from "./osShell";

const t = useT();
const sandbox = useSandbox();
// This computer's own window (local/LocalShell.vue) reaches no sandbox's daemon: it lists the sandboxes and opens them,
// and is itself the place lit on the right.
const local = localFace() !== undefined;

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
    <!-- Padded as the rail's head is, so these logos stand in one row with the open sandbox's logo atop the rail. -->
    <header
        class="flex min-w-0 items-center gap-2 pl-2 pr-3"
        style="grid-area: bar; padding-top: var(--icon-rail-padding); padding-bottom: var(--icon-rail-gap)"
    >
        <nav class="scrollbar-none flex min-w-0 items-center gap-1 overflow-x-auto" :aria-label="t(`shared.sandboxes`)">
            <button
                v-for="(box, index) in boxes"
                :key="box.id"
                type="button"
                class="icon-rail-tile relative flex shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-overlay"
                :class="{ 'opacity-40 grayscale': unreachable(box.id) }"
                :aria-label="labelOf(box)"
                :aria-current="box.id === current ? `true` : undefined"
                v-tooltip.bottom="tipOf(box, index)"
                @click="openSandboxSpace(box.id)"
            >
                <span class="icon-rail-picture flex items-center justify-center overflow-hidden rounded-lg">
                    <SandboxLogo :image="box.image" :name="box.name" />
                </span>
                <ViewBadgeChip :badge="badgeOf(box.id)" class="icon-rail-mark pointer-events-none absolute right-0 top-0" aria-hidden="true" />
                <!-- The open one: a short line under it, the way a tab bar marks the tab in front. -->
                <span v-if="box.id === current" class="absolute bottom-0 left-1/3 right-1/3 h-0.5 rounded-full bg-content" aria-hidden="true"></span>
            </button>
            <button
                v-if="!local"
                type="button"
                class="icon-rail-tile flex shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-overlay hover:text-content"
                :aria-label="t(`sandbox.words.addSandbox`)"
                v-tooltip.bottom="t(`sandbox.words.addSandbox`)"
                @pointerenter="warmAddSandbox"
                @focus="warmAddSandbox"
                @click="add"
            >
                <Icon name="plus" class="icon-rail-glyph" aria-hidden="true" />
            </button>
        </nav>
        <span class="flex-1"></span>
        <!-- One press target for the whole corner: each sign is changed in This computer's cards, not here. -->
        <button
            type="button"
            :class="ui.textButton({ tone: `quiet`, flush: true }, `h-8 shrink-0 gap-3 rounded-lg px-2 hover:bg-overlay`, local && `bg-overlay text-content`)"
            :aria-label="systemLabel"
            :aria-current="local ? `page` : undefined"
            v-tooltip.bottom="systemTip"
            @click="openThisComputerSpace"
        >
            <span v-for="sign in signs" :key="sign.id" class="flex items-center gap-1" :class="{ 'text-warning': sign.warn }" aria-hidden="true">
                <Icon :name="sign.icon" class="text-sm" />
                <span v-if="sign.text !== undefined" class="tabular-nums">{{ sign.text }}</span>
            </span>
            <time class="tabular-nums" aria-hidden="true">{{ clock }}</time>
        </button>
    </header>
</template>
