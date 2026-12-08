<!-- INTENTIC OS'S PINNED APPS (osDock.ts): one of the reader's sandboxes, dragged along the bar from the places on its left
     to its right end, kept at hand there under every Space, the way a sandbox's programs are pinned to a taskbar
     (2026-12-08, the owner). It is drawn in the bar itself, before this computer's signs (OsBar.vue), so it takes no room
     from the page and covers nothing: the rail keeps the screen's whole height, and nothing stands over a page's foot,
     where the chat's composer is. A dock floating at the screen's foot was the first try, the same day, and went: over a
     page it either covered the composer or took a strip across the whole width (the owner: "I don't like how this dock
     takes entire width on the bottom").
     The sandbox's own mark is not repeated here: its tile on the left says what waits there and whether it is awake. By
     where it runs:
     - on this computer, its apps, each started where the reader is. Before its owner has let it open windows here they
       are dimmed, and a press on one, or on the setup's press after them, opens the setup instead: what makes them feel
       like this computer's own, and the way to the switches (This computer's Sandbox windows card). It opens by itself
       once, as the sandbox is pinned.
     - anywhere else, or someone else's, its name and logo as one press into its agents: a way into it from wherever the
       reader is.
     With nothing pinned nothing is drawn, until a sandbox is carried along the bar: then a slot here says what letting go
     does, lit once it would. Any of its presses' menus unpins it.
     It also opens the web links the app hands this page in its sandbox's browser (osLinks.ts). -->
<script setup lang="ts">
import type { TooltipValue } from "@intentic/ui";
import { AnchoredOverlay, Button, ContextMenu, SandboxLogo, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref, watch } from "vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useOsHome } from "../../features/home/osDesktop";
import { justDocked, undockSandbox } from "../../models/home/dockedSandbox";
import { switchableSandboxes } from "../../models/sandbox/live/roster";
import { useNotifications } from "../../workbench/notifications/notifications";
import { dockCarry, useDockLanding, useOsDock } from "./osDock";
import type { LauncherApp } from "./osLauncher";
import { useOsLinks } from "./osLinks";
import { openSandboxSpace, openThisComputerSpace } from "./osShell";

const t = useT();
const sandbox = useSandbox();
const { report } = useNotifications();
const dock = useOsDock();
const { box, place, apps, drawing, asking, starting } = dock;
// A web link opened anywhere on the screen: a new tab in this sandbox's browser, else the app's link card.
useOsLinks(dock, report);

const osHome = useOsHome();
// The sandbox whose Space is on screen, none on the desktop: where a start lands in an app that does not keep it here.
const current = computed(() => (osHome.value === `desktop` ? undefined : sandbox.activeSandboxId.value));

const carried = computed(() => {
    const carry = dockCarry.value;
    return carry === undefined ? undefined : switchableSandboxes(sandbox.sandboxes.value).find((entry) => entry.id === carry.id);
});
const over = computed(() => dockCarry.value?.over === true);
const shown = computed(() => carried.value !== undefined || box.value !== undefined);
// What letting go does, while a sandbox other than the pinned one is carried.
const carryWords = computed(() => {
    if (carried.value === undefined || carried.value.id === box.value?.id) {
        return undefined;
    }
    return over.value ? t(`shell.os.dock.letGo`, { name: carried.value.name }) : t(`shell.os.dock.dropHere`, { name: carried.value.name });
});

const surface = ref<HTMLElement | null>(null);
useDockLanding(() => surface.value);

/* THE SETUP, for a sandbox on this computer: what makes its apps feel like this computer's own. */
const setupOpen = ref(false);
const setUp = (): void => {
    setupOpen.value = false;
    openThisComputerSpace(`screen`);
};
// Offered once as a sandbox is pinned, once it is known to run here.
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
    note: [box.value?.name, entry.app.drivable ? t(`shell.os.appDrivable`) : undefined, drawing.value === false ? t(`shell.os.dock.notYet`) : undefined]
        .filter((part) => part !== undefined)
        .join(` · `),
});

const agents = (): void => {
    if (box.value !== undefined) {
        openSandboxSpace(box.value.id, `agents`);
    }
};
const agentsTip = computed<TooltipValue | undefined>(() =>
    box.value === undefined || (place.value !== `elsewhere` && place.value !== `notYours`)
        ? undefined
        : { title: t(`shell.os.dock.agentsOf`, { name: box.value.name }), note: t(`shell.os.dock.where.${place.value}`) },
);

const menu = ref<{ show: (event: Event) => void }>();
const menuItems = computed<MenuItem[]>(() => [
    ...(place.value === `here` ? [{ label: t(`shell.os.dock.setUp`), command: () => (setupOpen.value = true) }] : []),
    { label: t(`shell.os.dock.remove`), command: undockSandbox },
]);
const openMenu = (event: Event): void => {
    event.preventDefault();
    menu.value?.show(event);
};
</script>

<template>
    <div
        v-if="shown"
        ref="surface"
        class="os-dock relative flex min-w-0 items-center gap-0.5 self-stretch rounded-md px-0.5 transition-[box-shadow,background-color]"
        :class="[
            box === undefined || carryWords !== undefined ? `border border-dashed` : undefined,
            over ? `border-primary-500 bg-primary-500/10` : `border-line-strong`,
        ]"
        role="toolbar"
        :aria-label="box === undefined ? t(`shell.os.dock.label`) : t(`shell.os.dock.labelOf`, { name: box.name })"
        data-os-dock
        @pointerenter="dock.askAgain"
    >
        <template v-if="box">
            <!-- On this computer: its apps, started where the reader is. -->
            <div v-if="place === `here`" class="scrollbar-none flex min-w-0 items-center gap-0.5 self-stretch overflow-x-auto">
                <button
                    v-for="entry in apps"
                    :key="entry.key"
                    type="button"
                    class="os-dock-tile relative flex shrink-0 items-center justify-center rounded-md transition-colors enabled:hover:bg-overlay focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
                    :aria-label="entry.app.name"
                    :aria-busy="starting === entry.key ? `true` : undefined"
                    :disabled="starting !== undefined"
                    v-tooltip.bottom="dockCarry === undefined && appTip(entry)"
                    data-os-dock-app
                    @click="startApp(entry)"
                    @contextmenu="openMenu"
                    @keydown.shift.f10="openMenu"
                >
                    <img v-if="entry.app.icon !== null" :src="entry.app.icon" alt="" class="os-dock-icon object-contain" :class="{ 'opacity-45': drawing === false }" />
                    <span
                        v-else
                        class="os-dock-icon flex items-center justify-center rounded bg-overlay text-2xs font-semibold text-muted"
                        :class="{ 'opacity-45': drawing === false }"
                        >{{ entry.app.name.charAt(0).toUpperCase() }}</span
                    >
                    <Icon v-if="starting === entry.key" name="spinner" spin class="absolute inset-0 m-auto text-sm" aria-hidden="true" />
                </button>
                <span v-if="apps.length === 0" class="flex items-center gap-1.5 px-1.5 text-xs whitespace-nowrap text-muted">
                    <Icon v-if="asking" name="spinner" spin aria-hidden="true" />
                    {{ asking ? t(`shell.os.dock.asking`) : t(`shell.os.dock.noApps`) }}
                </span>
            </div>
            <!-- Anywhere else: its name, a way into its agents. -->
            <button
                v-else-if="place === `elsewhere` || place === `notYours`"
                type="button"
                :class="ui.textButton({ tone: `quiet`, flush: true }, `h-(--icon-rail-tile-size) min-w-0 shrink rounded-md px-1.5 hover:bg-overlay`)"
                :aria-label="t(`shell.os.dock.agentsOf`, { name: box.name })"
                v-tooltip.bottom="dockCarry === undefined && agentsTip"
                data-os-dock-agents
                @click="agents"
                @contextmenu="openMenu"
                @keydown.shift.f10="openMenu"
            >
                <span class="icon-rail-picture flex shrink-0 items-center justify-center overflow-hidden rounded" aria-hidden="true">
                    <SandboxLogo :image="box.image ?? null" :name="box.name" />
                </span>
                <span class="max-w-32 truncate" aria-hidden="true">{{ box.name }}</span>
                <Icon name="robot" class="shrink-0 text-sm" aria-hidden="true" />
            </button>
            <span v-else class="flex items-center gap-1.5 px-1.5 text-xs whitespace-nowrap text-muted">
                <Icon name="spinner" spin aria-hidden="true" />{{ t(`shell.os.dock.where.finding`) }}
            </span>
            <!-- Before it may open windows here, the way to the setup, lit as the one step asked for. -->
            <Button
                v-if="place === `here` && drawing === false"
                size="small"
                tier="accent"
                class="ms-0.5 shrink-0"
                :label="t(`shell.os.dock.setUp`)"
                :aria-expanded="setupOpen"
                aria-haspopup="dialog"
                data-os-dock-setup
                @click="setupOpen = !setupOpen"
            />
        </template>
        <!-- Nothing pinned, while a sandbox is carried: what letting go here does. -->
        <span v-else class="flex items-center px-2 text-xs whitespace-nowrap" :class="over ? `text-content` : `text-muted`">{{ carryWords }}</span>
        <!-- Another sandbox carried onto the pinned one: what letting go does, under it. -->
        <span
            v-if="box && carryWords"
            class="pointer-events-none absolute end-0 top-[calc(100%+0.375rem)] z-10 rounded-md bg-card px-2 py-1 text-xs whitespace-nowrap shadow-md ring-1 ring-line"
            role="status"
        >
            {{ carryWords }}
        </span>

        <AnchoredOverlay v-model="setupOpen" :anchor="surface ?? undefined" side="bottom" cross="end">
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
/* The bar's own measures (OsBar.vue): an app is a tile of the bar, its icon a little larger than a sandbox's logo, since
   an app's icon carries its own margin. */
.os-dock-tile {
    width: var(--icon-rail-tile-size);
    height: var(--icon-rail-tile-size);
}

.os-dock-icon {
    width: calc(var(--icon-rail-picture-size) + 0.125rem / var(--ui-text-scale));
    height: calc(var(--icon-rail-picture-size) + 0.125rem / var(--ui-text-scale));
}
</style>
