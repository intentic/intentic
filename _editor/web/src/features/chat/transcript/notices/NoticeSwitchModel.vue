<script setup lang="ts">
import { Button, type ButtonTier } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { modelsHref } from "../../../../lib/routes/modelsPath";
import { trialSpentCode } from "@intentic/sandbox-contract/policy/failure-codes";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { usePaneModelPick } from "../../../../models/conversations/accounts/paneModelPick";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";

/* The press under a turn a model's refusal stopped partway (a spent trial, a model no longer served): the model list,
   so the same conversation, its history and its changes, carries on with another. Nothing is resent by it: the pick
   only changes what the next message runs on. A spent free trial goes straight to connecting a model of the reader's
   own instead, since every other pick is the same spent trial. */

const { message, tier = `quiet` } = defineProps<{ message?: ChatMessage; tier?: ButtonTier }>();
const t = useT();
const { streaming } = usePaneView();
const pick = usePaneModelPick();
const trial = computed(() => message?.noticeCode?.code === `stoppedPartway` && trialSpentCode(String(message.noticeCode.params?.["error"] ?? ``)));
const open = async (event: MouseEvent): Promise<void> => {
    if (event.currentTarget instanceof HTMLElement) {
        await pick(event.currentTarget);
    }
};
</script>

<template>
    <Button v-if="!streaming && trial" :as="RouterLink" :to="modelsHref()" size="small" tier="accent" class="shrink-0" data-notice-connect-model>
        {{ t(`chat.words.connectAModel`) }}
    </Button>
    <Button v-else-if="!streaming" size="small" :tier="tier" class="shrink-0" @click="open">
        {{ t(`chat.chatPaneNotices.continueOtherModel`) }}
    </Button>
</template>
