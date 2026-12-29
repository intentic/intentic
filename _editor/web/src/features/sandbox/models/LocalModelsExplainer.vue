<script setup lang="ts">
import { Icon, type IconName, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { AREA_GOOD, FIGURE } from "../../../components/explainerAtoms";

// The (i) beside "Local models": what running a model here gives up and what it gives, against the accounts on every other
// tile. Two columns read across, four things a reader weighs, the local one tinted; nothing about windows or memory, which
// are the Advanced half's (local/MemoryExplainer.vue).

const t = useT();
const { label } = defineProps<{ label: string }>();

interface Weighed {
    readonly key: string;
    readonly account: { readonly icon: IconName; readonly text: string };
    readonly local: { readonly icon: IconName; readonly text: string };
}
const weighed = computed((): readonly Weighed[] => [
    {
        key: `cost`,
        account: { icon: `credit-card`, text: t(`connect.localModels.explainer.costAccount`) },
        local: { icon: `gift`, text: t(`connect.localModels.explainer.costLocal`) },
    },
    {
        key: `words`,
        account: { icon: `cloud-upload`, text: t(`connect.localModels.explainer.wordsAccount`) },
        local: { icon: `lock`, text: t(`connect.localModels.explainer.wordsLocal`) },
    },
    {
        key: `net`,
        account: { icon: `wifi`, text: t(`connect.localModels.explainer.netAccount`) },
        local: { icon: `check`, text: t(`connect.localModels.explainer.netLocal`) },
    },
    {
        key: `speed`,
        account: { icon: `bolt`, text: t(`connect.localModels.explainer.speedAccount`) },
        local: { icon: `clock`, text: t(`connect.localModels.explainer.speedLocal`) },
    },
]);
const CELL = `flex min-w-0 items-center gap-1.5 text-2xs`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`connect.localModels.explainer.title`) }}</p>
            <figure :class="FIGURE">
                <!-- One set of rows under both columns, so a line that wraps in one keeps its pair beside it. -->
                <div class="grid grid-cols-2 gap-x-1.5 gap-y-2">
                    <div class="row-span-5 grid min-w-0 grid-rows-subgrid rounded-md border border-line bg-card p-2">
                        <span class="flex items-center gap-1.5 font-medium text-content"><Icon name="cloud" class="text-subtle" />{{ t(`connect.localModels.explainer.account`) }}</span>
                        <span v-for="{ key, account } in weighed" :key="key" :class="CELL" class="text-muted"><Icon :name="account.icon" class="shrink-0 text-subtle" />{{ account.text }}</span>
                    </div>
                    <div :class="AREA_GOOD" class="row-span-5 grid min-w-0 grid-rows-subgrid rounded-md p-2">
                        <span class="flex items-center gap-1.5 font-medium text-content"><Icon name="cpu" class="text-subtle" />{{ t(`connect.localModels.explainer.local`) }}</span>
                        <span v-for="{ key, local } in weighed" :key="key" :class="CELL" class="text-content"><Icon :name="local.icon" class="shrink-0 text-subtle" />{{ local.text }}</span>
                    </div>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
