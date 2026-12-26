<!-- THE LIVE LEVEL, DRAWN: a voice short of the mark, and one past it, on the row's own meter (SettingsVoiceMic.vue). -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { FIGURE } from "../../../components/explainerAtoms";
import HintCard from "../../../components/hint/HintCard.vue";

defineProps<{ mark: string }>();

const t = useT();
const levels = computed(() => [
    { key: `quiet`, share: `w-[24%]`, fill: `bg-line-strong`, says: t(`settings.hint.level.quiet`) },
    { key: `heard`, share: `w-[70%]`, fill: `bg-primary-500`, says: t(`settings.hint.level.heard`) },
]);
</script>

<template>
    <HintCard :title="t(`settings.hint.level.title`)">
        <figure :class="FIGURE">
            <div v-for="{ key, share, fill, says } in levels" :key="key" class="flex items-center gap-3">
                <span class="relative h-1.5 w-32 shrink-0 overflow-hidden rounded-full bg-content/10">
                    <span class="block h-full rounded-full" :class="[share, fill]" />
                    <span class="absolute inset-y-0 w-px bg-content/70" :style="{ left: mark }" />
                </span>
                <span class="text-2xs text-muted">{{ says }}</span>
            </div>
        </figure>
    </HintCard>
</template>
