<script setup lang="ts">
import { formatClock, formatDateTime } from "@intentic/ui/format";
import { computed } from "vue";

// WHEN A ROW HAPPENED, told to a pointer on the row and nothing at rest (`.chat-clock` in chat.css, lit by tellTimes.ts): the
// wall-clock minute, the date one more hover away. It keeps its place while unseen, so showing it moves nothing. A row with
// no stamp (recorded before rows had one) draws nothing.
const props = defineProps<{ at: number | undefined }>();

const when = computed(() =>
    props.at === undefined ? undefined : { clock: formatClock(props.at), exact: formatDateTime(props.at), iso: new Date(props.at).toISOString() },
);
</script>

<template>
    <time v-if="when" class="chat-clock shrink-0 text-2xs whitespace-nowrap text-subtle tabular-nums" :datetime="when.iso" v-tooltip.top="when.exact">{{
        when.clock
    }}</time>
</template>
