<!-- THE LAUNCHER (osLauncher.ts): the bar's apps mark, and under it one list of the apps every sandbox on this computer may
     show on its screen. Each tile is the app's own icon and name, with its sandbox's logo in the icon's corner and, when
     the apps come from more than one sandbox, its sandbox's name under it: the same app in two sandboxes is two
     programs, with two homes and two agents. Typing narrows the list, Enter starts the first tile. A press starts the
     app through its sandbox's daemon and moves the screen to that sandbox's Space, where its window opens; a start that
     is refused stays open and says why. It is the page's own panel, not one the app draws (osShell.ts `openOsPanel`):
     starting an app changes no setting, so nothing here needs more than the daemons the page already reaches. One of the
     bar's panels (osBarPanels.ts): it puts away the one up as it comes, and the pointer moves to it from a pressed one. -->
<script setup lang="ts">
import type { TooltipValue } from "@intentic/ui";
import { AnchoredOverlay, Button, RowNote, SandboxLogo, SearchBar, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, watch } from "vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { joinOsBar } from "./osBarPanels";
import { type LauncherApp, launcherSandboxes, launcherView, onThisComputer, useOsLauncher } from "./osLauncher";
import { openThisComputerSpace } from "./osShell";

// The sandbox whose Space the screen is in, none on the desktop: a start from there stays where it is.
const { current } = defineProps<{ current?: string | undefined }>();

const t = useT();
const sandbox = useSandbox();
const launcher = useOsLauncher();
const { readings, starting, failure } = launcher;

const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const search = ref<{ focus: () => void } | null>(null);
const open = ref(false);
const query = ref(``);

// Only ever up from a press, or the pointer arriving from a panel that was. Put away for another panel of the bar, it
// leaves the keyboard where it is: handed back to the mark from the search field, it lit the mark's focus ring beside
// the panel that came.
const handsFocusBack = ref(true);
const arrive = joinOsBar(`launcher`, {
    up: () => open.value,
    pressed: () => open.value,
    show: () => (open.value = true),
    hide: () => {
        handsFocusBack.value = false;
        open.value = false;
    },
    surface: () => panel.value,
});

const sandboxes = computed(() => launcherSandboxes(sandbox.sandboxes.value, onThisComputer));
const view = computed(() => launcherView(sandboxes.value, readings.value, query.value));
// One sandbox's name under every tile says nothing the corner logo does not.
const several = computed(() => new Set(view.value.apps.map((entry) => entry.sandbox.id)).size > 1);

// Asked each time it opens: an app installed a minute ago is there, and what each sandbox said last shows meanwhile.
watch(open, async (isOpen) => {
    if (!isOpen) {
        return;
    }
    handsFocusBack.value = true;
    query.value = ``;
    launcher.refresh(sandboxes.value);
    await nextTick();
    search.value?.focus();
});

const start = async (entry: LauncherApp): Promise<void> => {
    if (await launcher.launch(entry, current)) {
        open.value = false;
    }
};
const startFirst = (): void => {
    const first = view.value.apps[0];
    if (first !== undefined) {
        void start(first);
    }
};

const tipOf = (entry: LauncherApp): TooltipValue => ({
    title: entry.app.name,
    note: [entry.app.note, t(`shell.os.appIn`, { sandbox: entry.sandbox.name }), entry.app.drivable ? t(`shell.os.appDrivable`) : undefined]
        .filter((part) => part !== undefined && part !== null)
        .join(` · `),
});

const letDraw = (): void => {
    open.value = false;
    openThisComputerSpace();
};
</script>

<template>
    <button
        ref="trigger"
        type="button"
        :class="ui.textButton({ tone: `quiet`, flush: true }, `h-(--icon-rail-tile-size) shrink-0 rounded-md px-1.5 hover:bg-overlay`, open && `bg-overlay`)"
        :aria-label="t(`shell.os.apps`)"
        aria-haspopup="dialog"
        :aria-expanded="open"
        v-tooltip.bottom="t(`shell.os.apps`)"
        data-os-launcher
        @pointerenter="arrive"
        @click="open = !open"
    >
        <Icon name="th-large" class="text-sm" aria-hidden="true" />
    </button>

    <AnchoredOverlay v-model="open" :anchor="trigger ?? undefined" side="bottom" cross="end" :restore-focus="handsFocusBack">
        <div ref="panel" class="flex w-104 max-w-[calc(100vw-1rem)] flex-col" role="dialog" :aria-label="t(`shell.os.apps`)">
            <SearchBar
                ref="search"
                v-model="query"
                :placeholder="t(`shell.os.appsSearch`)"
                :aria-label="t(`shell.os.appsSearch`)"
                :busy="view.asking && view.apps.length > 0"
                @keydown.enter.prevent="startFirst"
            />
            <RowNote v-if="failure !== undefined" tone="danger" icon="exclamation-triangle">{{ failure }}</RowNote>
            <ul v-if="view.apps.length > 0" class="grid max-h-[60vh] grid-cols-4 gap-0.5 overflow-y-auto p-1.5">
                <li v-for="entry in view.apps" :key="entry.key" class="min-w-0">
                    <button
                        type="button"
                        class="flex w-full flex-col items-center gap-1 rounded-md px-1 py-2 transition-colors focus-visible:bg-overlay enabled:hover:bg-overlay disabled:cursor-default"
                        :aria-busy="starting === entry.key ? `true` : undefined"
                        :aria-label="several ? `${entry.app.name} · ${entry.sandbox.name}` : entry.app.name"
                        :disabled="starting !== undefined"
                        v-tooltip.bottom="tipOf(entry)"
                        @click="start(entry)"
                    >
                        <span class="relative size-10 shrink-0">
                            <img v-if="entry.app.icon !== null" :src="entry.app.icon" alt="" class="size-10 object-contain" />
                            <!-- An app that names no icon this sandbox has: its initial on a quiet plate, the size of an icon. -->
                            <span v-else class="flex size-10 items-center justify-center rounded-lg bg-overlay text-base font-semibold text-muted">
                                {{ entry.app.name.charAt(0).toUpperCase() }}
                            </span>
                            <!-- Its sandbox, in the icon's corner: a launcher over many sandboxes says where each app lives. -->
                            <span class="absolute -bottom-1 -right-1 flex overflow-hidden rounded bg-card ring-1 ring-line">
                                <SandboxLogo :image="entry.sandbox.image" :name="entry.sandbox.name" :size="16" />
                            </span>
                            <Icon v-if="starting === entry.key" name="spinner" spin class="absolute inset-0 m-auto text-base" aria-hidden="true" />
                        </span>
                        <span class="w-full truncate text-center text-xs">{{ entry.app.name }}</span>
                        <span v-if="several" class="w-full truncate text-center text-2xs text-muted">{{ entry.sandbox.name }}</span>
                    </button>
                </li>
            </ul>
            <RowNote v-else-if="view.asking" variant="empty">{{ t(`shell.os.appsAsking`) }}</RowNote>
            <RowNote v-else-if="view.empty === `noneMayDraw`" variant="empty">
                <span class="flex flex-col items-center gap-3">
                    <span>{{ t(`shell.os.appsNoneMayDraw`) }}</span>
                    <Button size="small" tier="accent" :label="t(`shell.os.appsLetDraw`)" @click="letDraw" />
                </span>
            </RowNote>
            <RowNote v-else-if="view.empty === `noApps`" variant="empty">{{ t(`shell.os.appsNone`) }}</RowNote>
            <RowNote v-else-if="view.empty === `noMatch`" variant="empty">{{ t(`shell.os.appsNoMatch`, { query: query.trim() }) }}</RowNote>
        </div>
    </AnchoredOverlay>
</template>
