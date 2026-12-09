<!-- The browser strip's far end (LiveBrowser.vue): the list of open windows once there is more than one, a chip for the
     one window asking for help behind a pin, and in the person's own browser (`personal`) the way to the agents'
     windows, which that browser does not draw: one chip, counting them and marked while one of them asks for a hand,
     whose press opens the full view on them (2026-12-09, the owner: agents' browsers and theirs were mixed in one view). -->
<script setup lang="ts">
import type { BrowserSession } from "@intentic/sandbox-contract/schemas/terminal";
import { AnchoredOverlay, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { activePageOf } from "./activePage";

const { windows, selected, webInFront, helpBehind, current, personal, agents } = defineProps<{
    // Every window the strip shows, in the list's order: the person's own first.
    windows: readonly BrowserSession[];
    selected: string | undefined;
    webInFront: boolean;
    // A window is parked on an ask out of sight (LiveBrowser's `helpBehind`).
    helpBehind: boolean;
    current: BrowserSession | undefined;
    nameOf: (session: BrowserSession) => string;
    metaOf: (session: BrowserSession) => string;
    dotOf: (session: BrowserSession) => string;
    // Drawn as the person's own browser: the agents' windows are the chip below, not the list.
    personal: boolean;
    // The agents' open windows, for that chip.
    agents: readonly BrowserSession[];
}>();

const emit = defineEmits<{
    // That window in front.
    show: [name: string];
    // The full view, on the agents' windows.
    agents: [];
}>();

const t = useT();
const open = ref(false);
const trigger = ref<HTMLElement | undefined>();
// Another window in front closes the list, as every menu tied to the window being left does.
watch(
    () => selected,
    () => {
        open.value = false;
    },
);
const pick = (name: string): void => {
    open.value = false;
    emit(`show`, name);
};
const agentAsking = computed(() => agents.find((session) => session.help !== undefined));
</script>

<template>
    <button
        v-if="personal && agents.length > 0"
        type="button"
        :class="ui.chip({}, `mb-1 mr-1.5 shrink-0 self-center text-content`)"
        :aria-label="t(`browsers.browsers.agentsWindows`, { count: agents.length }, agents.length)"
        v-tooltip.bottom="{
            title: t(`browsers.browsers.agentsWindows`, { count: agents.length }, agents.length),
            note: agentAsking?.help?.message ?? t(`browsers.browsers.agentsWindowsNote`),
        }"
        data-agents-windows
        @click="emit(`agents`)"
    >
        <Icon v-if="agentAsking" name="exclamation-triangle" class="shrink-0 text-3xs text-warning" />
        <Icon name="robot" class="shrink-0 text-2xs" />
        <span class="tabular-nums">{{ agents.length }}</span>
    </button>
    <template v-else-if="windows.length > 1">
        <button
            ref="trigger"
            type="button"
            :class="ui.chip({ on: open }, `mb-1 mr-1.5 shrink-0 self-center text-content`)"
            aria-haspopup="menu"
            :aria-expanded="open"
            :aria-label="t(`browsers.browsers.switchWindow`)"
            v-tooltip.bottom="{
                title: t(`browsers.browsers.switchWindow`),
                rows: [{ label: t(`browsers.browsers.openCount`), value: windows.length }],
            }"
            @click="open = !open"
        >
            <!-- A window is parked on an ask out of sight: this is what opens it. -->
            <Icon v-if="helpBehind" name="exclamation-triangle" class="shrink-0 text-3xs text-warning" />
            <Icon name="browsers" class="shrink-0 text-2xs" />
            <span class="tabular-nums">{{ windows.length }}</span>
            <Icon name="chevron-down" class="shrink-0 text-3xs text-muted" />
        </button>
        <AnchoredOverlay v-model="open" :anchor="trigger" side="bottom" cross="end">
            <div class="flex w-72 flex-col gap-0.5 p-1">
                <button
                    v-for="session in windows"
                    :key="session.name"
                    type="button"
                    class="ui-row-select flex items-center gap-2 rounded-md px-2 py-1.5 text-left"
                    :class="{ 'ui-row-select-on': session.name === selected && webInFront }"
                    @click="pick(session.name)"
                >
                    <span class="size-1.5 shrink-0 rounded-full" :class="dotOf(session)" />
                    <img v-if="activePageOf(session.pages, undefined)?.favicon" :src="activePageOf(session.pages, undefined)?.favicon" alt="" class="size-4 shrink-0" />
                    <span class="min-w-0 flex-1">
                        <span class="block truncate text-xs" :class="session.name === selected && webInFront ? 'text-link' : 'text-content'">{{
                            nameOf(session)
                        }}</span>
                        <span class="block truncate text-3xs text-muted">{{ metaOf(session) }}</span>
                    </span>
                    <Icon v-if="session.help !== undefined" name="exclamation-triangle" class="shrink-0 text-2xs text-warning" />
                </button>
            </div>
        </AnchoredOverlay>
    </template>
    <!-- One window, asking for help behind a pin: the strip still says so, and goes to it. -->
    <button
        v-else-if="helpBehind && current"
        type="button"
        class="ui-chip mb-1 mr-1.5 shrink-0 self-center text-content"
        :aria-label="t(`browsers.browsers.help`)"
        v-tooltip.bottom="current.help?.message"
        @click="emit(`show`, current.name)"
    >
        <Icon name="exclamation-triangle" class="shrink-0 text-3xs text-warning" />
        <Icon name="browsers" class="shrink-0 text-2xs" />
    </button>
</template>
