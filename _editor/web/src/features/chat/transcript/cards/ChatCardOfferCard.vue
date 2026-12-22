<!-- A card purchase the agent asks for (sandbox-contract CardOfferSchema): a card made for this one purchase, on one rail,
     bound to one merchant's host, for one amount. The owner's Approve is their approval of exactly that on the platform
     first (walletApproval.ts, subject `card`), with their passkey where the wallet asks one; its id goes with the yes, and
     without one the platform makes no card. Once answered, the card says whether the card was made (its last four digits)
     or why not; what the merchant charged is the wallet's history to say. -->
<script setup lang="ts">
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import ChatAgentCase from "../../../../components/card/ChatAgentCase.vue";
import ChatCardFacts from "../../../../components/card/ChatCardFacts.vue";
import ChatCardOutcome from "../../../../components/card/ChatCardOutcome.vue";
import ChatCard from "../../../../components/ChatCard.vue";
import ChatDecisionButton from "../../../../components/ChatDecisionButton.vue";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { useCardApprover } from "../../../wallet/cards/cardApprover";
import { purchaseAmount, purchaseFacts } from "../../../wallet/cards/cardPurchase";
import { approvalRefusal, cardSubject, useWalletApproval } from "../../../wallet/walletApproval";
import { cardOfferStatus } from "./cardStatus";

const t = useT();

const props = defineProps<{ message: ChatMessage; settling: boolean; reply: (answer: CardAnswer) => Promise<void> }>();
const card = computed(() => props.message.cardOffer!);
const pending = computed(() => card.value.status === `pending`);
const amount = computed(() => purchaseAmount(card.value.offer));
const facts = computed(() => purchaseFacts(card.value.offer));
// The money is the owner's, and the sandbox takes a card's answer from the owner alone, as a payment's.
const isOwner = useCardApprover();

// The approval first; whatever stops it (no passkey, a cancelled one, the platform's refusal) leaves the card waiting,
// with the reason under it. Skip never needs one.
const { activeSandboxId } = useSandbox();
const approveOnWallet = useWalletApproval();
const approving = ref(false);
const refusal = ref<string | undefined>(undefined);
const approve = async (): Promise<void> => {
    refusal.value = undefined;
    const sandboxId = activeSandboxId.value;
    if (sandboxId === undefined) {
        return;
    }
    const { offer, requestId } = card.value;
    approving.value = true;
    let approvalId: string;
    try {
        approvalId = (await approveOnWallet({ sandboxId, item: requestId, subject: cardSubject(offer) })).approvalId;
    } catch (caught) {
        refusal.value = approvalRefusal(caught instanceof Error ? caught : new Error(String(caught)));
        return;
    } finally {
        approving.value = false;
    }
    await props.reply({ kind: `card_offer`, approve: true, approvalId });
};
</script>

<template>
    <ChatCard icon="credit-card" :title="t(`chat.cardOffer.title`, { amount })" :status="cardOfferStatus(card)" data-card-offer>
        <!-- Waiting: the agent's case, then the merchant and the card. -->
        <div v-if="pending" class="chat-card-body flex flex-col gap-2">
            <ChatAgentCase v-if="card.offer.why" :text="card.offer.why" />
            <ChatCardFacts :facts="facts" />
            <p v-if="card.offer.rail === `link`" class="flex items-baseline gap-1.5 text-2xs text-muted" data-card-link-asks>
                <Icon name="mobile" class="shrink-0" />{{ t(`wallet.purchase.linkAsks`) }}
            </p>
        </div>

        <!-- Over: whether the card was made, with the ask one press away. -->
        <ChatCardOutcome v-else :facts="card.receipt !== undefined" :more="t(`chat.cardOutcome.details`)">
            <span v-if="card.receipt?.outcome === `issued`" class="flex min-w-0 items-baseline gap-1.5 text-content/85" data-card-issued
                ><Icon name="credit-card" class="shrink-0" />{{
                    card.receipt.last4 ? t(`chat.cardOffer.issued`, { last4: card.receipt.last4 }) : t(`chat.cardOffer.issuedBare`)
                }}</span
            >
            <span v-else-if="card.receipt" class="flex min-w-0 items-baseline gap-1.5 text-warning" data-card-failed
                ><Icon name="exclamation-triangle" class="shrink-0" /><span class="min-w-0">{{
                    card.receipt.reason ? t(`chat.cardOffer.failed`, { reason: card.receipt.reason }) : t(`chat.cardOffer.failedBare`)
                }}</span></span
            >
            <template #folded>
                <ChatAgentCase v-if="card.offer.why" :text="card.offer.why" />
                <ChatCardFacts :facts="facts" />
            </template>
        </ChatCardOutcome>

        <div v-if="pending && isOwner && refusal !== undefined" class="chat-card-row" data-card-refusal>
            <Notice :of="{ tone: `warning`, title: refusal }" />
        </div>

        <div v-if="pending && !isOwner" class="chat-card-row">
            <span class="text-2xs text-muted">{{ t(`chat.cardOffer.ownerOnly`) }}</span>
        </div>

        <template v-if="pending && isOwner" #actions>
            <ChatDecisionButton tone="secondary" icon="times" :disabled="settling" @click="reply({ kind: 'card_offer', approve: false })">{{
                t(`chat.cardOffer.skip`)
            }}</ChatDecisionButton>
            <ChatDecisionButton tone="primary" icon="check" :disabled="settling || approving" @click="approve">{{
                t(`chat.cardOffer.approve`, { amount })
            }}</ChatDecisionButton>
        </template>
    </ChatCard>
</template>
