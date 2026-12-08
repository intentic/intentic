<!-- INTENTIC OS'S DOCK (osDock.ts): one of the reader's sandboxes, dragged there from the bar, kept at hand at the bottom
     middle of the screen under every Space, as a Mac's dock is (2026-12-08, the owner). It floats over the wallpaper; over
     a page the shell gives it a strip of the frame's own material at the screen's foot, so it never covers what the page
     ends with (shell/ShellDesktop.vue `.shell-os-docked`).
     Its sandbox's mark comes first, with what waits there and whether it is awake as the bar draws them, and a press on
     it goes into the sandbox. After it, by where the sandbox runs:
     - on this computer, its apps, each started where the reader is. Before its owner has let it open windows here they
       are dimmed, and a press on one, or on the setup's mark beside them, opens the setup instead: what makes them feel
       like this computer's own, and the way to the switches (This computer's Sandbox windows card). It opens by itself
       once, as the sandbox is docked.
     - anywhere else, or someone else's, its agents: the dock is a way into it from wherever the reader is.
     With nothing docked it is drawn on the wallpaper only, empty, saying what it is for; while a sandbox is carried from
     the bar it is drawn everywhere, lit once letting go would dock it. Its mark's menu takes it off the dock. -->
<script setup lang="ts">
import type { TooltipValue } from "@intentic/ui";
import { AnchoredOverlay, Button, ContextMenu, SandboxLogo } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref, watch } from "vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { presenceOf } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "../../components/rail/SandboxPresenceDot.vue";
import { useOsHome } from "../../features/home/osDesktop";
import { useSandboxAttention } from "../../features/sandbox/overview/sandboxAttention";
import { justDocked, undockSandbox } from "../../models/home/dockedSandbox";
import { switchableSandboxes } from "../../models/sandbox/live/roster";
import { useHomeAttention } from "../../models/home/useHomeAttention";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import { useNotifications } from "../../workbench/notifications/notifications";
import { dockCarry, useDockLanding, useOsDock } from "./osDock";
import type { LauncherApp } from "./osLauncher";
import { openSandboxSpace, openThisComputerSpace } from "./osShell";

const t = useT();
const sandbox = useSandbox();
const { report } = useNotifications();
const dock = useOsDock();
const { box, place, apps, drawing, asking, starting } = dock;

const osHome = useOsHome();
const onWallpaper = computed(() => osHome.value !== undefined);
// The sandbox whose Space is on screen, none on the desktop: where a start lands in an app that does not keep it here.
const current = computed(() => (osHome.value === `desktop` ? undefined : sandbox.activeSandboxId.value));

const carried = computed(() => {
    const carry = dockCarry.value;
    return carry === undefined ? undefined : switchableSandboxes(sandbox.sandboxes.value).find((entry) => entry.id === carry.id);
});
const over = computed(() => dockCarry.value?.over === true);
const anySandbox = computed(() => switchableSandboxes(sandbox.sandboxes.value).length > 0);
const shown = computed(() => carried.value !== undefined || box.value !== undefined || (onWallpaper.value && anySandbox.value));

const surface = ref<HTMLElement | null>(null);
useDockLanding(() => surface.value);

// What waits there and whether it is awake, as the bar reads every sandbox (the same store, at its pace), and the open
// sandbox's own count as its tile in the bar wears it.
const readings = useHomeAttention({ everyMs: 45_000 });
const own = useSandboxAttention().badge;
const presence = computed(() => (box.value === undefined ? undefined : presenceOf(box.value, readings.value.get(box.value.id))));
const badge = computed(() => {
    if (box.value === undefined) {
        return undefined;
    }
    if (box.value.id === sandbox.activeSandboxId.value) {
        return own.value;
    }
    const count = readings.value.get(box.value.id)?.needsYou ?? 0;
    return count > 0 ? { count } : undefined;
});

// Where it runs, which decides what the dock offers beside it.
const whereNote = computed(() => (place.value === undefined ? undefined : t(`shell.os.dock.where.${place.value}`)));
const markTip = computed<TooltipValue | undefined>(() =>
    box.value === undefined || whereNote.value === undefined ? undefined : { title: box.value.name, note: whereNote.value },
);
const emptyWords = computed(() => {
    if (carried.value !== undefined) {
        return over.value ? t(`shell.os.dock.letGo`, { name: carried.value.name }) : t(`shell.os.dock.dropHere`, { name: carried.value.name });
    }
    return t(`shell.os.dock.empty`);
});

/* THE SETUP, for a sandbox on this computer: what makes its apps feel like this computer's own. */
const setupOpen = ref(false);
const setUp = (): void => {
    setupOpen.value = false;
    openThisComputerSpace(`screen`);
};
// Offered once as a sandbox is docked, once the dock knows it runs here.
watch(
    [justDocked, place],
    ([id, where]) => {
        if (id === undefined || id !== box.value?.id || where === undefined || where === `finding`) {
            return;
        }
        justDocked.value = undefined;
        setupOpen.value = where === `here`;
    },
    { immediate: true },
);

const startApp = async (entry: LauncherApp): Promise<void> => {
    if (drawing.value === false) {
        setupOpen.value = true;
        return;
    }
    if (!(await dock.start(entry, current.value)) && dock.failure.value !== undefined) {
        report({ tone: `problem`, title: t(`shell.os.dock.startFailed`, { app: entry.app.name }), detail: dock.failure.value });
    }
};
const appTip = (entry: LauncherApp): TooltipValue => ({
    title: entry.app.name,
    note: [entry.app.note, entry.app.drivable ? t(`shell.os.appDrivable`) : undefined, drawing.value === false ? t(`shell.os.dock.notYet`) : undefined]
        .filter((part) => part !== undefined && part !== null)
        .join(` · `),
});

const enter = (): void => {
    if (box.value !== undefined) {
        openSandboxSpace(box.value.id);
    }
};
const agents = (): void => {
    if (box.value !== undefined) {
        openSandboxSpace(box.value.id, `agents`);
    }
};

const menu = ref<{ show: (event: Event) => void }>();
const menuItems = computed<MenuItem[]>(() => [
    { label: t(`ui.action.open`), command: enter },
    ...(place.value === `here` ? [{ label: t(`shell.os.dock.setUp`), command: () => (setupOpen.value = true) }] : []),
    { separator: true },
    { label: t(`shell.os.dock.remove`), command: undockSandbox },
]);
</script>

<template>
    <div v-if="shown" class="os-dock-anchor pointer-events-none fixed inset-x-0 z-30 flex justify-center">
        <div
            ref="surface"
            class="os-dock pointer-events-auto flex max-w-[calc(100vw-2rem)] items-center rounded-2xl bg-card shadow-xl ring-1 transition-[box-shadow,background-color]"
            :class="[box === undefined ? `border border-dashed border-line-strong` : undefined, over ? `ring-2 ring-primary-500` : box === undefined ? `ring-transparent` : `ring-line`]"
            role="toolbar"
            :aria-label="box === undefined ? t(`shell.os.dock.label`) : t(`shell.os.dock.labelOf`, { name: box.name })"
            data-os-dock
            @pointerenter="dock.askAgain"
        >
            <template v-if="box">
                <!-- Its sandbox: a press goes into it; its menu takes it off the dock. -->
                <button
                    type="button"
                    class="os-dock-tile group relative flex shrink-0 items-center justify-center rounded-xl transition-transform hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-primary-500"
                    :aria-label="whereNote === undefined ? box.name : `${box.name} · ${whereNote}`"
                    v-tooltip.top="dockCarry === undefined && markTip"
                    data-os-dock-sandbox
                    @click="enter"
                    @contextmenu.prevent="menu?.show($event)"
                    @keydown.shift.f10.prevent="menu?.show($event)"
                >
                    <span class="os-dock-icon flex items-center justify-center overflow-hidden rounded-lg">
                        <SandboxLogo :image="box.image ?? null" :name="box.name" class="rounded-lg" />
                    </span>
                    <ViewBadgeChip
                        :badge="badge"
                        class="icon-rail-mark pointer-events-none absolute right-0 top-0"
                        aria-hidden="true"
                    />
                    <SandboxPresenceDot :presence="presence" class="os-dock-presence" />
                </button>
                <span class="mx-1 h-7 w-px shrink-0 bg-line" aria-hidden="true"></span>
                <!-- On this computer: its apps, started where the reader is. -->
                <div v-if="place === `here`" class="scrollbar-none flex min-w-0 items-center overflow-x-auto">
                    <button
                        v-for="entry in apps"
                        :key="entry.key"
                        type="button"
                        class="os-dock-tile relative flex shrink-0 items-center justify-center rounded-xl transition-transform enabled:hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-primary-500"
                        :aria-label="entry.app.name"
                        :aria-busy="starting === entry.key ? `true` : undefined"
                        :disabled="starting !== undefined"
                        v-tooltip.top="appTip(entry)"
                        data-os-dock-app
                        @click="startApp(entry)"
                    >
                        <img v-if="entry.app.icon !== null" :src="entry.app.icon" alt="" class="os-dock-icon object-contain" :class="{ 'opacity-45': drawing === false }" />
                        <span
                            v-else
                            class="os-dock-icon flex items-center justify-center rounded-lg bg-overlay text-base font-semibold text-muted"
                            :class="{ 'opacity-45': drawing === false }"
                            >{{ entry.app.name.charAt(0).toUpperCase() }}</span
                        >
                        <Icon v-if="starting === entry.key" name="spinner" spin class="absolute inset-0 m-auto text-base" aria-hidden="true" />
                    </button>
                    <span v-if="apps.length === 0" class="flex items-center gap-2 px-2 text-xs whitespace-nowrap text-muted">
                        <Icon v-if="asking" name="spinner" spin aria-hidden="true" />
                        {{ asking ? t(`shell.os.dock.asking`) : t(`shell.os.dock.noApps`) }}
                    </span>
                </div>
                <!-- Anywhere else: a way into its agents. -->
                <button
                    v-else-if="place === `elsewhere` || place === `notYours`"
                    type="button"
                    class="os-dock-tile flex shrink-0 items-center justify-center rounded-xl text-muted transition-transform hover:-translate-y-0.5 hover:text-content focus-visible:outline-2 focus-visible:outline-primary-500"
                    :aria-label="t(`shell.os.dock.agentsOf`, { name: box.name })"
                    v-tooltip.top="t(`shell.os.dock.agentsOf`, { name: box.name })"
                    data-os-dock-agents
                    @click="agents"
                >
                    <Icon name="robot" class="text-xl" aria-hidden="true" />
                </button>
                <span v-else class="flex items-center gap-2 px-2 text-xs whitespace-nowrap text-muted">
                    <Icon name="spinner" spin aria-hidden="true" />{{ t(`shell.os.dock.where.finding`) }}
                </span>
                <!-- Before it may open windows here, the way to the setup, lit as the one step the dock asks for. -->
                <Button
                    v-if="place === `here` && drawing === false"
                    size="small"
                    tier="accent"
                    class="ms-1 me-1 shrink-0"
                    :label="t(`shell.os.dock.setUp`)"
                    :aria-expanded="setupOpen"
                    aria-haspopup="dialog"
                    data-os-dock-setup
                    @click="setupOpen = !setupOpen"
                />
            </template>
            <!-- Nothing docked yet: what the dock is for, or what letting go does while a sandbox is carried. -->
            <span v-else class="os-dock-empty flex items-center px-4 text-xs whitespace-nowrap" :class="over ? `text-content` : `text-muted`">
                {{ emptyWords }}
            </span>
        </div>
        <!-- A sandbox carried over the dock that holds another: what letting go does, above it. -->
        <span
            v-if="box && carried && carried.id !== box.id"
            class="os-dock-replace pointer-events-none absolute rounded-md bg-card px-2 py-1 text-xs shadow-md ring-1 ring-line"
            role="status"
        >
            {{ over ? t(`shell.os.dock.letGo`, { name: carried.name }) : t(`shell.os.dock.dropHere`, { name: carried.name }) }}
        </span>

        <AnchoredOverlay v-model="setupOpen" :anchor="surface ?? undefined" side="top" cross="center">
            <div v-if="box" class="flex w-88 max-w-[calc(100vw-1rem)] flex-col gap-3 p-4" role="dialog" :aria-label="t(`shell.os.dock.setupTitle`, { name: box.name })">
                <h2 class="text-sm font-semibold">{{ t(`shell.os.dock.setupTitle`, { name: box.name }) }}</h2>
                <ul class="flex flex-col gap-2.5 text-sm">
                    <li class="flex items-start gap-2.5">
                        <Icon name="check-circle" class="shrink-0 text-success" :aria-label="t(`shell.os.dock.done`)" />
                        <span>{{ t(`shell.os.dock.stepWhere`) }}</span>
                    </li>
                    <li class="flex items-start gap-2.5">
                        <Icon
                            :name="drawing === true ? `check-circle` : `circle`"
                            class="shrink-0"
                            :class="drawing === true ? `text-success` : `text-subtle`"
                            :aria-label="drawing === true ? t(`shell.os.dock.done`) : t(`shell.os.dock.toDo`)"
                        />
                        <span>{{ t(`shell.os.dock.stepDraw`) }}</span>
                    </li>
                    <li class="flex items-start gap-2.5">
                        <Icon name="circle" class="shrink-0 text-subtle" aria-hidden="true" />
                        <span class="flex flex-col gap-0.5">
                            <span>{{ t(`shell.os.dock.stepTrust`) }}</span>
                            <span class="text-xs text-muted">{{ t(`shell.os.dock.stepTrustNote`) }}</span>
                        </span>
                    </li>
                </ul>
                <p class="text-xs text-muted">{{ t(`shell.os.dock.onlyYou`) }}</p>
                <div class="flex justify-end gap-2">
                    <Button size="small" tier="quiet" :label="t(`shell.os.dock.later`)" @click="setupOpen = false" />
                    <Button size="small" tier="accent" :label="t(`shell.os.dock.openSetup`)" data-os-dock-open-setup @click="setUp" />
                </div>
            </div>
        </AnchoredOverlay>
        <ContextMenu ref="menu" :model="menuItems" :min-width="11" />
    </div>
</template>

<style scoped>
/* The dock's measures, divided out of --ui-text-scale as the bar's and the rail's are: chrome does not grow with the
   app's text size. Its height (a tile and its padding) and the gap under it make the room the shell keeps at the
   screen's foot over a page (ShellDesktop.vue `.shell-os-docked`, 4rem): change them together. */
.os-dock-anchor {
    --os-dock-tile: calc(2.75rem / var(--ui-text-scale));
    --os-dock-icon: calc(2.25rem / var(--ui-text-scale));
    --icon-rail-mark-size: calc(0.5rem / var(--ui-text-scale));
    bottom: calc(0.375rem / var(--ui-text-scale));
}

.os-dock {
    min-height: calc(var(--os-dock-tile) + 0.5rem / var(--ui-text-scale));
    padding: calc(0.25rem / var(--ui-text-scale));
}

.os-dock-tile {
    width: var(--os-dock-tile);
    height: var(--os-dock-tile);
}

.os-dock-icon {
    width: var(--os-dock-icon);
    height: var(--os-dock-icon);
}

.os-dock-empty {
    min-width: calc(16rem / var(--ui-text-scale));
    justify-content: center;
}

.os-dock-presence {
    bottom: 2px;
    right: 2px;
}

.os-dock-replace {
    bottom: calc(100% + 0.5rem);
}
</style>
