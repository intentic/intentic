<script setup lang="ts">
import type { S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { formatClock, formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { deliveryMark } from "../../../models/messages/messagesView";

// WHEN A SENT MESSAGE WENT AND HOW IT STANDS, in the margin beside it: a clock while it waits to be delivered, one tick
// once the contact's sandbox took it, two once the contact read it. What needs a look is also said in words under the
// message (ChatMessage).

const props = defineProps<{ message: S2sThreadMessage; read: boolean }>();

const t = useT();
const mark = computed(() => deliveryMark(props.message));
const label = computed(() => t(props.read ? `sandbox.messages.delivery.read` : `sandbox.messages.delivery.sent`));
</script>

<template>
    <span
        class="flex shrink-0 items-baseline gap-1 text-2xs whitespace-nowrap tabular-nums"
        :class="mark === `undelivered` ? `text-danger` : `text-subtle`"
        :data-delivery="read ? `read` : mark"
    >
        <time :title="formatDateTime(message.sentAt)">{{ formatClock(message.sentAt) }}</time>
        <Icon v-if="mark === `undelivered`" name="exclamation-triangle" />
        <Icon v-else-if="mark === `queued`" name="clock" />
        <span v-else-if="mark === `sent`" class="flex items-baseline" :class="read ? `text-link` : ``" role="img" :aria-label="label" v-tooltip.top="label">
            <Icon name="check" />
            <Icon v-if="read" name="check" class="-ml-2" />
        </span>
    </span>
</template>
