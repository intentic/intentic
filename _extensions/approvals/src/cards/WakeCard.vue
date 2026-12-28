<!-- An automation set to ask first, held at the door with what set it off. One that starts by itself is a row on its way. -->
<script setup lang="ts">
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import { Button, Code, Icon } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "../i18n.js";
import KindMark from "../rows/KindMark.vue";
import { wakeFacts, wakeName } from "../useHeldWakes";
import AskCard from "./AskCard.vue";

const { wake } = defineProps<{ wake: AutomationApproval; canShip: boolean; dropping: boolean; starting: boolean }>();
const emit = defineEmits<{ drop: []; release: [] }>();
const name = computed(() => wakeName(wake));
</script>

<template>
    <AskCard :title="name">
        <template #lead="{ mark }"><KindMark icon="clock" :acts-as="wake.actsAs" :size="mark" /></template>
        <template #facts>{{ wakeFacts(wake) }}</template>

        <Code v-if="wake.payload" :code="wake.payload" wrap :clamp-lines="6" class="max-w-read" />

        <template v-if="canShip" #actions>
            <Button
                class="flex-auto"
                :label="t(`approvalsView.reject2`)"
                :aria-label="t(`approvalsView.reject`, { item: name })"
                size="small"
                thumb
                tier="quiet"
                tone="danger"
                :disabled="dropping"
                @click="emit(`drop`)"
            />
            <Button
                class="flex-auto"
                :label="t(`approvalsView.approve`)"
                :aria-label="t(`approvalsView.approveItem`, { item: name })"
                size="small"
                thumb
                tier="accent"
                :disabled="starting"
                @click="emit(`release`)"
            >
                <template #icon><Icon name="check" /></template>
            </Button>
        </template>
    </AskCard>
</template>
