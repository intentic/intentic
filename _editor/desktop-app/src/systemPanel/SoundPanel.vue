<script setup lang="ts">
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import LevelControls from "../device/intenticOs/LevelControls.vue";
import { speakerWords } from "../device/intenticOs/levelWords";
import { pickSoundOutput, setMuted, setVolume, sound, soundError, soundOutputs } from "../device/intenticOs/settings";
import { volumeIconOf } from "../device/intenticOs/soundCard";
import PanelHead from "./PanelHead.vue";

// THE SOUND, behind the system's panel: which speaker it plays on, and the controls System settings draws too (LevelControls.vue).

const t = useT();
// Where it plays, unless the list below says it, the one in use checked.
const place = computed(() => ((soundOutputs.value?.outputs.length ?? 0) > 1 ? undefined : (sound.value?.output ?? t(`desktop.os.sound.noOutput`))));
</script>

<template>
    <div v-if="sound" class="flex flex-col gap-2">
        <PanelHead back :title="t(`desktop.os.sound.title`)" :note="place" />
        <LevelControls
            :level="sound"
            :icon="volumeIconOf(sound)"
            :places="soundOutputs?.outputs ?? []"
            :words="speakerWords()"
            @volume="setVolume"
            @muted="setMuted"
            @pick="pickSoundOutput"
        />
        <Notice v-if="soundError" tone="warning" class="text-2xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="soundError = undefined">
            <span class="block font-medium">{{ t(`desktop.os.sound.didntChange`) }}</span>
            <span class="mt-0.5 block font-mono break-words">{{ soundError }}</span>
        </Notice>
    </div>
</template>
