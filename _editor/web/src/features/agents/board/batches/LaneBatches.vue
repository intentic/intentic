<!-- What a lane draws of the work done in batches (view/boardBatches.ts): what is under way, leading Active; what waits for its
     hour, as rows of Up next; what a list's agent asks, under the agents that stand still in Attention. -->
<script setup lang="ts">
import type { BoardBatches } from "../view/boardBatches";
import type { CardFit } from "../view/boardGrid";
import BacklogAskCard from "./BacklogAskCard.vue";
import BacklogCard from "./BacklogCard.vue";
import FindingsCard from "./FindingsCard.vue";

const { part, batches, fit = `full` } = defineProps<{ part: `running` | `waiting` | `asking`; batches: BoardBatches; fit?: CardFit }>();
const emit = defineEmits<{ open: [conversationId: string] }>();
const { asking, running, waiting, findings, now } = batches;
</script>

<template>
    <div v-if="part === `waiting`" class="flex flex-col gap-px">
        <FindingsCard v-if="findings !== undefined" :findings="findings" :fit="fit" :now="now" />
        <BacklogCard v-for="backlog in waiting" :key="backlog.id" :backlog="backlog" row :fit="fit" :now="now" @open="(id) => emit(`open`, id)" />
    </div>
    <template v-else-if="part === `asking`">
        <BacklogAskCard v-for="backlog in asking" :key="backlog.id" :backlog="backlog" :fit="fit" @open="(id) => emit(`open`, id)" />
    </template>
    <div v-else-if="running.length > 0" class="flex flex-col gap-4 pb-6">
        <BacklogCard v-for="backlog in running" :key="backlog.id" :backlog="backlog" :fit="fit" :now="now" @open="(id) => emit(`open`, id)" />
    </div>
</template>
