<!-- INTENTIC OS'S PINNED SANDBOX (osDock.ts): one of the reader's sandboxes, dragged along the bar from the places on its
     left to its right end, kept at hand there under every Space, the way a program is pinned to a taskbar (2026-12-08, the
     owner). It is drawn in the bar itself, before this computer's signs (OsBar.vue), so it takes no room from the page and
     covers nothing: the rail keeps the screen's whole height, and nothing stands over a page's foot, where the chat's
     composer is. A dock floating at the screen's foot was the first try, the same day, and went: over a page it either
     covered the composer or took a strip across the whole width (the owner: "I don't like how this dock takes entire width
     on the bottom").
     It is drawn as that dock was: the sandbox's mark, a hairline, then what it keeps, every one a mark of its own and a
     press of its own, and a hairline setting the whole apart from this computer's signs. (2026-12-08, the owner: the
     sandbox's full name after its logo, one press into its agents, read as "a full, single button that doesn't seem to
     differ from" its tile on the left; the dock's "icon and then border divider and then apps" was the look kept.) Its
     name is in the tooltips only.
     - Its mark, with what waits there and whether it is awake as the bar draws them: a press goes into it.
     - Its rail's tiles, the ones its rail keeps (its permanent ones and the reader's pins), as this browser last saw them
       (osDock.ts `dockViewsOf`): a press opens that page of it in its Space. Its agents alone for one never opened here.
     - On this computer, its apps, each started where the reader is. Before its owner has let it open windows here they
       are dimmed, and a press on one, or on the setup's press after them, opens the setup instead: what makes them feel
       like this computer's own, and the way to the switches (This computer's Sandbox windows card). It opens by itself
       once, as the sandbox is pinned. With no browser among them, Add a browser asks an agent in it for one.
     - Anywhere else, or someone else's, no apps: they would open on another screen. Its mark says so with a small sign in
       its logo's lower left corner, the corner where a desktop marks a shortcut to something that lives elsewhere, and
       its tooltip in words: which computer it runs on, or that it is shared (2026-12-09, the owner: "On another
       computer" written out on the bar was "too loud and taking too much space"). One on another computer keeps its
       browser, as a live picture in its Space (osDock.ts `dockBrowserOf`, 2026-12-08: the owner, its apps and a way to a
       browser missing from a sandbox pinned elsewhere).
     With nothing pinned nothing is drawn, until a sandbox is carried along the bar: then a slot here says what letting go
     does, lit once it would. Any of its presses' menus unpins it.
     It also opens the web links the app hands this page in its sandbox's browser (osLinks.ts). -->
<script setup lang="ts">
import type { IconName, TooltipValue } from "@intentic/ui";
import { AnchoredOverlay, Button, ContextMenu, SandboxLogo } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref, watch } from "vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { presenceOf } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "../../components/rail/SandboxPresenceDot.vue";
import { useOsHome } from "../../features/home/osDesktop";
import { here, page } from "../../lib/routes/links";
import { useSandboxAttention } from "../../features/sandbox/overview/sandboxAttention";
import { justDocked, undockSandbox } from "../../models/home/dockedSandbox";
import { useHomeAttention } from "../../models/home/useHomeAttention";
import { switchableSandboxes } from "../../models/sandbox/live/roster";
import { useNotifications } from "../../workbench/notifications/notifications";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import RailIcon from "../rail/RailIcon.vue";
import { rememberedTiles } from "../rail/railMemory";
import { dockCarry, type DockView, dockViewsOf, useDockLanding, useOsDock } from "./osDock";
import type { LauncherApp } from "./osLauncher";
import { useOsLinks } from "./osLinks";
import { openSandboxSpace, openThisComputerSpace, opensPages } from "./osShell";

const t = useT();
const sandbox = useSandbox();
const { report } = useNotifications();
const dock = useOsDock();
const { box, place, apps, drawing, asking, starting, browser } = dock;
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

/* ITS MARK: what waits there and whether it is awake, as the bar reads every sandbox (the same store, at its pace), and
   the open sandbox's own count as its tile on the left wears it. */
const readings = useHomeAttention({ everyMs: 45_000 });
const own = useSandboxAttention().badge;
const presence = computed(() => (box.value === undefined ? undefined : presenceOf(box.value, readings.value.get(box.value.id))));
const waiting = computed(() => (box.value === undefined ? 0 : (readings.value.get(box.value.id)?.needsYou ?? 0)));
const badge = computed(() => {
    if (box.value === undefined) {
        return undefined;
    }
    if (box.value.id === sandbox.activeSandboxId.value) {
        return own.value;
    }
    return waiting.value > 0 ? { count: waiting.value } : undefined;
});
/* WHERE IT RUNS, when not here: a sign in its logo's lower left corner (the count keeps the upper right, the presence
   dot the lower right), the way a desktop marks a shortcut to something that lives elsewhere, and in words in its
   tooltip and its name, naming the computer when its machine has reported. Shared with the reader, the people sign. */
const away = computed<{ readonly icon: IconName; readonly words: string } | undefined>(() => {
    if (place.value === `elsewhere`) {
        const computer = box.value?.hostReport?.machine;
        return {
            icon: `arrow-up-right`,
            words: computer === undefined ? t(`shell.os.dock.where.elsewhere`) : t(`shell.os.dock.where.on`, { computer }),
        };
    }
    return place.value === `notYours` ? { icon: `users`, words: t(`shell.os.dock.where.notYours`) } : undefined;
});
const markTip = computed<TooltipValue | undefined>(() => {
    if (box.value === undefined) {
        return undefined;
    }
    const parts = [
        waiting.value > 0 ? t(`home.otherSandboxes.needing`, { count: waiting.value }, waiting.value) : undefined,
        away.value?.words,
        place.value === `finding` ? t(`shell.os.dock.where.finding`) : undefined,
    ].filter((part) => part !== undefined);
    return parts.length === 0 ? box.value.name : { title: box.value.name, note: parts.join(` · `) };
});
const markLabel = computed(() => [box.value?.name, away.value?.words].filter((part) => part !== undefined).join(` · `));
const enter = (): void => {
    if (box.value !== undefined) {
        openSandboxSpace(box.value.id);
    }
};

/* ITS RAIL'S TILES, as its rail last kept them in this browser. */
const views = computed<readonly DockView[]>(() =>
    box.value === undefined
        ? []
        : dockViewsOf(rememberedTiles(box.value.id), opensPages(), {
              id: `agents`,
              to: here(page.agents()),
              label: t(`shared.agents`),
              icon: `robot`,
          }),
);
const viewTip = (view: DockView): TooltipValue => ({ title: view.label, note: box.value?.name ?? `` });
const openView = (view: DockView): void => {
    if (box.value !== undefined) {
        openSandboxSpace(box.value.id, view.spot);
    }
};

/* ITS BROWSER beside its apps: as a live picture while it runs elsewhere, or a way to add one while it runs here with
   none (osDock.ts `dockBrowserOf`). */
const browserTip = computed<TooltipValue>(() => ({
    title: t(`shell.os.dock.browser`),
    note: `${box.value?.name ?? ``} · ${t(`shell.os.dock.browserNote`)}`,
}));
const addTip = computed<TooltipValue>(() => ({
    title: t(`shell.os.dock.addBrowser`),
    note: t(`shell.os.dock.addBrowserNote`, { name: box.value?.name ?? `` }),
}));
const openStreamed = (): void => {
    void dock.openStreamed.value?.();
};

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

// The start is the ledger's (osLauncher.ts): a failure reaches the reader as its receipt, and its end follows them only
// while they are still where they pressed, so nothing here waits on it.
const startApp = (entry: LauncherApp): void => {
    if (drawing.value === false) {
        setupOpen.value = true;
        return;
    }
    void dock.start(entry, () => current.value);
};
const appTip = (entry: LauncherApp): TooltipValue => ({
    title: entry.app.name,
    note: [
        box.value?.name,
        entry.app.drivable ? t(`shell.os.appDrivable`) : undefined,
        drawing.value === false ? t(`shell.os.dock.notYet`) : undefined,
    ]
        .filter((part) => part !== undefined)
        .join(` · `),
});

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
    <div v-if="shown" class="flex min-w-0 items-center self-stretch">
        <div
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
                <!-- Its mark: a press goes into it. -->
                <button
                    type="button"
                    class="os-dock-tile group relative flex shrink-0 items-center justify-center rounded-md transition-colors hover:bg-overlay focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
                    :aria-label="markLabel"
                    v-tooltip.bottom="dockCarry === undefined && markTip"
                    data-os-dock-sandbox
                    @click="enter"
                    @contextmenu="openMenu"
                    @keydown.shift.f10="openMenu"
                >
                    <span class="icon-rail-picture flex items-center justify-center overflow-hidden rounded" aria-hidden="true">
                        <SandboxLogo :image="box.image ?? null" :name="box.name" />
                    </span>
                    <ViewBadgeChip :badge="badge" class="icon-rail-mark os-dock-mark pointer-events-none absolute" aria-hidden="true" />
                    <SandboxPresenceDot :presence="presence" class="os-dock-presence" />
                    <!-- Not on this computer, or not the reader's: said in the logo's free corner, its words in the tooltip. -->
                    <span
                        v-if="away"
                        class="icon-rail-mark os-dock-away pointer-events-none absolute flex items-center justify-center rounded-full text-muted transition-colors group-hover:text-content"
                        aria-hidden="true"
                        :data-os-dock-where="place"
                    >
                        <Icon :name="away.icon" class="os-dock-away-sign" />
                    </span>
                </button>
                <span class="os-dock-rule" aria-hidden="true"></span>
                <!-- Its rail's tiles, each a press into that page of it. -->
                <div class="scrollbar-none flex min-w-0 shrink items-center gap-0.5 self-stretch overflow-x-auto">
                    <button
                        v-for="view in views"
                        :key="view.key"
                        type="button"
                        class="os-dock-tile flex shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-overlay hover:text-content focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
                        :aria-label="t(`shell.os.dock.viewIn`, { view: view.label, name: box.name })"
                        v-tooltip.bottom="dockCarry === undefined && viewTip(view)"
                        data-os-dock-view
                        @click="openView(view)"
                        @contextmenu="openMenu"
                        @keydown.shift.f10="openMenu"
                    >
                        <RailIcon :section="view.id" :fallback="view.icon" :label="view.label" class="icon-rail-glyph" />
                    </button>
                    <!-- On this computer: its apps, started where the reader is. -->
                    <template v-if="place === `here`">
                        <span class="os-dock-rule" aria-hidden="true"></span>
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
                            <img
                                v-if="entry.app.icon !== null"
                                :src="entry.app.icon"
                                alt=""
                                class="os-dock-icon object-contain"
                                :class="{ 'opacity-45': drawing === false }"
                            />
                            <span
                                v-else
                                class="os-dock-icon flex items-center justify-center rounded bg-overlay text-2xs font-semibold text-muted"
                                :class="{ 'opacity-45': drawing === false }"
                                >{{ entry.app.name.charAt(0).toUpperCase() }}</span
                            >
                            <Icon v-if="starting === entry.key" name="spinner" spin class="absolute inset-0 m-auto text-sm" aria-hidden="true" />
                        </button>
                        <!-- No browser among them: a press asks an agent in it for one. -->
                        <button
                            v-if="browser === `add`"
                            type="button"
                            class="os-dock-tile relative flex shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-overlay hover:text-content focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
                            :aria-label="t(`shell.os.dock.addBrowser`)"
                            v-tooltip.bottom="dockCarry === undefined && addTip"
                            data-os-dock-add-browser
                            @click="dock.addBrowser"
                            @contextmenu="openMenu"
                            @keydown.shift.f10="openMenu"
                        >
                            <Icon name="globe" class="icon-rail-glyph" aria-hidden="true" />
                            <Icon name="plus-circle" class="os-dock-add pointer-events-none absolute" aria-hidden="true" />
                        </button>
                        <span v-if="apps.length === 0" class="flex items-center gap-1.5 px-1.5 text-xs whitespace-nowrap text-muted">
                            <Icon v-if="asking" name="spinner" spin aria-hidden="true" />
                            {{ asking ? t(`shell.os.dock.asking`) : t(`shell.os.dock.noApps`) }}
                        </span>
                    </template>
                    <!-- On another computer: its browser as a live picture. -->
                    <template v-else-if="browser === `streamed`">
                        <span class="os-dock-rule" aria-hidden="true"></span>
                        <button
                            type="button"
                            class="os-dock-tile flex shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-overlay hover:text-content focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
                            :aria-label="t(`shell.os.dock.viewIn`, { view: t(`shell.os.dock.browser`), name: box.name })"
                            v-tooltip.bottom="dockCarry === undefined && browserTip"
                            data-os-dock-browser
                            @click="openStreamed"
                            @contextmenu="openMenu"
                            @keydown.shift.f10="openMenu"
                        >
                            <Icon name="globe" class="icon-rail-glyph" aria-hidden="true" />
                        </button>
                    </template>
                </div>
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
            <span v-else class="flex items-center px-2 text-xs whitespace-nowrap" :class="over ? `text-content` : `text-muted`">{{
                carryWords
            }}</span>
            <!-- Another sandbox carried onto the pinned one: what letting go does, under it. -->
            <span
                v-if="box && carryWords"
                class="pointer-events-none absolute end-0 top-[calc(100%+0.375rem)] z-10 rounded-md bg-card px-2 py-1 text-xs whitespace-nowrap shadow-md ring-1 ring-line"
                role="status"
            >
                {{ carryWords }}
            </span>

            <AnchoredOverlay v-model="setupOpen" :anchor="surface ?? undefined" side="bottom" cross="end">
                <div
                    v-if="box"
                    class="flex w-88 max-w-[calc(100vw-1rem)] flex-col gap-3 p-4"
                    role="dialog"
                    :aria-label="t(`shell.os.dock.setupTitle`, { name: box.name })"
                >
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
        <!-- What the sandbox keeps, set apart from this computer's signs after it. -->
        <span v-if="box" class="os-dock-rule ms-1" aria-hidden="true"></span>
    </div>
</template>

<style scoped>
/* The bar's own measures (OsBar.vue): an app is a tile of the bar, its icon a little larger than a sandbox's logo, since
   an app's icon carries its own margin. */
.os-dock-tile {
    width: var(--icon-rail-tile-size);
    height: var(--icon-rail-tile-size);
}

/* The hairlines between its mark, its rail's tiles, its apps and this computer's signs, as the dock at the screen's foot
   drew them, at the bar's size. */
.os-dock-rule {
    flex-shrink: 0;
    width: 1px;
    height: calc(1rem / var(--ui-text-scale));
    margin-inline: 0.125rem;
    background: var(--color-line-strong);
}

/* Its mark's count and presence dot, in the corners the bar's own tiles wear them (OsBar.vue `.os-bar-mark`). */
.os-dock-mark {
    top: 1px;
    right: 1px;
    height: 1.4em;
    min-width: 1.4em;
    padding-inline: 0.2em;
    --tw-ring-shadow: 0 0 0 1px var(--ui-tile-ground);
}

.os-dock-presence {
    bottom: 1px;
    right: 1px;
}

/* Where it runs when not here, in its logo's lower left, the one corner its count and presence dot leave free: the size of
   the count's chip, its sign a little smaller, cut out of the bar's ground as they are, so it notches the logo rather
   than sitting on it. */
.os-dock-away {
    bottom: 1px;
    left: 1px;
    width: 1.4em;
    height: 1.4em;
    background: var(--ui-tile-ground);
}

.os-dock-away-sign {
    font-size: 1.1em;
}

/* Add a browser's plus, in the corner a tile's presence dot takes, ringed off the glyph under it. */
.os-dock-add {
    bottom: 2px;
    right: 2px;
    font-size: 0.7em;
    border-radius: 9999px;
    background: var(--ui-tile-ground);
}

.os-dock-icon {
    width: calc(var(--icon-rail-picture-size) + 0.125rem / var(--ui-text-scale));
    height: calc(var(--icon-rail-picture-size) + 0.125rem / var(--ui-text-scale));
}
</style>
