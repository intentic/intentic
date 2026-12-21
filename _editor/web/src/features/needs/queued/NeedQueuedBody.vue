<!-- A queued need's own answer: a call the owner's guardrails held for them (docs/architecture/guardrails.md "How a gate
     queues"). It did not run, the agent's turn went on and may have ended, and nothing waits on a clock. The card quotes
     the call exactly as the agent made it, says why it waited (the daemon's own clause: outside content and what it was,
     a payment over the cap) and which guardrail holds such calls, one press from the Guardrails page. The yes wakes the
     agent to make exactly that call, which then goes through once; the no beside it, with an optional word, is refused
     to the same call again. The daemon raises it, never the agent, so every word on it is the daemon's or the call's. -->
<script setup lang="ts">
import type { Need, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import ChatDecisionButton from "../../../components/ChatDecisionButton.vue";
import { here, page } from "../../../lib/routes/links";
import { useCaseTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import { useNeeds } from "../../../models/needs/useNeeds";
import NeedQueuedCall from "./NeedQueuedCall.vue";
import { useNeedAnswer } from "../needAnswer";
import { queuedAmount } from "./queuedCall";
import { purchaseAmount } from "../../wallet/cards/cardPurchase";
import { approvalRefusal, cardSubject, paymentSubject, useWalletApproval } from "../../wallet/walletApproval";

const t = useT();

const props = defineProps<{ need: Need; subject: QueuedNeed }>();

// A payment's or a card purchase's yes names what it spends, so the press is never a surprise on the statement.
const approveLabel = computed(() => {
    const call = props.subject.call;
    switch (call.gate) {
        case `payment`:
            return t(`needs.queued.approvePay`, { amount: queuedAmount(call.amountUsd) });
        case `card`:
            return t(`needs.queued.approveCard`, { amount: purchaseAmount(call) });
        default:
            return t(`needs.queued.approve`);
    }
});

// The guardrail that held it: after outside content that is the risky steps' own row, whichever use case the call is
// (a delete is a device command, a send a secret's), since that row is what answered queue and where it changes.
const guardrail = computed(() => useCaseTitle(props.subject.source === `outside` ? `outside.risky` : props.subject.useCase));

const needs = useNeeds();
// The need's answer, wherever it is drawn (needAnswer.ts).
const { busy, notice, answer } = useNeedAnswer(() => props.need);

// A payment's or a card purchase's yes is the owner's approval of exactly that on the platform first, as its chat card's
// is (walletApproval.ts), its id carried with the answer; a passkey cancelled or a refusal leaves the need open, saying why.
const scope = useSandboxScope();
const approveOnWallet = useWalletApproval();
const approvalOf = async (id: string): Promise<{ approvalId?: string }> => {
    const call = props.subject.call;
    const sandboxId = scope.id.value;
    const subject = call.gate === `payment` ? paymentSubject(call) : call.gate === `card` ? cardSubject(call) : undefined;
    if (subject === undefined || sandboxId === undefined) {
        return {};
    }
    try {
        const approval = await approveOnWallet({ sandboxId, item: id, subject });
        return { approvalId: approval.approvalId };
    } catch (caught) {
        throw new Error(approvalRefusal(caught instanceof Error ? caught : new Error(String(caught))), { cause: caught });
    }
};
const approve = async (): Promise<void> => {
    const id = props.need.id;
    await answer({
        failed: t(`needs.card.couldNotAnswer`),
        task: async () => needs.answer.mutateAsync({ id, answer: { kind: `approve`, ...(await approvalOf(id)) } }),
    });
};
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2">
        <NeedQueuedCall :subject="subject" />

        <!-- Why it waited rather than ran, then what the gate said of the call where it said something (the safety judge's
             sentence on a command, a secret's host list against where it would go). -->
        <p class="flex min-w-0 items-start gap-1.5 text-xs leading-snug text-content/85" data-queued-because>
            <Icon name="clock" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
            <span class="min-w-0">{{ t(`needs.queued.because`, { because: subject.because }) }}</span>
        </p>
        <p v-if="subject.explain" class="text-2xs leading-snug text-subtle" data-queued-explain>{{ subject.explain }}</p>
        <p class="text-2xs leading-snug text-subtle" data-queued-rule>
            {{ t(`needs.queued.guardrail`) }}
            <RouterLink :to="here(page.sandboxSettings(`guardrails`))" class="text-link hover:underline">{{ guardrail }}</RouterLink>
        </p>

        <template v-if="need.status === `open`">
            <p class="text-2xs leading-snug text-subtle">{{ t(`needs.queued.once`) }}</p>
            <div class="flex flex-wrap items-center gap-2">
                <ChatDecisionButton tone="primary" icon="check" :disabled="busy" @click="approve">{{ approveLabel }}</ChatDecisionButton>
                <slot name="decline" />
            </div>
        </template>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
