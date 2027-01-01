<!-- WHERE A CONVERSATION'S MEMORY STARTS OVER (sandbox-notice.ts `freshStart`): drawn across the column as a divider
     rather than as one more line of the log down its edge, since everything above it is still here to read but is no
     longer what the model holds; it goes on from a summary and the latest messages, or on a new topic from neither. The sentence under the rule says why,
     in the reader's words (sandboxNotice.ts); the Context glyph beside the label reads out what the fresh session was
     given, summary and all, as the one beside the opening day does for the first (ChatSystemPrompt). -->
<script setup lang="ts">
import { sandboxNoticeOf } from "@intentic/sandbox-contract/events/sandbox-notice";
import { Divider, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAudience } from "../../../../app/useAudience";
import { noticeLine } from "../../../../models/conversations/transcript/sandboxNotice";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";

const { message } = defineProps<{ message: ChatMessage }>();
// What the fresh session was given, read out beside the label (ChatSystemPrompt).
defineSlots<{ default?: () => unknown }>();

const t = useT();
const { audience } = useAudience();
const line = computed(() => noticeLine(message, audience.value) ?? message.text);
// Messages deleted by hand are the one fresh start that left nothing above it.
const cleared = computed(() => {
    const notice = sandboxNoticeOf(message);
    return notice?.code === `freshStart` && notice.params.why === `cleared`;
});
</script>

<template>
    <div class="flex w-full flex-col items-center gap-1 py-2 text-2xs text-subtle" data-fresh-start>
        <Divider class="w-full">
            <div class="flex shrink-0 items-center gap-0.5">
                <span class="inline-flex items-center gap-1 font-medium text-muted">
                    <Icon :name="cleared ? `eraser` : `refresh`" class="text-2xs" />{{ t(`chat.noticeFreshStart.label`) }}
                </span>
                <slot />
            </div>
        </Divider>
        <p class="max-w-prose px-3 text-center text-balance">{{ line }}</p>
    </div>
</template>
