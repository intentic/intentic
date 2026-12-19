<script setup lang="ts">
import { Button, type ButtonTier } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { useKeptTurn } from "../held/heldQueue";
import { useAccessWall } from "../../../../models/conversations/endings/accessWall";
import { sameModelElsewhere } from "../../../../models/conversations/endings/sameModelElsewhere";
import { applyChoice } from "../../../../models/conversations/accounts/paneModelPick";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { modelLabelFor, providerDisplayLabel } from "../../../../models/providers/providerCatalog";

/* The press that runs a turn the sandbox kept after a refusal no raise would clear, while it still waits behind this
   notice. A turn its API key refused goes on the sign-in the key is filed under where the same model has room there
   (sameModelElsewhere.ts), as the daemon would send it by itself (key-move.ts): the press says so and points the chat
   there, rather than reading as one more try on the key (2026-12-19). */

const props = withDefaults(defineProps<{ message: ChatMessage; tier?: ButtonTier }>(), { tier: `quiet` });

const t = useT();
// Only a kept turn carries this press: the conversation's queue holds the words of one a person sent (ChatHeldMessages).
const { waiting, send } = useKeptTurn(() => props.message);
// Where no account of the provider can serve (accessWall.ts), the card over the composer carries the retry, named for the
// account it re-tests, beside the fix: this line would be a second press for the same attempt.
const accessWall = useAccessWall();
// So does the card of ways out of a wall a press would only hit again (wayOut.ts), whose quiet Try again is that press.
const { wayOut, conversation, provider, model } = usePaneView();
const keyRefused = computed(() => props.message.noticeCode?.code === `kept` && props.message.noticeCode.params?.[`error`] === `key-refused`);
const elsewhere = computed(() => (keyRefused.value ? sameModelElsewhere(provider.value, model.value) : undefined));
const press = (): Promise<void> => {
    const route = elsewhere.value;
    if (route !== undefined) {
        applyChoice(conversation.value, { ...route, label: modelLabelFor(route.provider, route.model) });
    }
    return send();
};
</script>

<template>
    <Button v-if="waiting && accessWall === undefined && wayOut === undefined" size="small" :tier="props.tier" class="shrink-0" data-notice-send-again @click="press">
        {{ elsewhere === undefined ? t(`agents.words.sendAgain`) : t(`chat.chatPaneNotices.sendAgainOn`, { where: providerDisplayLabel(elsewhere.provider) }) }}
    </Button>
</template>
