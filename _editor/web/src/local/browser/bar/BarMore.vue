<!-- WHAT OF A PAGE'S THERE IS NO ROOM FOR ON THE BAR, listed under one button: all of it, in its order, each with its name. -->
<script setup lang="ts">
import { AnchoredOverlay, type IconName, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { isIconName } from "@intentic/ui/icons";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import type { LocalBrowserBarItem } from "../../../app/environments/localHost";

const { items, of } = defineProps<{ items: readonly LocalBrowserBarItem[]; of: string }>();
const emit = defineEmits<{ press: [item: string, from: Element]; choose: [item: string, choice: string] }>();

const t = useT();
const open = ref(false);
const trigger = useTemplateRef<HTMLElement>(`trigger`);
const waiting = computed(() => items.some((item) => (item.count ?? 0) > 0 || item.tone !== undefined));
const detailOf = (item: LocalBrowserBarItem): string => (item.gauges ?? []).map(({ label, value }) => `${label} ${value}`).join(` · `);
// A reading has a glyph for each of its bars, and no one of its own.
const glyphOf = ({ icon, gauges }: LocalBrowserBarItem): IconName | undefined => {
    const name = icon ?? gauges?.[0]?.icon;
    return name !== undefined && isIconName(name) ? name : undefined;
};
const press = (item: string): void => {
    open.value = false;
    if (trigger.value !== null) {
        emit(`press`, item, trigger.value);
    }
};
const choose = (item: string, choice: string): void => {
    open.value = false;
    emit(`choose`, item, choice);
};
const ROW = `flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-content transition-colors hover:bg-content/5 ui-off`;
</script>

<template>
    <button
        ref="trigger"
        type="button"
        :class="ui.iconButton({ on: open, size: `md`, round: true }, `relative`)"
        aria-haspopup="menu"
        :aria-expanded="open"
        :aria-label="t(`local.browser.pageBarMore`, { name: of })"
        v-tooltip.bottom="open ? undefined : t(`browsers.browsers.more`)"
        @click="open = !open"
    >
        <Icon name="chevron-down" class="text-2xs" />
        <span v-if="waiting" class="absolute end-1 top-1 size-1.5 rounded-full bg-accent" aria-hidden="true"></span>
    </button>
    <AnchoredOverlay v-model="open" :anchor="trigger ?? undefined" side="bottom" cross="end">
        <div class="flex w-60 flex-col gap-0.5 p-1">
            <template v-for="item in items" :key="item.id">
                <template v-if="item.choices">
                    <button
                        v-for="choice in item.choices"
                        :key="choice.id"
                        type="button"
                        :class="ROW"
                        :disabled="item.off"
                        @click="choose(item.id, choice.id)"
                    >
                        <Icon name="check" class="shrink-0 text-2xs text-muted" :class="choice.on ? `` : `invisible`" />
                        <span class="min-w-0 flex-1 truncate">{{ choice.label }}</span>
                    </button>
                </template>
                <button v-else type="button" :class="ROW" :disabled="item.off" @click="press(item.id)">
                    <Icon v-if="glyphOf(item)" :name="glyphOf(item) ?? `ellipsis`" class="shrink-0 text-2xs text-muted" />
                    <span class="flex min-w-0 flex-1 flex-col">
                        <span class="truncate">{{ item.label }}</span>
                        <span v-if="detailOf(item) !== ``" class="truncate text-2xs text-subtle">{{ detailOf(item) }}</span>
                    </span>
                    <span v-if="(item.count ?? 0) > 0" class="shrink-0 text-2xs tabular-nums text-subtle">{{ item.count }}</span>
                </button>
            </template>
        </div>
    </AnchoredOverlay>
</template>
