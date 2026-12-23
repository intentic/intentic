<!-- The Overview's Settings rows before their reads have answered: each row's real name, its value as bars, the sleep switch as a block. Drawn by the list's own wait (SandboxOverview.vue) and by the page's outline (OverviewOutline.vue), so the two cannot differ. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import OverviewSettingRow from "../OverviewSettingRow.vue";
import { FIXED_VALUE } from "../overviewLook";

const { advanced } = defineProps<{
    /** Whether the page is drawn Advanced: Simple shows the three answers alone. */
    advanced: boolean;
}>();

const t = useT();
const sandbox = useSandbox();
const { canShip } = useTier();
// A hosted sandbox has no sleep of its own to set (SandboxSleepRow.vue).
const hosted = computed(() => (sandbox.active.value?.hosted ?? null) !== null);

interface Setting {
    readonly label: string;
    readonly widths: readonly string[];
    readonly toggle?: boolean;
}

// Each row's value as the width of its bar, its lines as the count of them: the rows a sandbox on its owner's computer shows.
const answers = computed((): Setting[] => [
    { label: t(`sandbox.mode.howItRuns`), widths: [`w-40`] },
    { label: t(`sandbox.sandboxNav.guardrails`), widths: [`w-48`] },
    ...(canShip.value ? [{ label: t(`sandbox.sandboxOverview.reach`), widths: [`w-24`] }] : []),
]);
const rest = computed((): Setting[] => [
    { label: t(`sandbox.sandboxOverview.resources`), widths: [`w-36`] },
    ...(hosted.value ? [] : [{ label: t(`sandbox.sandboxOverview.sleep`), widths: [`w-56`, `w-40`], toggle: canShip.value }]),
    { label: t(`sandbox.networkFence.rowLabel`), widths: [`w-52`] },
]);
const settings = computed(() => (advanced ? [...answers.value, ...rest.value] : answers.value));
</script>

<template>
    <OverviewSettingRow v-for="row in settings" :key="row.label" :label="row.label" aria-hidden="true">
        <span :class="FIXED_VALUE">
            <span v-for="width in row.widths" :key="width" class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 max-w-full" :class="width" /></span>
        </span>
        <template v-if="row.toggle" #action><span class="skeleton block h-5 w-9 rounded-full" /></template>
    </OverviewSettingRow>
</template>
