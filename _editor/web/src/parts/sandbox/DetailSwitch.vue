<script setup lang="ts">
import { SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { type DetailLevel, PAGE_DETAIL } from "./detailLevel";

// The Simple | Advanced pair: the same surface drawn two ways, so pills rather than tabs (SegmentedControl's own rule).
// `label` names what it switches, for a screen reader that meets several. `page`: the switch of a whole page, drawn
// beside its title (pageDetail.ts). A section's own switch on a page that has one draws nothing: the page's decides.

const t = useT();
const level = defineModel<DetailLevel>({ required: true });
const { label, page = false } = defineProps<{ label: string; page?: boolean }>();

const underPage = inject(PAGE_DETAIL, undefined) !== undefined;

const OPTIONS = computed(
    () =>
        [
            { label: t(`sandbox.agentTools.simple`), value: `simple` },
            { label: t(`sandbox.agentTools.advanced`), value: `advanced` },
        ] as const,
);
</script>

<template>
    <SegmentedControl
        v-if="page || !underPage"
        v-model="level"
        :options="OPTIONS"
        size="xs"
        turns
        :data-detail-switch="page ? `page` : `section`"
        :aria-label="t(`sandbox.agentTools.detailOf`, { section: label })"
    />
</template>
