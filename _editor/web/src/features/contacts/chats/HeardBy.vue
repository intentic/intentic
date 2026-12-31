<!-- Which chats here heard a message, under it: each by its name and how it stands, a press opening it; and one it did not get into, with why. -->
<script setup lang="ts">
import type { S2sHeardBy } from "@intentic/sandbox-contract/schemas/s2s";
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { namedChat } from "../../../models/contacts/chats/chatsHere";
import { showById } from "../../../models/fleet/useAgents-actions";

const { heardBy } = defineProps<{ heardBy: readonly S2sHeardBy[] }>();

const t = useT();
const heard = computed(() => heardBy.filter(({ how }) => how !== `held`).map(({ chat }) => namedChat(chat)));
const missed = computed(() =>
    heardBy
        .filter(({ how }) => how === `held`)
        .map(({ chat, reason }) => ({ id: chat, words: [t(`sandbox.contacts.follows.missed`, { chat: namedChat(chat).title }), reason].filter((part) => part !== undefined).join(` · `) })),
);
</script>

<template>
    <div class="flex max-w-full min-w-0 flex-col gap-1 text-2xs text-subtle" data-heard-by>
        <p v-if="heard.length > 0" class="flex max-w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span class="shrink-0">{{ t(`sandbox.contacts.follows.heardBy`) }}</span>
            <button
                v-for="chat in heard"
                :key="chat.id"
                type="button"
                :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true }, `max-w-full min-w-0 font-medium`)"
                :data-heard="chat.id"
                @click="showById(chat.id)"
            >
                <Icon v-if="chat.standing" :name="chat.standing.icon" :spin="chat.standing.spin === true" :class="chat.standing.class" :aria-label="chat.standing.label" />
                <span class="truncate">{{ chat.title }}</span>
            </button>
        </p>
        <p v-for="chat in missed" :key="chat.id" class="flex items-baseline gap-1.5" :data-missed="chat.id">
            <Icon name="exclamation-circle" class="shrink-0 text-warning" />
            <span class="min-w-0 break-words">{{ chat.words }}</span>
        </p>
    </div>
</template>
