<!-- The one line under Home's text area: whether it listens, and the ways on from here. Why Send will not go takes the
     listening's place while something holds it. -->
<script setup lang="ts">
import { Icon, SandboxLogo } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useTier } from "../../../client/sandbox/useTier";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import { homeTalkQuery } from "../../../lib/routes/homeTalk";
import { frameOf, toHome } from "../../../lib/routes/links";
import { isAssistantAlone } from "../../../lib/routes/placeTab";
import { assistantSandbox } from "../../../models/home/assistantSandbox";
import { useWakeListener } from "../../../models/voice/useWakeListener";
import { voiceUnsupported } from "../../../models/voice/useVoiceInput";
import { useWakeNames } from "../../../models/voice/wakeNames";
import { quotedNames, wakeStatus } from "../../../models/voice/wakeStatus";
import HomeDoor from "../../chat/panel/pane/HomeDoor.vue";
import CarriedPhoneDoor from "../../phones/CarriedPhoneDoor.vue";
import { settingsPartPath } from "../../settings/settingsNav";
import AssistantWhose from "./AssistantWhose.vue";
import HomeReach from "./reach/HomeReach.vue";

defineProps<{ block: string | undefined }>();

const t = useT();
const route = useRoute();
const router = useRouter();
const { homeOnly } = useTier();
const { messages } = usePaneView();
const { activeSandboxId } = useSandbox();
// In another sandbox's assistant, the way to the reader's own. Intentic OS's desktop has its own (AssistantWhose.vue), and a
// phone comes here from the list that has it first (HomeSandboxes.vue).
const assistantElsewhere = computed(() =>
    homeOnly.value || isAssistantAlone(route) || assistantSandbox.value?.id === activeSandboxId.value ? undefined : assistantSandbox.value,
);

const listener = useWakeListener();
const now = useNow(() => listener.pausedUntil.value !== undefined, 30_000);
const status = computed(() => wakeStatus(listener, now.value));
const { names } = useWakeNames();
const words = computed(() => names.value?.map(({ word }) => word) ?? []);
const heard = computed(() => quotedNames(words.value));
const hears = computed(() => listener.phase.value === `listening` && listener.readiness.value.state === `ready`);
const says = computed(() => {
    if (status.value === undefined) {
        return t(`home.room.listen`, { word: heard.value });
    }
    return hears.value && words.value.length > 0 && listener.mode.value === `wake` ? t(`home.room.sayName`, { word: heard.value }) : status.value.label;
});
const press = (): void => {
    if (status.value?.press === `settings`) {
        void router.push(settingsPartPath(`voice`));
        return;
    }
    if (status.value?.press === `resume`) {
        listener.resume();
        return;
    }
    listener.setEnabled(status.value === undefined);
};
</script>

<template>
    <div class="home-tray flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 self-stretch rounded-full px-3.5 text-2xs text-subtle max-md:min-h-11" data-home-foot>
        <p v-if="block !== undefined" class="min-w-0 truncate text-warning" role="status">{{ block }}</p>
        <button
            v-else-if="voiceUnsupported() === undefined && (words.length > 0 || listener.enabled.value)"
            type="button"
            role="switch"
            :aria-checked="listener.enabled.value"
            class="touch-target flex min-w-0 items-center gap-1.5 whitespace-nowrap transition-colors hover:text-content"
            :class="status?.tone === `warning` ? 'text-warning' : hears ? 'text-content' : ''"
            v-tooltip.top="status?.tone === `warning` ? status.detail : undefined"
            @click="press"
        >
            <Icon name="microphone" class="shrink-0 text-2xs" :class="{ 'text-primary-500': hears }" /><span class="truncate">{{ says }}</span>
        </button>
        <span class="ml-auto flex min-w-0 items-center gap-4">
            <HomeReach v-if="!homeOnly" />
            <RouterLink
                v-if="assistantElsewhere !== undefined"
                :to="toHome(assistantElsewhere.id)"
                class="touch-target flex min-w-0 items-center gap-1.5 whitespace-nowrap transition-colors hover:text-content max-md:hidden"
                data-home-assistant
            >
                <SandboxLogo :size="16" :image="assistantElsewhere.image" :name="assistantElsewhere.name" class="shrink-0" />{{ t(`home.section.homeConversation`) }}
            </RouterLink>
            <RouterLink v-if="messages.length > 0" :to="{ path: route.path, query: homeTalkQuery() }" class="touch-target whitespace-nowrap transition-colors hover:text-content">{{
                t(`home.room.conversation`)
            }}</RouterLink>
            <CarriedPhoneDoor v-if="homeOnly" />
            <AssistantWhose v-else-if="isAssistantAlone(route)" />
            <!-- Beside the sandbox's own rail the reader is inside it already. -->
            <HomeDoor v-else-if="frameOf(route) === `home`" brief />
        </span>
    </div>
</template>
