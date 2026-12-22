<script setup lang="ts">
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import LevelControls from "./LevelControls.vue";
import { speakerWords } from "./levelWords";
import { pickSoundOutput, setMuted, setVolume, sound, soundError, soundOutputs } from "./settings";
import { volumeIconOf } from "./soundCard";

// THE SOUND, in the system bar's panel under its sign (osPanel/OsPanel.vue): which speaker it plays on, over the controls
// System settings draws too (LevelControls.vue).

const t = useT();
</script>

<template>
    <section v-if="sound" class="flex flex-col gap-3">
        <header class="flex items-start gap-2.5 text-sm">
            <Icon :name="volumeIconOf(sound)" class="shrink-0 text-link" />
            <div class="min-w-0 flex-1">
                <h2 class="text-sm leading-tight font-semibold">{{ t(`desktop.os.sound.title`) }}</h2>
                <!-- Where it plays, unless the list below says it, the one in use checked. -->
                <p v-if="(soundOutputs?.outputs.length ?? 0) <= 1" class="mt-1 text-xs text-muted">
                    {{ sound.output ?? t(`desktop.os.sound.noOutput`) }}
                </p>
            </div>
        </header>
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
    </section>
</template>
