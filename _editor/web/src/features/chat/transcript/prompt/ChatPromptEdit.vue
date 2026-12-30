<script setup lang="ts">
import { ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";

/* The edit pencil in the gutter beside a prompt the reader may take back, where it was sent and where it stands as its turn's title. */

const { message } = defineProps<{ message: ChatMessage }>();
const t = useT();
const { conversation, editing, streaming } = usePaneView();
const { mobile } = useDevice();

// Shows only for a user prompt with a rewindIndex, never mid-turn (agent/rewind.ts), and never while this message's own edit
// is open. Nor for a person whose assistant somebody else set up, who takes nothing back (`guided`).
const access = useAccess();
const editable = computed(
    () =>
        message.role === `user` &&
        access.refusal(`agent.rewind`)?.kind !== `guided` &&
        message.rewindIndex !== undefined &&
        !streaming.value &&
        editing.value?.id !== message.id,
);
</script>

<template>
    <!-- In the gutter's own column (the fork mark's lane), costing no width. Taller on a phone rather than a touch-target: an
         overlay would reach back over the bubble's own expand press. -->
    <div v-if="editable" class="chat-prompt-edit pointer-events-none absolute inset-y-0 left-full">
        <!-- allow(recipes): as wide as the gutter, whose column it is -->
        <button
            type="button"
            :class="
                ui.iconButton(
                    { size: `md`, tone: `subtle` },
                    `chat-prompt-beside pointer-events-auto w-[var(--chat-gutter)] transition after:hidden max-md:h-10`,
                    mobile ? `opacity-40` : `opacity-0 focus-visible:opacity-100 group-hover:opacity-100`,
                )
            "
            v-tooltip.right="{ title: t(`chat.chatMessageView.editMessageShort`), note: t(`chat.chatMessageView.replacesWhatFollows`) }"
            :aria-label="t(`chat.words.editMessage`)"
            @click.stop="conversation.transcript.beginEdit(message)"
        >
            <Icon name="pencil" class="text-2xs" />
        </button>
    </div>
</template>
