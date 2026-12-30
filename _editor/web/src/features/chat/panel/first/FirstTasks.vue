<!-- AN EMPTY CHAT THAT CAN RUN, ON A SANDBOX WHERE NOTHING EVER HAS: a first task to press. Drawn where no board stands
     beside the chat (Home, a phone), whose first slot offers the same ones (FirstAgentSlot.vue). A press fills the
     composer, for the reader to change and send. (2026-12-21) Both of those opened on one grey sentence, "Start a
     conversation", and six of the 21 people who reached a cloud sandbox in four weeks never asked it for anything. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onBeforeUnmount } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { startersOnBoard, useStarters } from "../../../../models/starters/starters";
import CopyOffer from "../../../../parts/copies/CopyOffer.vue";
import { registerMark } from "../../../tour/tourMarks";

const t = useT();
const emit = defineEmits<{ pick: [prompt: string] }>();

const starters = useStarters();

// These are the checklist's step for a first agent, so its own mark has nothing to point at while they stand.
const mark = registerMark(`agent`, `chat`, 3);
onBeforeUnmount(mark.release);
</script>

<template>
    <div class="m-auto flex w-full max-w-sm flex-col items-center gap-4 px-2 text-center" data-first-tasks>
        <h2 class="text-base font-semibold text-content">{{ t(`chat.firstTasks.title`) }}</h2>
        <div class="flex flex-wrap justify-center gap-2">
            <button v-for="starter in starters" :key="starter.label" type="button" class="ui-chip" @click="emit(`pick`, starter.prompt)">
                {{ starter.label }}
            </button>
        </div>
        <RouterLink :to="here(page.workspace())" :class="ui.textButton({ flush: true })">{{ t(`chat.firstTasks.bringProject`) }}</RouterLink>
        <CopyOffer v-if="!startersOnBoard" />
    </div>
</template>
