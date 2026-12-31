<!-- THE SAME ASSISTANT OVER WHATEVER IS IN FRONT, by Super+Space (useDesk.ts): the desktop's middle and its row on a piece of its
     picture. Escape, the same keys or a press beside it put it away, and what is open is as it was. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { onMounted, useTemplateRef } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import DeskRoom from "./DeskRoom.vue";
import DeskRow from "./DeskRow.vue";
import { useDeskHere } from "./useDesk";

const { roster } = defineProps<{ roster: LocalBrowserRoster | undefined }>();
const emit = defineEmits<{ leave: [] }>();

const t = useT();
const desk = useDeskHere();
const plate = useTemplateRef<HTMLElement>(`plate`);
// Until the assistant takes it, and where there is none to, the keyboard is here: Escape has to be heard.
onMounted(() => plate.value?.focus());
const onLeave = (key: `Escape` | `ArrowUp`): void => (key === `Escape` ? emit(`leave`) : desk?.does(`keys`));
</script>

<template>
    <div data-over-page class="ui-scrim absolute inset-0 z-40 flex items-center justify-center p-4" @pointerdown.self="emit(`leave`)">
        <!-- Its page has square corners, which stand clear of the plate's round ones. -->
        <div
            ref="plate"
            role="dialog"
            :aria-label="t(`home.section.homeConversation`)"
            tabindex="-1"
            class="ui-panel os-desktop picture-words flex h-[34rem] max-h-full w-[48rem] max-w-full flex-col overflow-hidden rounded-3xl p-2 outline-none"
            data-room-over
            @keydown.esc.prevent.stop="emit(`leave`)"
        >
            <DeskRoom :roster="roster" over />
            <DeskRow class="shrink-0 pt-2 pb-1" :roster="roster" @leave="onLeave" />
        </div>
    </div>
</template>
