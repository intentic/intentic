<!-- The Overview's rows before their reads have answered: each row's real glyph and name, its answer as a bar, a switch as a
     block. Drawn by each list's own wait (SandboxOverview.vue) and by the page's outline (OverviewOutline.vue), so the two
     cannot differ. -->
<script setup lang="ts">
import type { IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import OverviewSettingRow from "../row/OverviewSettingRow.vue";

const { list } = defineProps<{
    /** Which rows: Simple's answers, Advanced's first list (the same and the fence), or what the second one waits for. */
    list: `answers` | `agents` | `machine`;
}>();

const t = useT();
const sandbox = useSandbox();
const { canShip } = useTier();
// A hosted sandbox has no sleep of its own to set (SandboxSleepRow.vue).
const hosted = computed(() => (sandbox.active.value?.hosted ?? null) !== null);

interface Row {
    readonly icon: IconName;
    readonly label: string;
    readonly width: string;
    readonly toggle?: boolean;
}

const answers = computed((): Row[] => [
    { icon: `sparkles`, label: t(`sandbox.mode.howItRuns`), width: `w-16` },
    { icon: `shield`, label: t(`sandbox.sandboxNav.guardrails`), width: `w-32` },
    ...(canShip.value ? [{ icon: `plug` as const, label: t(`sandbox.sandboxOverview.reach`), width: `w-24` }] : []),
]);
const rows = computed((): Row[] => {
    if (list === `machine`) {
        return hosted.value ? [] : [{ icon: `moon`, label: t(`sandbox.sandboxOverview.sleepRow`), width: `w-20`, toggle: canShip.value }];
    }
    return list === `answers` ? answers.value : [...answers.value, { icon: `lock`, label: t(`sandbox.networkFence.rowLabel`), width: `w-28` }];
});
</script>

<template>
    <OverviewSettingRow v-for="row in rows" :key="row.label" :icon="row.icon" :label="row.label" aria-hidden="true">
        <span class="skeleton block h-2.5 max-w-full" :class="row.width" />
        <template v-if="row.toggle" #action><span class="skeleton block h-4.5 w-8 rounded-full" /></template>
    </OverviewSettingRow>
</template>
