<!-- THE DESKTOP OF INTENTIC OS, FIRST ON ITS BAR (2026-12-30): always there, however many tabs are open, and in the corner of the
     screen, where a pointer thrown at it lands. It is a place and no tab: in front, this mark has the shape that lifts a tab, and
     no "New tab" stands on the strip beside it. Pressed there, what it came over is back, as by Super+D. -->
<script setup lang="ts">
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import StripLift from "../../../features/browsers/strip/StripLift.vue";

defineProps<{ front: boolean }>();
const emit = defineEmits<{ go: [] }>();
const t = useT();

// As it is printed on the keyboard, in every language (the desktop's sway.conf binds it).
const KEY = `Super+D`;
</script>

<template>
    <button
        type="button"
        data-desktop
        class="group/desktop relative isolate flex w-12 shrink-0 cursor-pointer items-stretch pl-1.5 transition-colors focus-visible:outline-none"
        :class="front ? `text-content` : `text-muted hover:text-content`"
        :aria-label="t(`shared.desktop`)"
        :aria-pressed="front"
        aria-keyshortcuts="Meta+D"
        v-tooltip.bottom="{ title: t(`shared.desktop`), note: KEY }"
        @click="emit(`go`)"
    >
        <span class="relative flex min-w-0 flex-1 items-center justify-center">
            <StripLift v-if="front" alone class="-z-10" />
            <span
                class="absolute inset-x-px inset-y-1 -z-10 rounded-lg outline-primary-500 transition-colors group-focus-visible/desktop:outline-2 group-focus-visible/desktop:-outline-offset-2"
                :class="front ? `` : `group-hover/desktop:bg-card/55`"
                aria-hidden="true"
            />
            <Icon name="screen" class="text-xs" />
        </span>
    </button>
</template>
