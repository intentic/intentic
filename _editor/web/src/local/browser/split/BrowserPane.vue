<!-- THE PLACE OF ONE TAB IN FRONT, by itself or beside another (splitLayout.ts): its page is laid over it by the app, and what
     has no page is drawn here (paneFace.ts). That stays until the page is on screen over it: taken away as History closes, or
     as a new tab sets out for a site, there is a blank to see until that has something to show. So a place is the same one as
     another tab comes to the front in it.
     A program's window does not always fill its place (a dialog, an updater, a game of one size), and then stands in the
     middle of it: what it leaves free is the wallpaper, as round a window on any desktop (2026-12-27). Between two windows of a
     program's, its updater and its own say, that is all of it. -->
<script setup lang="ts">
import { Button, EmptyState, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, useTemplateRef, watch } from "vue";
import type { LocalBrowserAct, LocalBrowserHost, LocalBrowserRoster, LocalBrowserTab } from "../../../app/environments/localHost";
import BrowserLibrary from "../../../features/browsers/history/BrowserLibrary.vue";
import type { HistoryOverlay } from "../../../features/browsers/history/historyOverlay";
import { fileIconOf } from "../localTabs";
import NewTab from "../newTab/NewTab.vue";
import { faceOf, type PaneFace } from "../paneFace";
import ReadingView from "../reading/ReadingView.vue";
import PaneFind from "./PaneFind.vue";

const { host, tab, active, laid, seen, ground, library, hasLibrary, isPrivate, roster } = defineProps<{
    host: LocalBrowserHost;
    tab: LocalBrowserTab;
    /** Of those side by side, the one the address bar is about: a press on what is drawn here makes it that. */
    active: boolean;
    /** Its page is on screen. */
    laid: boolean;
    /** What is drawn under this page is seen through it here, while there is no more of it than that. */
    seen: boolean;
    /** What its page comes on. */
    ground: string | undefined;
    /** The history and the bookmarks, and whether they are open over this one. */
    library: HistoryOverlay;
    hasLibrary: boolean;
    isPrivate: boolean;
    roster: LocalBrowserRoster | undefined;
}>();
const emit = defineEmits<{ act: [asked: LocalBrowserAct]; go: [url: string, newTab: boolean] }>();
const act = (asked: LocalBrowserAct): void => emit(`act`, asked);
const go = (url: string, newTab: boolean): void => emit(`go`, url, newTab);
const reload = (): void => act({ do: `reload`, id: tab.id });

const t = useT();

// A sandbox just opened has its whole screen to load, an archive is unpacked first, and a program has its next window to come up
// with: said once the wait is one.
const ARRIVES_WITHIN_MS = 250;
const arriving = ref(false);
const isBetweenWindows = computed(() => tab.program !== undefined && tab.awaits === true);
watch(
    () => (tab.drawn !== undefined || fileIconOf(tab) !== undefined || isBetweenWindows.value) && !laid && tab.id,
    (waits, _before, onCleanup) => {
        arriving.value = false;
        if (waits !== false) {
            const late = setTimeout(() => (arriving.value = true), ARRIVES_WITHIN_MS);
            onCleanup(() => clearTimeout(late));
        }
    },
    { immediate: true },
);
const own = computed<PaneFace | undefined>(() => faceOf(tab, { library: hasLibrary, isPrivate }) ?? (arriving.value ? `arriving` : undefined));
const drawn = shallowRef(own.value);
watch([own, () => laid, () => tab.program], ([here, there, program]) => {
    if (here !== undefined || there || program !== undefined) {
        drawn.value = here;
    }
});
const underProgram = computed(() => tab.program === `app` && drawn.value === undefined);
const background = computed(() => (drawn.value === undefined && !underProgram.value ? (seen ? `transparent` : ground) : undefined));

const troubles = computed(() => {
    const names = { name: tab.title ?? `` };
    return {
        gone: { title: t(`local.browser.trouble.gone`, names), again: true },
        denied: { title: t(`local.browser.trouble.denied`, names), again: true },
        locked: { title: t(`local.browser.trouble.locked`, names), again: false },
        tooLarge: { title: t(`local.browser.trouble.tooLarge`, names), again: false },
        failed: { title: t(`local.browser.trouble.failed`, names), again: true },
    };
});
const trouble = computed(() => (tab.trouble === undefined ? undefined : troubles.value[tab.trouble]));

const still = useTemplateRef<HTMLCanvasElement>(`still`);
const isFinding = computed(() => tab.find?.open === true && drawn.value !== `library`);
const find = useTemplateRef<InstanceType<typeof PaneFind>>(`find`);
defineExpose({
    still,
    rowHeight: (): number => find.value?.$el.getBoundingClientRect().height ?? 0,
    focusFind: (): void => void find.value?.focus(),
});
</script>

<template>
    <div
        class="absolute inset-y-0 flex flex-col overflow-hidden"
        :class="underProgram ? `os-desktop` : `bg-canvas`"
        :style="{ background }"
        :data-pane="tab.id"
    >
        <PaneFind v-if="isFinding" ref="find" :key="tab.id" :tab="tab" :active="active" @act="act" />
        <div class="relative min-h-0 flex-1" @pointerdown.capture="!active && act({ do: `select`, id: tab.id })">
            <BrowserLibrary v-if="drawn === `library`" v-model:mode="library.mode.value" @open="library.pick" @close="library.close" />
            <EmptyState
                v-else-if="drawn === `private`"
                class="absolute inset-0"
                icon="eye-slash"
                :title="t(`local.browser.privateTitle`)"
                :line="t(`local.browser.privateNote`)"
            />
            <NewTab
                v-else-if="drawn === `newTab`"
                :roster="roster"
                @open="go"
                @go="(path) => act({ do: `sandbox`, path })"
                @pin="(sandbox, pinned) => act({ do: `pinSandbox`, sandbox, pinned })"
                @passwords="host.openPasswords(`kept`)"
            />
            <ReadingView v-else-if="drawn === `reading`" :host="host" :tab="tab" @open-tab="(url) => act({ do: `open`, url })" />
            <!-- A sandbox on its way has the wallpaper it was chosen on, which its own page goes on with while it wakes. -->
            <div
                v-else-if="drawn === `arriving`"
                class="absolute inset-0 flex items-center justify-center"
                :class="tab.drawn === undefined && tab.program === undefined ? `` : `os-desktop`"
            >
                <Icon name="spinner" spin class="text-lg text-subtle" aria-hidden="true" />
            </div>
            <EmptyState v-else-if="drawn === `trouble` && trouble" class="absolute inset-0" :title="trouble.title">
                <template v-if="trouble.again" #actions>
                    <Button size="small" tier="accent" :label="t(`ui.action.reload`)" @click="reload" />
                </template>
            </EmptyState>
            <EmptyState v-else-if="drawn === `crashed`" class="absolute inset-0" :title="t(`local.browser.crashed`)">
                <template #actions>
                    <Button size="small" tier="accent" :label="t(`ui.action.reload`)" @click="reload" />
                </template>
            </EmptyState>
            <canvas ref="still" hidden aria-hidden="true" class="pointer-events-none absolute inset-0 size-full object-cover object-left-top" />
        </div>
    </div>
</template>
