<script setup lang="ts">
import { Button, type ButtonTier } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { modelsHref } from "../../../../lib/routes/modelsPath";
import { trialSpentCode } from "@intentic/sandbox-contract/policy/failure-codes";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { applyChoice, usePaneModelPick } from "../../../../models/conversations/accounts/paneModelPick";
import { sameModelElsewhere } from "../../../../models/conversations/endings/sameModelElsewhere";
import { modelLabelFor, providerDisplayLabel } from "../../../../models/providers/providerCatalog";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";

/* The press under a turn a model's refusal stopped partway (a spent trial, a model no longer served, a key that refused):
   the same conversation, its history and its changes, carries on elsewhere. Where the same model serves on the sign-in
   the chat's key is filed under (sameModelElsewhere.ts), the press is that one move and carries the turn on there. Else
   it opens the model list, whose pick only changes what the next message runs on. A turn the free trial cut short goes
   straight to connecting a model of the reader's own instead: the trial ended on 2026-12-21, and old chats still hold it. */

const { message, tier = `quiet` } = defineProps<{ message?: ChatMessage; tier?: ButtonTier }>();
const t = useT();
const { streaming, conversation, provider, model, continueTurn } = usePaneView();
const pick = usePaneModelPick();
const trial = computed(() => message?.noticeCode?.code === `stoppedPartway` && trialSpentCode(String(message.noticeCode.params?.["error"] ?? ``)));
const elsewhere = computed(() => sameModelElsewhere(provider.value, model.value));
const open = async (event: MouseEvent): Promise<void> => {
    if (event.currentTarget instanceof HTMLElement) {
        await pick(event.currentTarget);
    }
};
const carryOn = (): void => {
    const route = elsewhere.value;
    if (route === undefined) {
        return;
    }
    applyChoice(conversation.value, { ...route, label: modelLabelFor(route.provider, route.model) });
    void continueTurn();
};
</script>

<template>
    <Button v-if="!streaming && trial" :as="RouterLink" :to="modelsHref()" size="small" tier="accent" class="shrink-0" data-notice-connect-model>
        {{ t(`chat.words.connectAModel`) }}
    </Button>
    <Button v-else-if="!streaming && elsewhere" size="small" :tier="tier" class="shrink-0" data-notice-same-model @click="carryOn">
        {{ t(`chat.chatPaneNotices.continueOn`, { where: providerDisplayLabel(elsewhere.provider) }) }}
    </Button>
    <Button v-else-if="!streaming" size="small" :tier="tier" class="shrink-0" @click="open">
        {{ t(`chat.chatPaneNotices.continueOtherModel`) }}
    </Button>
</template>
