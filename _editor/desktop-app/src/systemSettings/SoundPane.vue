<script setup lang="ts">
import { type IconName, Row, RowGroup, RowNote, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import LevelControls from "../device/intenticOs/LevelControls.vue";
import { microphoneWords, speakerWords } from "../device/intenticOs/levelWords";
import {
    microphoneError,
    pickSoundInput,
    pickSoundOutput,
    setMicrophoneMuted,
    setMicrophoneVolume,
    setMuted,
    setVolume,
    sound,
    soundError,
    soundInputs,
    soundOutputs,
} from "../device/intenticOs/settings";
import { volumeIconOf } from "../device/intenticOs/soundCard";
import { setSoundEffects, soundEffects, soundEffectsError } from "../device/intenticOs/soundEffects";
import SettingFailure from "./SettingFailure.vue";
import SettingHint from "./SettingHint.vue";

// THE SOUND: how loud this computer plays and where, what is done to it on its way there, and how loud it hears and
// through what. The speaker's controls are the ones under the bar's sound sign, and the microphone's the same again.

const t = useT();

const EFFECTS = {
    fuller: [`volume-up`, `waveform`],
    even: [`comments`, `waveform`],
    surround: [`headphones`, `waveform`],
} as const satisfies Record<string, readonly [IconName, IconName]>;
// SAFETY: the record above names its keys.
const effects = Object.keys(EFFECTS) as (keyof typeof EFFECTS)[];
</script>

<template>
    <div class="flex flex-col gap-6">
        <SettingFailure v-model="soundError" :title="t(`desktop.os.sound.didntChange`)" />
        <RowGroup :label="t(`desktop.os.sound.speakers`)">
            <RowNote v-if="sound && soundOutputs?.outputs.length === 0" variant="empty">{{ t(`desktop.os.sound.noOutput`) }}</RowNote>
            <RowNote v-else-if="sound" variant="block">
                <LevelControls
                    :level="sound"
                    :icon="volumeIconOf(sound)"
                    :places="soundOutputs?.outputs ?? []"
                    :words="speakerWords()"
                    @volume="setVolume"
                    @muted="setMuted"
                    @pick="pickSoundOutput"
                />
            </RowNote>
        </RowGroup>
        <SettingFailure v-model="soundEffectsError" :title="t(`desktop.os.sound.effectsDidntChange`)" />
        <RowGroup v-if="soundEffects" :label="t(`desktop.os.sound.effects`)">
            <Row v-for="effect in effects" :key="effect" as="label" :title="t(`desktop.os.sound.effect.${effect}.title`)">
                <template #hint>
                    <SettingHint
                        :does="t(`desktop.os.sound.effect.${effect}.does`)"
                        :brings="t(`desktop.os.sound.effect.${effect}.brings`)"
                        :takes="t(`desktop.os.sound.effect.${effect}.takes`)"
                        :icons="EFFECTS[effect]"
                    />
                </template>
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="soundEffects[effect]"
                        @update:model-value="(on: boolean) => setSoundEffects({ [effect]: on })"
                    />
                </template>
            </Row>
        </RowGroup>
        <SettingFailure v-model="microphoneError" :title="t(`desktop.os.sound.microphoneDidntChange`)" />
        <RowGroup :label="t(`desktop.os.sound.microphone`)">
            <RowNote v-if="soundInputs?.inputs.length === 0" variant="empty">{{ t(`desktop.os.sound.noMicrophone`) }}</RowNote>
            <RowNote v-else-if="soundInputs" variant="block">
                <LevelControls
                    :level="soundInputs"
                    icon="microphone"
                    :places="soundInputs.inputs"
                    :words="microphoneWords()"
                    @volume="setMicrophoneVolume"
                    @muted="setMicrophoneMuted"
                    @pick="pickSoundInput"
                />
            </RowNote>
        </RowGroup>
    </div>
</template>
