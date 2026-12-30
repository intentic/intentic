<!-- THE LIVE LEVEL, DRAWN: a voice short of the mark, and one past it, on the row's own meter (SettingsVoiceMic.vue). -->
<script setup lang="ts">
import { Meter } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { FIGURE } from "../../../components/explainerAtoms";
import HintCard from "../../../components/hint/HintCard.vue";

defineProps<{ mark: string }>();

const t = useT();
const levels = computed(() =>
    [
    { key: `quiet`, share: 0.24, tone: `muted`, says: t(`settings.hint.level.quiet`) },
    { key: `heard`, share: 0.7, tone: `accent`, says: t(`settings.hint.level.heard`) },
] as const);
</script>

<template>
    <HintCard :title="t(`settings.hint.level.title`)">
        <figure :class="FIGURE">
            <div v-for="{ key, share, tone, says } in levels" :key="key" class="flex items-center gap-3">
                <Meter class="w-32 shrink-0" size="md" :tone :value="share">
                    <span class="absolute inset-y-0 w-px bg-content/70" :style="{ left: mark }" />
                </Meter>
                <span class="text-2xs text-muted">{{ says }}</span>
            </div>
        </figure>
    </HintCard>
</template>
