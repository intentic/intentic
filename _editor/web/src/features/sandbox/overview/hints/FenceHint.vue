<!-- THE NETWORK FENCE, DRAWN by the dialog's own picture (fence/FenceReach.vue): what the sandbox reaches as it stands now,
     and under it what stands apart from that, a way through or a fence that does not hold. -->
<script setup lang="ts">
import type { EgressStatus } from "@intentic/sandbox-contract/schemas/egress";
import { Icon, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { fenceParts } from "../../../../models/sandbox/devices/egressFlow";
import FenceReach from "../../fence/FenceReach.vue";
import HintCard from "../../../../components/hint/HintCard.vue";

const { status, machine } = defineProps<{ status: EgressStatus | undefined; machine: string }>();

const t = useT();
const fence = computed(() => fenceParts(status));
</script>

<template>
    <HintCard :title="fence.on ? t(`sandbox.overviewHint.fence.on`) : t(`sandbox.overviewHint.fence.off`)">
        <FenceReach :fenced="fence.on" :machine="machine" />
        <ul v-if="fence.on" class="flex flex-col gap-1.5 text-2xs text-muted">
            <li v-if="fence.exceptions" class="flex items-center gap-2"><Icon name="plus" class="shrink-0 text-subtle" aria-hidden="true" />{{ fence.exceptions }}</li>
            <li v-if="fence.tone === `warning` || fence.tone === `danger`" class="flex items-center gap-2">
                <Icon name="exclamation-triangle" class="shrink-0" :class="toneInk(fence.tone)" aria-hidden="true" />
                <span class="inline-block first-letter:uppercase">{{ fence.standing }}</span>
            </li>
        </ul>
    </HintCard>
</template>
