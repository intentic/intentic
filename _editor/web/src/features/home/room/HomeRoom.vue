<!-- HOME: one text area, what was asked of it, and whether it listens. It is the assistant's own chat with its messages put away
     (ChatPane's `room`), on the picture the reader's look wears, so the draft, the files, the models, the voice and every card
     waiting on them are the chat's. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { useRoute, useRouter } from "vue-router";
import { homeTalkQuery } from "../../../lib/routes/homeTalk";
import type { Conversation } from "../../../models/conversations/session/conversation";
import ChatPane from "../../chat/panel/ChatPane.vue";
import ChatPaneEmpty from "../../chat/panel/pane/ChatPaneEmpty.vue";
import HomeEar from "./HomeEar.vue";
import HomeFoot from "./HomeFoot.vue";
import RequestList from "./RequestList.vue";

defineProps<{ conversation: Conversation; held: string | undefined }>();

const t = useT();
const route = useRoute();
const router = useRouter();
</script>

<template>
    <div class="home-room ground-canvas flex min-h-0 flex-1">
        <ChatPane :conversation="conversation" :focused="true" :closable="false" :invite="t(`home.room.ask`)" @talk="router.push({ path: route.path, query: homeTalkQuery() })">
            <template #room="{ first }">
                <RequestList :conversation="conversation" :held="held">
                    <template #empty><ChatPaneEmpty v-bind="first" wordless /></template>
                </RequestList>
            </template>
            <template #ear><HomeEar /></template>
            <template #foot="{ block }"><HomeFoot :block="block" /></template>
        </ChatPane>
    </div>
</template>
