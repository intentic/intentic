<!-- ONE THING A PAGE HAS ON THE BAR, after its address: pressed, read or chosen from (barLayout.ts says how much of it there is
     room for). The page says what it is; it is drawn here with this browser's own controls and glyphs, and what it opens is
     drawn by the page, under it. A glyph this browser does not know is not drawn: its name stands there instead. -->
<script setup lang="ts">
import { type IconName, Meter, Picker, SegmentedControl, StatusBadge, type StatusVariant, type Tip, toneInk, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { isIconName } from "@intentic/ui/icons";
import { computed, useTemplateRef } from "vue";
import type { LocalBrowserBarItem } from "../../../app/environments/localHost";
import ViewBadgeChip from "../../../workbench/views/ViewBadgeChip.vue";

const { item, unfolded } = defineProps<{
    item: LocalBrowserBarItem;
    /** There is room for its name, or for its choices side by side. */
    unfolded: boolean;
}>();
const emit = defineEmits<{ press: [from: Element]; choose: [choice: string] }>();

const TONES = { good: `success`, warn: `warning`, bad: `danger` } as const satisfies Record<NonNullable<LocalBrowserBarItem[`tone`]>, StatusVariant>;

const glyphOf = (icon: string | undefined): IconName | undefined => (icon !== undefined && isIconName(icon) ? icon : undefined);
const glyph = computed(() => glyphOf(item.icon));
const gauges = computed(() => item.gauges ?? []);
const isTold = computed(() => item.tone !== undefined && unfolded);
const isNamed = computed(() => glyph.value === undefined || (item.named === true && unfolded));
const options = computed(() => (item.choices ?? []).map(({ id, label }) => ({ value: id, label })));
const chosen = computed({
    get: () => item.choices?.find((choice) => choice.on === true)?.id ?? ``,
    set: (choice) => emit(`choose`, choice),
});
const tip = computed<Tip | string | undefined>(() => {
    const title = item.title ?? item.label;
    if (gauges.value.length > 0) {
        return { title, rows: gauges.value.map(({ label, value }) => ({ label, value })) };
    }
    return item.title === undefined && (isNamed.value || isTold.value) ? undefined : title;
});
const button = useTemplateRef<HTMLElement>(`button`);
const press = (): void => {
    if (button.value !== null) {
        emit(`press`, button.value);
    }
};
const QUIET = `flex h-7 min-w-0 shrink-0 items-center overflow-hidden rounded-full transition-colors ui-off`;
</script>

<template>
    <template v-if="options.length > 0">
        <SegmentedControl v-if="unfolded" v-model="chosen" :options="options" size="xs" class="mx-1 shrink-0" :aria-label="item.label" />
        <Picker v-else v-model="chosen" :options="options" variant="ghost" class="shrink-0" :disabled="item.off" :aria-label="item.label" />
    </template>
    <button
        v-else-if="gauges.length > 0"
        ref="button"
        type="button"
        :class="[QUIET, item.on === true ? `bg-content/8 text-content` : `text-muted hover:bg-content/5 hover:text-content`]"
        class="gap-3 px-2.5"
        :disabled="item.off"
        aria-haspopup="dialog"
        :aria-label="item.label"
        v-tooltip.bottom="tip"
        @click="press"
    >
        <span v-for="gauge in gauges" :key="gauge.label" class="inline-flex shrink-0 items-center gap-1.5">
            <Icon v-if="glyphOf(gauge.icon)" :name="glyphOf(gauge.icon) ?? `info-circle`" class="text-2xs" aria-hidden="true" />
            <Meter :value="gauge.full / 100" tone="muted" class="w-6" />
            <span class="sr-only">{{ gauge.label }} {{ gauge.value }}</span>
        </span>
    </button>
    <button
        v-else-if="isTold && item.tone"
        ref="button"
        type="button"
        :class="QUIET"
        class="px-1.5 hover:bg-content/5"
        :disabled="item.off"
        v-tooltip.bottom="tip"
        @click="press"
    >
        <StatusBadge :variant="TONES[item.tone]" size="xs" class="max-w-56 min-w-0" v-bind="glyph === undefined ? {} : { icon: glyph }">
            <span class="truncate">{{ item.label }}</span>
        </StatusBadge>
    </button>
    <button
        v-else-if="isNamed"
        ref="button"
        type="button"
        :class="
            ui.textButton(
                { tone: `quiet`, flush: true },
                `h-7 shrink-0 overflow-hidden rounded-full px-2.5 hover:bg-content/5`,
                item.on === true && `bg-content/8`,
            )
        "
        :disabled="item.off"
        :aria-pressed="item.on === true ? true : undefined"
        v-tooltip.bottom="tip"
        @click="press"
    >
        <Icon v-if="glyph" :name="glyph" class="shrink-0 text-2xs" :class="item.on === true && !item.off && `text-content`" />
        <span class="max-w-40 truncate" :class="item.on === true && !item.off && `text-content`">{{ item.label }}</span>
        <span v-if="(item.count ?? 0) > 0" class="shrink-0 text-2xs tabular-nums text-subtle">{{ item.count }}</span>
    </button>
    <button
        v-else-if="glyph"
        ref="button"
        type="button"
        :class="ui.iconButton({ size: `md`, round: true, on: item.on === true }, `relative`)"
        :disabled="item.off"
        :aria-label="item.label"
        :aria-pressed="item.on === true ? true : undefined"
        v-tooltip.bottom="tip"
        @click="press"
    >
        <Icon :name="glyph" class="text-xs" :class="item.tone === undefined ? `` : toneInk(TONES[item.tone])" />
        <ViewBadgeChip
            v-if="(item.count ?? 0) > 0"
            :badge="{ count: item.count ?? 0 }"
            class="absolute -end-0.5 -top-0.5 text-3xs"
            aria-hidden="true"
        />
    </button>
</template>
