<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type MessageChip } from "../../../models/messages/live/messageChanges";

// THE REACTIONS ON A MESSAGE, under its words: a chip each, lit when this side left it, counted when both did, and whose
// it is on hover. A press answers with the same one, or takes this side's back.

const props = defineProps<{
    chips: readonly MessageChip[];
    contactName: string;
    /** The contact still takes them; what is here is drawn either way. */
    open: boolean;
}>();
const emit = defineEmits<{ press: [emoji: string] }>();

const t = useT();
const who = (chip: MessageChip): string => [...(chip.theirs ? [props.contactName] : []), ...(chip.ours ? [t(`sandbox.messages.chat.you`)] : [])].join(`, `);
</script>

<template>
    <div class="flex max-w-full flex-wrap gap-1" data-reactions>
        <button
            v-for="chip in chips"
            :key="chip.emoji"
            type="button"
            :class="ui.chip({ on: chip.ours, size: `sm` })"
            :disabled="!open"
            :aria-pressed="chip.ours"
            :aria-label="t(`agents.agentReactions.markedBy`, { emoji: chip.emoji, who: who(chip) })"
            v-tooltip.top="who(chip)"
            :data-reaction="chip.emoji"
            @click="emit(`press`, chip.emoji)"
        >
            <span aria-hidden="true">{{ chip.emoji }}</span>
            <span v-if="chip.ours && chip.theirs" class="tabular-nums">2</span>
        </button>
    </div>
</template>
