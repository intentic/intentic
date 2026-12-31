<!-- Hear a voice: play, and once pressed the one place that says how far it is. A ring turns round the button while the voice
     is got ready, fills as it downloads, and the button is lit while it speaks; a press at any of them stops it. -->
<script setup lang="ts">
import { Icon, ProgressRing, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { SpeechPlayerState } from "../../../../../models/voice/speechPlayer";

const { stage, percent, voice } = defineProps<{
    stage: SpeechPlayerState;
    /** How much of it is here, while it downloads. */
    percent: number | undefined;
    /** Whose voice, for the button's name. */
    voice: string;
}>();

const t = useT();
</script>

<template>
    <button
        type="button"
        :class="ui.iconButton({ size: `md`, round: true, solid: stage === `speaking` ? `accent` : `soft` }, `relative`)"
        :aria-label="stage === `idle` ? t(`sandbox.agentVoice.play`, { voice }) : t(`sandbox.agentVoice.stop`, { voice })"
        :data-voice-stage="stage"
    >
        <Icon :name="stage === `idle` ? `play` : `stop`" class="text-2xs" />
        <ProgressRing
            v-if="stage === `preparing` || stage === `downloading`"
            :value="stage === `downloading` ? percent : undefined"
            :size="28"
            class="pointer-events-none absolute inset-0 text-link"
        />
    </button>
</template>
