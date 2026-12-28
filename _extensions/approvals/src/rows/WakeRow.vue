<!-- A held automation that starts by itself unless the reader stops it: on its way, not waiting on anyone. -->
<script setup lang="ts">
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import { Button, Code, DisclosureRow } from "@intentic/extension-ui";
import { computed } from "vue";
import { countdownWords } from "../postText";
import { t } from "../i18n.js";
import { wakeFacts, wakeName } from "../useHeldWakes";
import KindMark from "./KindMark.vue";

const { wake, now } = defineProps<{ wake: AutomationApproval; now: number; canShip: boolean; dropping: boolean; starting: boolean; open: boolean }>();
const emit = defineEmits<{ "update:open": [open: boolean]; drop: []; release: [] }>();

const name = computed(() => wakeName(wake));
// "starting…" covers past-due, since the daemon releases on its own coarser tick.
const starts = computed(() => {
    const left = (wake.autoRunAt ?? 0) - now;
    return left <= 0 ? t(`approvalsView.starting`) : t(`approvalsView.startsIn`, { when: countdownWords(left) });
});
</script>

<template>
    <DisclosureRow
        :title="name"
        :description="wakeFacts(wake)"
        :open="open"
        :disabled="!wake.payload"
        controls="under"
        @update:open="(next: boolean) => emit(`update:open`, next)"
    >
        <template #lead="{ mark }"><KindMark icon="clock" :acts-as="wake.actsAs" :size="mark" /></template>
        <template #meta><span class="text-xs text-warning">{{ starts }}</span></template>
        <template v-if="canShip" #control>
            <Button
                :label="t(`approvalsView.cancel`)"
                :aria-label="t(`approvalsView.cancelItem`, { item: name })"
                size="small"
                tier="quiet"
                :disabled="dropping"
                @click="emit(`drop`)"
            />
            <Button
                :label="t(`approvalsView.startNow`)"
                :aria-label="t(`approvalsView.startItem`, { item: name })"
                size="small"
                tier="boring"
                :disabled="starting"
                @click="emit(`release`)"
            />
        </template>
        <template #below><Code :code="wake.payload ?? ``" wrap :clamp-lines="12" /></template>
    </DisclosureRow>
</template>
