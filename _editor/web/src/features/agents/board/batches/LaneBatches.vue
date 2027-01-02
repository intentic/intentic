<!-- What a lane draws of the work done in batches (view/boardBatches.ts): what is under way, under Active's working turns and
     above Up next; what waits for its hour, as rows of Up next, with the runs automations have booked; under the agents that stand still in Attention, the
     problems that need the reader, what waits on a person and is no chat's, and what a list's agent asks; on a panel under
     those, the problems that can wait; and on one at Finished's foot, what was done on a person's yes. -->
<script setup lang="ts">
import AskCards from "../../../asks/AskCards.vue";
import type { BoardBatches } from "../view/boardBatches";
import type { CardFit } from "../view/boardGrid";
import AheadCard from "./AheadCard.vue";
import BacklogAskCard from "./BacklogAskCard.vue";
import BacklogCard from "./BacklogCard.vue";
import FindingsCard from "./FindingsCard.vue";
import OwedCard from "./OwedCard.vue";
import ScheduledCard from "./ScheduledCard.vue";
import SettledRows from "./SettledRows.vue";
import WaitRows from "./WaitRows.vue";

const { part, batches, fit = `full`, query = ``, matchCase = false, spans = false } = defineProps<{
    part: `running` | `waiting` | `asking` | `canWait` | `settled`;
    batches: BoardBatches;
    fit?: CardFit;
    // The board's search, while there is one: the asks and findings it kept mark it.
    query?: string;
    matchCase?: boolean;
    // The lane sets its cards two abreast.
    spans?: boolean;
}>();
const emit = defineEmits<{ open: [conversationId: string] }>();
const { asks, owed, wait, asking, running, waiting, findings, scheduled, ahead, settled, now } = batches;
</script>

<template>
    <div v-if="part === `waiting`" class="flex flex-col gap-px">
        <AheadCard v-if="ahead.length > 0" :rows="ahead" :fit="fit" :now="now" />
        <FindingsCard v-if="findings !== undefined" :findings="findings" :fit="fit" :now="now" />
        <BacklogCard v-for="backlog in waiting" :key="backlog.id" :backlog="backlog" row :fit="fit" :now="now" @open="(id) => emit(`open`, id)" />
        <ScheduledCard v-if="scheduled.length > 0" :runs="scheduled" :fit="fit" :now="now" />
    </div>
    <template v-else-if="part === `asking`">
        <OwedCard v-if="owed.length > 0" :rows="owed" :fit="fit" :now="now" :query="query" :match-case="matchCase" />
        <AskCards v-if="asks.length > 0" :asks="asks" :fit="fit" :query="query" :match-case="matchCase" :spans="spans" />
        <BacklogAskCard v-for="backlog in asking" :key="backlog.id" :backlog="backlog" :fit="fit" @open="(id) => emit(`open`, id)" />
    </template>
    <WaitRows v-else-if="part === `canWait`" :rows="wait" :fit="fit" :now="now" />
    <SettledRows v-else-if="part === `settled`" :rows="settled" :fit="fit" :now="now" />
    <div v-else-if="running.length > 0" class="flex flex-col gap-4" data-backlog-running>
        <BacklogCard v-for="backlog in running" :key="backlog.id" :backlog="backlog" :fit="fit" :now="now" @open="(id) => emit(`open`, id)" />
    </div>
</template>
