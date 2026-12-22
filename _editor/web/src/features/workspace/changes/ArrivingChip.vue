<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { LandingAgent } from "../../../models/changes/landing";
import { originHue } from "./changeOrigins";

// The FROM chip of a session whose work is still landing, with none of its files listed yet: dashed and spinning, and
// pressable all the same. Pressed, it takes the lit chip's colour and cross but keeps the dashed edge: chosen, not staged
// yet (scheduledChip.ts). The status around it is what announces the land.

defineProps<{ agent: LandingAgent; scheduled: boolean }>();
const emit = defineEmits<{ press: [] }>();
</script>

<template>
    <span role="status" class="flex min-w-0 max-w-full shrink" :aria-label="t(`workspace.reviewPanel.landingTitle`, { title: agent.title })">
        <button
            type="button"
            :class="ui.chip({}, `min-w-0 max-w-full shrink border-dashed ${scheduled ? `border-current/50 ${originHue(agent.id).chip}` : `border-line bg-transparent`}`)"
            :aria-label="t(`workspace.reviewPanel.stageOnceLanded`, { origin: agent.title })"
            :aria-pressed="scheduled"
            @click="emit(`press`)"
        >
            <Icon name="spinner" spin class="shrink-0 text-2xs" :class="scheduled ? '' : 'text-link'" />
            <span class="min-w-0 truncate" :class="scheduled ? 'max-w-20' : 'max-w-24'" v-tooltip.right.overflow="agent.title">{{ agent.title }}</span>
            <Icon v-if="scheduled" name="times" class="shrink-0 text-[0.6rem] opacity-70" />
        </button>
    </span>
</template>
