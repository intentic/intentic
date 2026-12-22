<!-- A phone need's own answer: what would change in the rules a phone is held to, a line each in the words its page says them
     in, written as shown on a yes. The daemon takes that yes from whoever manages the phone, and refuses it once the rules
     are no longer the ones these lines were drawn against (needs/kinds/phone-rules-need.ts). -->
<script setup lang="ts">
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import type { PhoneRulesNeed } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import ChatDecisionButton from "../../../components/ChatDecisionButton.vue";
import { here, page } from "../../../lib/routes/links";
import { useNeeds } from "../../../models/needs/useNeeds";
import { ruleChanges } from "../../../models/phone-rules/configChanges";
import { appNames, toldApps } from "../../../models/phone-rules/phoneApps";
import { usePhoneFacts } from "../../../models/phone-rules/usePhoneFacts";
import { useNeedAnswer } from "../needAnswer";

const t = useT();

const props = defineProps<{ need: Need; subject: PhoneRulesNeed }>();

const facts = usePhoneFacts(
    () => props.subject.phone,
    () => true,
);
const changes = computed(() => ruleChanges(props.subject.before, props.subject.rules, appNames(toldApps(facts.value, []))));

const needs = useNeeds();
const { busy, notice, answer } = useNeedAnswer(() => props.need);
const approve = async (): Promise<void> => {
    const id = props.need.id;
    await answer({ failed: t(`needs.card.couldNotAnswer`), task: () => needs.answer.mutateAsync({ id, answer: { kind: `approve` } }) });
};
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2">
        <ul class="flex list-disc flex-col gap-1 pl-4 text-xs text-content" data-phone-changes>
            <li v-for="change in changes" :key="change">{{ change }}</li>
        </ul>
        <RouterLink :to="here(page.phones(subject.phone))" class="self-start text-2xs text-link hover:underline">{{
            t(`needs.phoneRules.all`, { phone: subject.device ?? subject.phone })
        }}</RouterLink>
        <div class="flex flex-wrap items-center gap-2">
            <ChatDecisionButton tone="primary" icon="check" :disabled="busy" @click="approve">{{ t(`needs.phoneRules.approve`) }}</ChatDecisionButton>
            <slot name="decline" />
        </div>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
