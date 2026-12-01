<!-- Starting a listening session on one source, anchored to its Listen press: the language it should expect, which may be
     left empty for the model to detect, and the start. The session's time limit, speaker labels and whether its sound is
     kept follow the sandbox's audio settings; an agent asks for those itself through its `audio` tools. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import type { AudioSource } from "@intentic/sandbox-contract/schemas/audio";
import { Button, Notice, ResponsiveOverlay, ui } from "@intentic/ui";
import { noticeOf } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { ref, useId, watch } from "vue";
import { useAudioApi } from "../../../../models/sandbox/audio/audioApi";

const { source, anchor } = defineProps<{ source: AudioSource; anchor: HTMLElement | undefined }>();
const open = defineModel<boolean>({ required: true });

const t = useT();
const api = useAudioApi();
const fieldId = useId();
const language = ref(``);
const starting = ref(false);
const failure = ref<string | undefined>();

watch(open, (now) => {
    if (now) {
        failure.value = undefined;
    }
});

const start = async (): Promise<void> => {
    if (starting.value) {
        return;
    }
    starting.value = true;
    failure.value = undefined;
    const tag = language.value.trim();
    try {
        await api.start(tag === `` ? { source: source.ref } : { source: source.ref, language: tag });
        open.value = false;
    } catch (error) {
        failure.value = errorMessage(error);
    } finally {
        starting.value = false;
    }
};
</script>

<template>
    <ResponsiveOverlay
        v-model="open"
        :anchor="anchor"
        side="bottom"
        cross="end"
        :header="t(`sandbox.deviceSound.startHeader`, { name: `${source.device} — ${source.label}` })"
        titled
        padded
        panel-class="w-pop-sm"
    >
        <form class="flex flex-col gap-3" @submit.prevent="start">
            <label :for="fieldId" class="flex flex-col gap-1">
                <span class="text-xs font-medium text-content">{{ t(`sandbox.deviceSound.language`) }}</span>
                <input
                    :id="fieldId"
                    v-model="language"
                    :class="ui.input()"
                    maxlength="16"
                    autocomplete="off"
                    spellcheck="false"
                    :placeholder="t(`sandbox.deviceSound.languagePlaceholder`)"
                />
                <span class="text-2xs text-subtle">{{ t(`sandbox.deviceSound.languageNote`) }}</span>
            </label>
            <Notice v-if="failure" :of="noticeOf(failure)" />
            <div class="flex items-center justify-end gap-2 border-t border-line-subtle pt-3">
                <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="open = false" />
                <Button type="submit" tier="accent" size="small" :label="t(`sandbox.deviceSound.start`)" :loading="starting" :disabled="starting" />
            </div>
        </form>
    </ResponsiveOverlay>
</template>
