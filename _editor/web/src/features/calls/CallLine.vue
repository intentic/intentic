<!-- The call put away, in one line: who, how long, and the two presses that cannot wait for the stage. A press on it opens the stage. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type CurrentCall, toggleVoice, useCalls } from "../../models/calls/useCalls";
import { useCallHead } from "./callClock";
import { seatLook } from "./callPeople";
import VoiceFace from "./VoiceFace.vue";

const { call } = defineProps<{ call: CurrentCall }>();
const t = useT();
const { spread } = useCalls();
const { names, line } = useCallHead(() => call);
const FACES = 3;
const faces = computed(() =>
    call.session.people.value.slice(0, FACES).map((person) => ({ id: person.seat.id, link: person.link, look: seatLook(person.seat, call.session.call.value?.seats ?? [], call.known.value) })),
);
const muted = computed(() => call.media.muted.value || call.media.unheard.value);
</script>

<template>
    <div class="flex h-14 w-full items-center gap-1 pr-2" data-call-line>
        <button type="button" class="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-l-xl pl-3 text-left" :aria-label="t(`calls.open`)" @click="spread = true">
            <span class="flex shrink-0 -space-x-2">
                <VoiceFace v-for="face in faces" :key="face.id" :size="32" :look="face.look" :link="face.link" />
            </span>
            <span class="flex min-w-0 flex-col">
                <span class="truncate text-sm font-medium text-content">{{ names }}</span>
                <span class="truncate text-xs text-muted tabular-nums">{{ line }}</span>
            </span>
        </button>
        <button
            type="button"
            :class="ui.iconButton({ size: `xl`, round: true }, muted && `bg-content text-canvas hover:bg-content/85 hover:text-canvas`)"
            :aria-label="muted ? t(`calls.unmute`) : t(`calls.mute`)"
            :aria-pressed="muted"
            data-call-mute
            @click="toggleVoice()"
        >
            <Icon :name="muted ? `microphone-off` : `microphone`" />
        </button>
        <button
            type="button"
            :class="ui.iconButton({ size: `xl`, round: true }, `bg-danger-fill text-fill-content hover:bg-danger-fill hover:text-fill-content hover:brightness-110`)"
            :aria-label="t(`calls.hangUp`)"
            data-call-hang-up
            @click="call.session.hangUp()"
        >
            <Icon name="phone-down" />
        </button>
    </div>
</template>
