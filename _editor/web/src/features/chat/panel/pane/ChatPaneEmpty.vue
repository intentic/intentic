<!-- What an empty chat says. On a new sandbox it is the first run itself: which AI plan to run on while nothing is
     connected (first/FirstPlans.vue), then a first task to press while nothing has ever run (first/FirstTasks.vue); on any
     other, one quiet line. A reader who may not connect a model, or a chat on this computer's own agents, keeps the line. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { computerAgents } from "../../../../client/sandbox/useDaemonRoutes";
import { useTier } from "../../../../client/sandbox/useTier";
import { startersOnBoard } from "../../../../models/starters/starters";
import { accessKnown, anyProviderReady, nothingShared } from "../../../../models/providers/access";
import { tourProgress } from "../../../tour/tourState";
import FirstPlans from "../first/FirstPlans.vue";
import FirstTasks from "../first/FirstTasks.vue";

const t = useT();

defineProps<{
    // Nobody to name as the one who answers: nothing is picked that could, or several models are.
    unset: boolean;
    providerName: string;
    // Plain words (a non-coder, a guest): the assistant, never the coding tool behind it.
    plain?: boolean;
    // No line under a chat with nothing to set up: the box alone says it (Home's room).
    wordless?: boolean;
}>();
const emit = defineEmits<{ compose: [prompt: string] }>();

// Connecting is Full access's, and that of someone given AI accounts of their own (ChatAccountPanel says who can instead).
const { canShip } = useTier();
const { holds } = useAccess();
const runs = computed(() => accessKnown.value && anyProviderReady());
const plansDue = computed(
    () => !computerAgents.value && accessKnown.value && !anyProviderReady() && !nothingShared() && (canShip.value || holds(`ownAccounts`)),
);
// Nothing has ever run here, by the checklist's own reading, which waits for the archive to be heard too.
const nothingYet = computed(() => tourProgress.value?.known === true && tourProgress.value.rows.some((row) => row.id === `agent` && row.state !== `done`));
const tasksDue = computed(() => !computerAgents.value && canShip.value && runs.value && nothingYet.value && !startersOnBoard.value);
</script>

<template>
    <FirstPlans v-if="plansDue" />
    <FirstTasks v-else-if="tasksDue" @pick="emit(`compose`, $event)" />
    <div v-else-if="!wordless" class="m-auto flex max-w-[80%] flex-col items-center gap-3 text-center">
        <p class="text-xs text-muted">
            {{
                unset
                    ? t(`chat.chatPane.startConversationAny`)
                    : plain
                      ? t(`chat.chatPane.plain.startConversation`)
                      : t(`chat.chatPane.startConversation`, { providerName })
            }}
        </p>
    </div>
</template>
