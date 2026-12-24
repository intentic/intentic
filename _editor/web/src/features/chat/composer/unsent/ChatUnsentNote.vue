<!-- What a stop pressed before anything of the turn was sent leaves to say, over the box its words went back to. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { providerVendor } from "../../../../models/providers/providerCatalog";
import { chatRouteRead } from "../../routing/chatRoute";

const t = useT();
const { conversation } = usePaneView();

// Until the next turn opens (TakeBack.calledBack). A new chat's words may have been read by a model before they were sent
// (chatRoute.ts), and that did go out.
const line = computed(() => {
    const called = conversation.value.turn.back.calledBack.value;
    if (called === undefined) {
        return undefined;
    }
    const opening = !conversation.value.transcript.messages.value.some((message) => message.role === `user`);
    return opening && chatRouteRead(conversation.value)
        ? t(`chat.chatUnsentNote.onlyRead`)
        : t(`chat.chatUnsentNote.nothingSent`, { provider: providerVendor(called.provider) });
});
</script>

<template>
    <p v-if="line !== undefined" class="rounded-xl border border-line bg-card px-3 py-2 text-2xs text-muted shadow-sm" role="status">{{ line }}</p>
</template>
