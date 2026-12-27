<!-- A phone's own three keys under its live screen, in the shapes its navigation bar has them: back, home, and the apps
     open on it. A phone moved by gestures has no such bar, and a mouse on a picture no edge to swipe from. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { PHONE_KEYS, type PhoneKey } from "./remoteKeys";

const { disabled = false, large = false } = defineProps<{ disabled?: boolean; /** For a thumb. */ large?: boolean }>();
const emit = defineEmits<{ press: [key: PhoneKey] }>();
const t = useT();

const keys = [
    { key: PHONE_KEYS.back, icon: `chevron-left`, label: () => t(`sandbox.deviceScreen.phoneBack`) },
    { key: PHONE_KEYS.home, icon: `circle`, label: () => t(`sandbox.deviceScreen.phoneHome`) },
    { key: PHONE_KEYS.recents, icon: `square`, label: () => t(`sandbox.deviceScreen.phoneRecents`) },
] as const;
</script>

<template>
    <div class="flex shrink-0 items-center justify-center" :class="large ? 'gap-1' : 'gap-6'" role="group">
        <!-- The keyboard stays with the picture, so what is typed next still goes to the phone. -->
        <button
            v-for="each in keys"
            :key="each.key"
            type="button"
            :class="ui.iconButton({ size: large ? `xl` : `md` })"
            :disabled="disabled"
            :aria-label="each.label()"
            v-tooltip.top="each.label()"
            @mousedown.prevent
            @click="emit(`press`, each.key)"
        >
            <Icon :name="each.icon" :class="large ? 'text-lg' : 'text-sm'" />
        </button>
    </div>
</template>
