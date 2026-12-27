<!-- A queued need's own answer: a call the owner's guardrails held for them. It did not run, the agent's turn went on and
     may have ended, and nothing waits on a clock. The call leads, quoted exactly as the agent made it with what its title
     cannot carry (NeedQueuedCall); then what the gate said of it, where it said something, since that is where losing data
     is named; then one line of why it waited and the guardrail that held it (QueuedWhy), whose hover card draws the rest.
     The answers close the card in one row at its end: the no first, with an optional word, refused to the same call again;
     the yes last, which wakes the agent to make exactly that call once, and names what a payment spends. The daemon raises
     it, never the agent, so every word on it is the daemon's or the call's. -->
<script setup lang="ts">
import type { Need, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { Notice } from "@intentic/ui";
import { computed } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import ChatDecisionButton from "../../../components/ChatDecisionButton.vue";
import { approvalRefusal, cardSubject, paymentSubject, useWalletApproval } from "../../wallet/walletApproval";
import { useNeedYes } from "../needAnswer";
import NeedQueuedCall from "./NeedQueuedCall.vue";
import QueuedWhy from "./QueuedWhy.vue";
import { approveWords } from "./queuedCall";

const props = defineProps<{ need: Need; subject: QueuedNeed }>();

// A payment's or a card purchase's yes names what it spends, so the press is never a surprise on the statement.
const approveLabel = computed(() => approveWords(props.subject.call));

// The need's answer, wherever it is drawn (needAnswer.ts).
const { busy, notice, yes } = useNeedYes(() => props.need);

// A payment's or a card purchase's yes is the owner's approval of exactly that on the platform first, as its chat card's
// is (walletApproval.ts), its id carried with the answer; a passkey cancelled or a refusal leaves the need open, saying why.
const { activeSandboxId } = useSandbox();
const approveOnWallet = useWalletApproval();
const approvalOf = async (id: string): Promise<{ approvalId?: string }> => {
    const call = props.subject.call;
    const sandboxId = activeSandboxId.value;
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
const approve = (): Promise<void> => {
    const { id } = props.need;
    return yes(async () => ({ kind: `approve`, ...(await approvalOf(id)) }));
};
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2.5">
        <NeedQueuedCall :subject="subject" />

        <!-- What the gate said of the call, where it said something: the safety judge's sentence on a command, a secret's
             host list against where it would go. In sight, since it is where a delete says what is gone for good. -->
        <p v-if="subject.explain" class="m-0 text-xs leading-snug text-content/85" data-queued-explain>{{ subject.explain }}</p>

        <QueuedWhy :subject="subject" />

        <div v-if="need.status === `open`" class="flex flex-wrap items-center justify-end gap-2" data-queued-answers>
            <slot name="decline" />
            <ChatDecisionButton tone="primary" icon="check" :disabled="busy" @click="approve">{{ approveLabel }}</ChatDecisionButton>
        </div>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
