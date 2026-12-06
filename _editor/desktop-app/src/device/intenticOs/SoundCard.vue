<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { sound, soundOutputs } from "./settings";
import SoundControls from "./SoundControls.vue";
import { volumeIconOf } from "./soundCard";

// THE SOUND, on This computer when this computer runs Intentic OS (settings.ts holds it, the app's os_settings.rs runs
// `ic os sound`): which speaker it plays on, over the controls the system bar's sound panel draws too (SoundControls.vue).

const t = useT();
const { bare = false } = defineProps<{
    /** In the bar's sound panel (osPanel/OsPanel.vue), which is the frame: no border of its own. */
    bare?: boolean;
}>();
</script>

<template>
    <section v-if="sound" class="flex flex-col gap-3" :class="!bare && `rounded-xl border border-line p-4`">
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
        <SoundControls />
    </section>
</template>
