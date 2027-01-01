<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onMounted, onUnmounted, ref, shallowRef } from "vue";
import { clearForCardShadow } from "../cardShadow";
import { answerRecording, onRecording, recordingNow, type RecordingQuestion, recordingTitle } from "./recording";

const t = useT();
const ownShadow = clearForCardShadow();

const asked = shallowRef<RecordingQuestion>();
const pressed = ref(false);
const failed = ref<string>();
const hears = (next: RecordingQuestion): void => {
    asked.value = next;
    pressed.value = false;
    failed.value = undefined;
};

// The card goes by itself once the system has the answer.
const press = async (question: RecordingQuestion, allows: boolean): Promise<void> => {
    pressed.value = true;
    failed.value = undefined;
    try {
        pressed.value = await answerRecording(question, allows);
    } catch (error) {
        failed.value = String(error);
        pressed.value = false;
    }
};

let stop: (() => void) | undefined;
onMounted(async () => {
    stop = await onRecording(hears);
    const begun = await recordingNow();
    if (begun !== null && asked.value === undefined) {
        hears(begun);
    }
});
onUnmounted(() => stop?.());
</script>

<template>
    <div class="h-dvh text-content" :class="ownShadow ? `p-6` : `bg-canvas`">
        <div
            v-if="asked"
            class="flex h-full flex-col gap-1 p-5"
            :class="ownShadow && `ui-panel bg-canvas`"
            role="dialog"
            :aria-label="recordingTitle(asked)"
        >
            <h1 class="line-clamp-2 shrink-0 text-base font-semibold">{{ recordingTitle(asked) }}</h1>
            <p v-if="failed" class="line-clamp-3 text-xs text-danger" role="alert">{{ failed }}</p>
            <p v-else class="text-xs text-muted">{{ t(`desktop.recording.covers`) }}</p>
            <div class="mt-auto flex justify-end gap-2">
                <Button tier="quiet" size="small" :label="t(`desktop.recording.refuse`)" :disabled="pressed" @click="press(asked, false)" />
                <Button tier="accent" size="small" :label="t(`desktop.recording.allow`)" :disabled="pressed" @click="press(asked, true)" />
            </div>
        </div>
    </div>
</template>
