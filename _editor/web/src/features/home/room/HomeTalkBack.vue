<!-- The way back to Home from a conversation it shows whole, over the chat's corner (a phone, whose chat fills its width, has it
     above): which conversation it is, where that is not
     the assistant's own. -->
<script setup lang="ts">
import { Icon, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { homeChatOf } from "../../../lib/routes/homeDetour";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { homeConversation } from "../../../models/home/homeChat";

const { conversation, sandboxId } = defineProps<{ conversation: Conversation; sandboxId: string | undefined }>();

const t = useT();
const route = useRoute();
const { sandboxes } = useSandbox();
const box = computed(() => (sandboxId === undefined ? undefined : sandboxes.value.find(({ id }) => id === sandboxId)));
const name = computed(() => (conversation === homeConversation.value ? undefined : [box.value?.name, conversation.title.value].filter(Boolean).join(`: `)));
</script>

<template>
    <RouterLink
        :to="homeChatOf(route)"
        class="touch-target absolute top-2 left-2 z-20 flex h-8 max-w-[min(24rem,30%)] items-center gap-2 rounded-full bg-overlay/85 pr-3.5 pl-2.5 text-xs text-muted shadow-(--ui-drop) backdrop-blur-sm transition-colors hover:text-content max-md:static max-md:m-2 max-md:max-w-[calc(100%-1rem)] max-md:self-start"
        :aria-label="t(`home.room.back`)"
        data-home-back
    >
        <Icon name="arrow-left" class="shrink-0 text-2xs" />
        <SandboxLogo v-if="box" :size="16" :image="box.image ?? null" :name="box.name" />
        <span class="truncate">{{ name ?? t(`home.room.back`) }}</span>
    </RouterLink>
</template>
