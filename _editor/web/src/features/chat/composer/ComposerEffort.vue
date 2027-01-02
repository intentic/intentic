<!-- Binds <EffortMeter> to a Conversation: which effort rungs the current model offers, which one is set, and where a click writes. -->
<script setup lang="ts">
import { computed } from "vue";
import { useT } from "@intentic/ui/i18n";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { effortsFor } from "../../../models/providers/effortScale";
import EffortMeter from "./EffortMeter.vue";

const t = useT();

const {
    conversation,
    disabled = false,
    labelClass = ``,
} = defineProps<{
    conversation: Conversation;
    /** Greyed and inert: the chat composer's controls go quiet under a workflow badge. */
    disabled?: boolean;
    /** Extra classes on the level word, for a composer that drops it in a narrow container. */
    labelClass?: string;
}>();

const selection = computed(() => conversation.selection);

// Nothing to offer when the runtime takes no effort at all (an ACP agent owns its own reasoning settings, and
// OpenCode drops the field entirely), and nothing while Auto is armed: that ladder is the FALLBACK model's, and the
// reading answers for effort itself — the rule the picker's footer already keeps (ChatModelPicker.vue).
const efforts = computed(() => {
    const picked = selection.value;
    return picked.capabilities.value.effort && !picked.auto.value ? effortsFor(picked.provider.value, picked.model.value, picked.harness.value) : [];
});
const effort = computed(() => selection.value.effort.value);
</script>

<template>
    <EffortMeter
        :efforts="efforts"
        :effort="effort"
        :disabled="disabled"
        :label-class="labelClass"
        :empty-label="t(`chat.pickerRunSettings.defaultEffort`)"
        @pick="(level: string) => conversation.selection.apply({ kind: `setEffort`, effort: level })"
    />
</template>
