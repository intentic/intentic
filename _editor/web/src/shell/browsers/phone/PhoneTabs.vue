<!-- The live browser's tabs on a phone, where a strip of them leaves each one a globe and no title: a sheet of rows, each
     window's under its name, then what else this view opens (the desktop, a window on it, an app). -->
<script setup lang="ts">
import { BottomSheet, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { stripItems, type StripTab } from "../../../features/browsers/stripTab";
import type { LaunchGroup } from "../LiveLauncher.vue";

const { tabs, activeId, groups } = defineProps<{
    tabs: readonly StripTab[];
    activeId: string | undefined;
    groups: readonly LaunchGroup[];
}>();
const emit = defineEmits<{ pick: [tab: StripTab]; close: [tab: StripTab]; launch: [key: string]; add: [] }>();
const open = defineModel<boolean>({ required: true });
const t = useT();

const items = computed(() => stripItems(tabs));
// What is open already stands among the tabs.
const offered = computed(() => groups.flatMap((group) => group.items.filter((item) => item.open !== true)));

const act = (run: () => void): void => {
    open.value = false;
    run();
};
const ROW = `ui-row-select flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-1.5 text-left active:bg-overlay`;
</script>

<template>
    <BottomSheet v-model="open" :header="t(`browsers.phoneBar.tabs`)">
        <div class="flex flex-col gap-0.5">
            <template v-for="item in items" :key="item.key">
                <p v-if="item.kind === `label`" class="flex items-center gap-2 px-3 pb-0.5 pt-3 text-xs text-muted">
                    <span v-if="item.group.dot" class="size-1.5 shrink-0 rounded-full" :class="item.group.dot" aria-hidden="true"></span>
                    <span class="min-w-0 truncate">{{ item.group.label }}</span>
                </p>
                <div v-else class="flex items-center">
                    <button
                        type="button"
                        :class="[ROW, item.tab.id === activeId ? `ui-row-select-on` : ``]"
                        :aria-current="item.tab.id === activeId || undefined"
                        @click="act(() => emit(`pick`, item.tab))"
                    >
                        <img v-if="item.tab.favicon !== undefined" :src="item.tab.favicon" alt="" class="size-5 shrink-0 rounded-sm" />
                        <span v-else class="flex w-5 shrink-0 justify-center text-base" :class="item.tab.tint ?? `text-muted`">
                            <Icon :name="item.tab.icon" :spin="item.tab.spin" />
                        </span>
                        <span class="min-w-0 flex-1">
                            <span class="block truncate text-sm text-content">{{ item.tab.label }}</span>
                            <span v-if="item.tab.note" class="block truncate text-xs text-muted">{{ item.tab.note }}</span>
                        </span>
                    </button>
                    <button
                        v-if="item.tab.closable"
                        type="button"
                        :class="ui.iconButton({ size: `xl` })"
                        :aria-label="t(`browsers.phoneBar.closeNamed`, { name: item.tab.label })"
                        @click="emit(`close`, item.tab)"
                    >
                        <Icon name="times" />
                    </button>
                </div>
            </template>
            <div class="mx-3 my-1 border-t border-line-subtle" role="separator" />
            <button type="button" :class="ROW" @click="act(() => emit(`add`))">
                <span class="flex w-5 shrink-0 justify-center text-base text-muted"><Icon name="plus" /></span>
                <span class="min-w-0 flex-1 truncate text-sm text-content">{{ t(`browsers.browsers.newTab`) }}</span>
            </button>
            <button v-for="item in offered" :key="item.key" type="button" :class="ROW" @click="act(() => emit(`launch`, item.key))">
                <span class="flex w-5 shrink-0 justify-center text-base" :class="item.tint ?? `text-muted`"><Icon :name="item.icon" /></span>
                <span class="min-w-0 flex-1 truncate text-sm text-content">{{ item.label }}</span>
            </button>
        </div>
    </BottomSheet>
</template>
