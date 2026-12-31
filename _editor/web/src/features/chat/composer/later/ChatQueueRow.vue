<!-- One of several messages that wait, in the list its dock line opens into (ChatQueue): two lines of its words, what goes with them, and its door. -->
<script setup lang="ts">
import type { QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { Icon, SwipeRow, useDevice } from "@intentic/ui";
import { computed } from "vue";
import ChatImageThumb from "../../transcript/attachments/ChatImageThumb.vue";
import ChatQueueDoor from "./ChatQueueDoor.vue";
import { filesOf, fromOf, picturesOf, swipeOf, wordsOf } from "./queuedWords";

const { message } = defineProps<{ message: QueuedMessage; takesBack: boolean }>();
const emit = defineEmits<{ take: [] }>();

const { coarse } = useDevice();
const files = computed(() => filesOf(message));
const from = computed(() => fromOf(message));
</script>

<template>
    <SwipeRow v-bind="coarse && takesBack ? { action: swipeOf(message) } : {}" @commit="emit(`take`)">
        <!-- Its own ground: under a thumb it slides off the swipe's. -->
        <div class="flex items-start gap-2 bg-(--chat-dock-fill) py-1.5 pr-2 pl-(--chat-card-inset)" data-queue-row>
            <div class="min-w-0 flex-1">
                <p class="line-clamp-2 text-xs break-words text-content" v-tooltip.top.overflow="wordsOf(message)">{{ wordsOf(message) }}</p>
                <p v-if="from !== undefined" class="text-subtle">{{ from }}</p>
                <p v-if="message.text && files.length > 0" class="truncate text-subtle"><Icon name="file" /> {{ files.join(`, `) }}</p>
            </div>
            <ChatImageThumb v-for="picture in picturesOf(message)" :key="picture.path" :src="picture.previewUrl" :alt="picture.name" size="h-8 w-8" />
            <!-- On the first line of the words, as the line's own presses stand on its title's. -->
            <span v-if="takesBack" class="-my-1 flex shrink-0"><ChatQueueDoor :message="message" @click="emit(`take`)" /></span>
        </div>
    </SwipeRow>
</template>
