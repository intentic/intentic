<script setup lang="ts">
import { Row, RowGroup, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type VoiceSend, voiceSend } from "../../models/voice/voiceSend";

// When words spoken hands-free go: after the speaker pauses, or when they press Send (models/voice/voiceSend.ts). One
// choice for the composer's mic and the wake word alike, kept with the account, so a phone shows it too.

const t = useT();

const options = computed(
    () =>
        [
            { label: t(`settings.settingsDictation.pause`), value: `pause` },
            { label: t(`settings.settingsDictation.confirm`), value: `confirm` },
        ] satisfies readonly { label: string; value: VoiceSend }[],
);
const chosen = computed(() => voiceSend.value);
const pick = (value: VoiceSend): void => {
    voiceSend.value = value;
};
</script>

<template>
    <RowGroup data-setting="voice-send" :label="t(`settings.settingsDictation.group`)">
        <!-- Not as="label": a label wrapping two buttons would route every click to the first. -->
        <Row icon="microphone" :title="t(`settings.settingsDictation.send`)" :description="t(`settings.settingsDictation.sendNote`)">
            <template #control>
                <SegmentedControl :model-value="chosen" :options="options" @update:model-value="pick" />
            </template>
        </Row>
    </RowGroup>
</template>
