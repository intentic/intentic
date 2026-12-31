<!-- HOME: one text area, what was asked of it, and whether it listens. It is the assistant's own chat with its messages put away
     (ChatPane's `room`), on the picture the reader's look wears, so the draft, the files, the models, the voice and every card
     waiting on them are the chat's. -->
<script setup lang="ts">
import { computed } from "vue";
import { useT } from "@intentic/ui/i18n";
import { useRoute, useRouter } from "vue-router";
import { homeTalkQuery } from "../../../lib/routes/homeTalk";
import { isAssistantAlone } from "../../../lib/routes/placeTab";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { ownSandboxes } from "../../../models/home/assistantSandbox";
import DuskLight from "../../../skins/DuskLight.vue";
import { duskWorn } from "../../../skins/lastLight";
import { useSkin } from "../../../skins/useSkin";
import { useWallpaper } from "../../../skins/useWallpaper";
import ChatPane from "../../chat/panel/ChatPane.vue";
import ChatPaneEmpty from "../../chat/panel/pane/ChatPaneEmpty.vue";
import HomeEar from "./HomeEar.vue";
import HomeFoot from "./HomeFoot.vue";
import AssistantOffer from "./offer/AssistantOffer.vue";
import RequestList from "./RequestList.vue";
import { ROOM_PLATES } from "./roomPlates";

defineProps<{ conversation: Conversation; held: string | undefined }>();

const t = useT();
const route = useRoute();
const router = useRouter();
const { skin } = useSkin();
const { wallpaper } = useWallpaper();
const { sandboxes, activeSandboxId } = useSandbox();
// On Intentic OS the page draws the picture itself and lights that (AssistantAlone.vue); this room is a part of it.
// In a sandbox of the reader's own: another person's is no place to be asked about theirs. Not on Intentic OS's desktop, whose
// PC came with a sandbox for this, and whose room is a few lines high.
const offers = computed(() => !isAssistantAlone(route) && ownSandboxes(sandboxes.value).some(({ id }) => id === activeSandboxId.value));
const sun = computed(() => duskWorn(skin.value, wallpaper.value) && !isAssistantAlone(route));
</script>

<template>
    <div class="home-room ground-canvas relative flex min-h-0 flex-1">
        <DuskLight v-if="sun" :plates="ROOM_PLATES" :remember="false" />
        <ChatPane :conversation="conversation" :focused="true" :closable="false" :invite="t(`home.room.ask`)" @talk="router.push({ path: route.path, query: homeTalkQuery() })">
            <template #room="{ first }">
                <RequestList :conversation="conversation" :held="held">
                    <template #empty><ChatPaneEmpty v-bind="first" wordless /></template>
                    <template #last><AssistantOffer v-if="offers" /></template>
                </RequestList>
            </template>
            <template #ear><HomeEar /></template>
            <template #foot="{ block }"><HomeFoot :block="block" /></template>
        </ChatPane>
    </div>
</template>
