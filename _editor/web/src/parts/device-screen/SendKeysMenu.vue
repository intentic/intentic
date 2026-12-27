<!-- The chords a browser cannot send, or that this computer would keep for itself outside full screen, as a menu. -->
<script setup lang="ts">
import { AnchoredOverlay, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import type { RemoteKey } from "./remoteKeys";
import SendKeyRows from "./SendKeyRows.vue";

const { disabled = false } = defineProps<{ disabled?: boolean }>();
const emit = defineEmits<{ send: [chord: readonly RemoteKey[]] }>();
const t = useT();

const open = ref(false);
const trigger = ref<HTMLElement>();

const send = (chord: readonly RemoteKey[]): void => {
    open.value = false;
    emit(`send`, chord);
};
</script>

<template>
    <button
        ref="trigger"
        type="button"
        :class="ui.chip({ on: open }, `shrink-0 font-medium`, !open && `text-content`)"
        :disabled="disabled"
        aria-haspopup="menu"
        :aria-expanded="open"
        @click="open = !open"
    >
        {{ t(`sandbox.deviceScreen.sendKeys`) }}
        <Icon name="chevron-down" class="text-3xs" aria-hidden="true" />
    </button>
    <AnchoredOverlay v-model="open" :anchor="trigger" side="bottom" cross="end">
        <div class="flex w-56 flex-col gap-0.5 p-1" role="menu">
            <SendKeyRows @send="send" />
        </div>
    </AnchoredOverlay>
</template>
