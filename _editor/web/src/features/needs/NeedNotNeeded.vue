<!-- A need its organisation answers, for somebody here who may turn it down: one press takes it back, since a no is open
     to them where a yes is not. -->
<script setup lang="ts">
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ChatDecisionButton from "../../components/ChatDecisionButton.vue";
import { useNeeds } from "../../models/needs/useNeeds";
import { useNeedAnswer } from "./needAnswer";

const { need } = defineProps<{ need: Need }>();

const t = useT();
const needs = useNeeds();
const { busy, declineNotice: notice, decline } = useNeedAnswer(() => need);
const takeBack = async (): Promise<void> => {
    const { id } = need;
    await decline({ failed: t(`needs.card.couldNotAnswer`), task: () => needs.answer.mutateAsync({ id, answer: { kind: `decline` } }) });
};
</script>

<template>
    <div class="chat-card-row flex flex-wrap items-center gap-2">
        <ChatDecisionButton tone="secondary" icon="times" :disabled="busy" @click="takeBack">{{ t(`needs.card.notNeeded`) }}</ChatDecisionButton>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
