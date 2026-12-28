<!-- A hook set a turn found, held until the owner says yes to that exact set: what each one runs and when, then what a no means. -->
<script setup lang="ts">
import type { HookRequest } from "@intentic/sandbox-contract/schemas/approvals";
import { Button, Icon, timeAgo } from "@intentic/extension-ui";
import HookSetBody from "../HookSetBody.vue";
import { hookSetSize } from "../hookSet.js";
import { t } from "../i18n.js";
import KindMark from "../rows/KindMark.vue";
import AskCard from "./AskCard.vue";

const { request } = defineProps<{ request: HookRequest; canShip: boolean; dismissing: boolean; approving: boolean }>();
const emit = defineEmits<{ dismiss: []; approve: [] }>();
</script>

<template>
    <AskCard :title="t(`asks.hooksTitle`, { count: hookSetSize(request) }, hookSetSize(request))">
        <template #lead="{ mark }"><KindMark icon="shield" :size="mark" /></template>
        <template #facts><span class="block truncate">{{ t(`approvalsView.hooksFound`) }} {{ timeAgo(request.seenAt) }}</span></template>

        <HookSetBody :request="request" />

        <template #when>{{ t(`asks.hooksNote`) }}</template>
        <template v-if="canShip" #actions>
            <Button class="flex-auto" :label="t(`approvalsView.keepOff`)" size="small" thumb tier="quiet" :disabled="dismissing" @click="emit(`dismiss`)" />
            <Button class="flex-auto" :label="t(`approvalsView.letThemRun`)" size="small" thumb tier="accent" :disabled="approving" @click="emit(`approve`)">
                <template #icon><Icon name="check" /></template>
            </Button>
        </template>
    </AskCard>
</template>
