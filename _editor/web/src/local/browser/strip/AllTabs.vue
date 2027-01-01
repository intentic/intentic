<!-- EVERYTHING THAT IS OPEN, BY NAME: a press beside the + once there are more tabs than the strip has room to name, and under
     it a list of them, this strip's first and then the others'. Its field has the keyboard, which the list is gone through
     with; one picked is gone to wherever it is. -->
<script setup lang="ts">
import { AnchoredOverlay, SearchBar, ui, vMiddleclick } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, shallowRef, useId, useTemplateRef, watch } from "vue";
import type { StripTab } from "../../../features/browsers/stripTab";
import AccountMark from "../../../features/browsers/strip/AccountMark.vue";
import TabMark from "../../../features/browsers/strip/TabMark.vue";
import { joinBar } from "./barPanels";
import { foundTabs } from "./foundTabs";

const { tabs, activeId, elsewhere, crowded } = defineProps<{
    tabs: readonly StripTab[];
    activeId: string | undefined;
    /** The other strips' tabs, asked for as the list opens. */
    elsewhere: () => Promise<readonly StripTab[]>;
    crowded: boolean;
}>();
const emit = defineEmits<{ pick: [tab: StripTab]; close: [tab: StripTab] }>();

const t = useT();
const open = ref(false);
const trigger = useTemplateRef<HTMLButtonElement>(`trigger`);
const panel = useTemplateRef<HTMLElement>(`panel`);
const field = useTemplateRef<{ focus: () => void }>(`field`);
const arrive = joinBar(`tabs`, {
    up: () => open.value,
    pressed: () => open.value,
    show: () => (open.value = true),
    hide: () => (open.value = false),
    surface: () => panel.value,
});

const text = ref(``);
const others = shallowRef<readonly StripTab[]>([]);
const here = computed(() => foundTabs(tabs, text.value));
const there = computed(() => foundTabs(others.value, text.value));
const rows = computed(() => [...here.value, ...there.value]);
const at = ref(0);
watch(open, async (now) => {
    if (!now) {
        return;
    }
    [text.value, others.value] = [``, []];
    at.value = Math.max(
        0,
        tabs.findIndex((tab) => tab.id === activeId),
    );
    await nextTick();
    field.value?.focus();
    others.value = await elsewhere();
});
watch(text, () => (at.value = 0));
watch(rows, (now) => (at.value = Math.min(at.value, Math.max(0, now.length - 1))));

const listId = useId();
const idOf = (index: number): string => `${listId}-${index}`;
watch(at, async (index) => {
    await nextTick();
    document.getElementById(idOf(index))?.scrollIntoView({ block: `nearest` });
});
const pick = (tab: StripTab | undefined): void => {
    if (tab !== undefined) {
        open.value = false;
        emit(`pick`, tab);
    }
};
// Another strip's tab is gone to, and closed there.
const closes = (tab: StripTab, index: number): boolean => index < here.value.length && tab.closable;
const close = (tab: StripTab, index: number): void => {
    if (closes(tab, index)) {
        emit(`close`, tab);
    }
};
const STEPS: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };
const onKey = (event: KeyboardEvent): void => {
    const step = STEPS[event.key];
    const count = rows.value.length;
    if (step !== undefined && count > 0) {
        event.preventDefault();
        at.value = (at.value + step + count) % count;
    } else if (event.key === `Enter`) {
        event.preventDefault();
        pick(rows.value[at.value]);
    }
};
</script>

<template>
    <button
        v-if="crowded || open"
        ref="trigger"
        type="button"
        :class="ui.iconButton({ size: `md`, round: true, on: open }, `self-center`)"
        aria-haspopup="dialog"
        :aria-expanded="open"
        :aria-label="t(`local.browser.allTabs.title`)"
        v-tooltip.bottom="open ? undefined : t(`local.browser.allTabs.title`)"
        @pointerenter="arrive"
        @click="open = !open"
    >
        <Icon name="chevron-down" class="text-2xs" />
    </button>
    <AnchoredOverlay v-model="open" :anchor="trigger ?? undefined" side="bottom" cross="start" restore-focus>
        <div ref="panel" class="flex w-80 flex-col">
            <SearchBar
                ref="field"
                v-model="text"
                :placeholder="t(`local.browser.allTabs.find`)"
                :aria-label="t(`local.browser.allTabs.find`)"
                :aria-controls="listId"
                :aria-activedescendant="rows.length === 0 ? undefined : idOf(at)"
                @keydown="onKey"
            />
            <div
                :id="listId"
                role="listbox"
                :aria-label="t(`local.browser.allTabs.title`)"
                class="flex max-h-[min(28rem,60vh)] scroll-py-1 flex-col gap-px overflow-y-auto p-1"
            >
                <template v-for="(tab, index) in rows" :key="tab.id">
                    <p v-if="index === here.length" role="presentation" class="px-2 pb-1 pt-2 text-2xs text-subtle">
                        {{ t(`local.browser.allTabs.elsewhere`) }}
                    </p>
                    <div
                        :id="idOf(index)"
                        role="option"
                        :aria-selected="index === at"
                        class="group/row flex h-8 shrink-0 cursor-pointer items-center gap-2.5 rounded-md pl-2 pr-1 text-xs"
                        :class="index === at ? `bg-content/8` : ``"
                        v-middleclick="() => close(tab, index)"
                        @pointermove="at = index"
                        @click="pick(tab)"
                    >
                        <TabMark :tab="tab" />
                        <AccountMark v-if="tab.account" :account="tab.account" class="-ml-1" />
                        <span class="min-w-0 flex-1 truncate" :class="tab.id === activeId ? `font-medium text-content` : `text-content`">{{
                            tab.label
                        }}</span>
                        <span v-if="tab.account" class="sr-only">, {{ tab.account.name }}</span>
                        <button
                            v-if="closes(tab, index)"
                            type="button"
                            tabindex="-1"
                            :class="ui.iconButton({ size: `xs`, round: true }, index === at ? `` : `opacity-0`)"
                            :aria-label="t(`browsers.browsers.closeTab`)"
                            @click.stop="close(tab, index)"
                        >
                            <Icon name="times" class="text-3xs" />
                        </button>
                    </div>
                </template>
                <p v-if="rows.length === 0" class="px-2 py-3 text-center text-xs text-muted">{{ t(`local.browser.allTabs.none`) }}</p>
            </div>
        </div>
    </AnchoredOverlay>
</template>
