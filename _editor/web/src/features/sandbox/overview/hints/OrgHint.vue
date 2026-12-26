<!-- WHAT BELONGING TO AN ORGANISATION COMES TO, DRAWN: what is its to decide on one side, what stays yours on the other. -->
<script setup lang="ts">
import { Icon, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { AREA_GOOD, FIGURE } from "../../../../components/explainerAtoms";
import HintCard from "../../../../components/hint/HintCard.vue";

const { org } = defineProps<{ org: string }>();

const t = useT();
const sides = computed((): readonly { readonly key: string; readonly icon: IconName; readonly name: string; readonly what: string; readonly yours: boolean }[] => [
    { key: `org`, icon: `users`, name: org, what: t(`organisations.overview.theirs`), yours: false },
    { key: `you`, icon: `user`, name: t(`organisations.overview.you`), what: t(`organisations.overview.yours`), yours: true },
]);
</script>

<template>
    <HintCard :title="t(`organisations.overview.title`, { org })">
        <figure :class="FIGURE">
            <div class="flex items-stretch gap-1.5">
                <div
                    v-for="side in sides"
                    :key="side.key"
                    class="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-md px-2 py-2 text-center text-2xs leading-tight"
                    :class="side.yours ? AREA_GOOD : `border border-line bg-card text-content`"
                >
                    <Icon :name="side.icon" class="text-sm" aria-hidden="true" />
                    <span class="max-w-full truncate font-medium">{{ side.name }}</span>
                    <span class="text-muted">{{ side.what }}</span>
                </div>
            </div>
        </figure>
        <p class="m-0 text-muted">{{ t(`organisations.overview.ask`) }}</p>
    </HintCard>
</template>
