<!-- What a queued call would do, exactly as the agent made it: the command, the request or the send, quoted whole, and
     the facts its card's title cannot carry (the phone a command would run on, the environment and folder on that
     computer, who a payment pays and on which network, the shop and the card a card purchase would make). The yes is kept for the call with exactly that environment and
     folder, so the card shows both wherever the call named them. Drawn on the open card above its answers, and behind
     the settled card's one press, so what was allowed or declined stays one press away. -->
<script setup lang="ts">
import type { QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { Code } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import ChatCardFacts from "../../../components/card/ChatCardFacts.vue";
import CommandPlace from "../../../components/card/CommandPlace.vue";
import { purchaseFacts } from "../../wallet/cards/cardPurchase";
import { queuedAmount, queuedText } from "./queuedCall";

const t = useT();

const { subject } = defineProps<{ subject: QueuedNeed }>();

// Where the title stops short: the phone behind a computer, or who a payment pays.
const fact = computed((): string | undefined => {
    const call = subject.call;
    if (call.gate === `device-command` && call.how === `phone-command`) {
        return t(`needs.queued.onPhone`, { device: call.device });
    }
    if (call.gate === `payment`) {
        return t(`needs.queued.pays`, { amount: queuedAmount(call.amountUsd), payTo: call.payTo, network: call.network });
    }
    return undefined;
});
const quoted = computed(() => queuedText(subject.call));
// A card purchase as its offer card shows it, the page it names quoted below rather than as a fact.
const cardFacts = computed(() => (subject.call.gate === `card` ? purchaseFacts(subject.call, { page: false }) : undefined));
</script>

<template>
    <div class="flex min-w-0 flex-col gap-1.5" data-queued-call>
        <p v-if="fact" class="text-xs text-content/85" data-queued-fact>{{ fact }}</p>
        <ChatCardFacts v-if="cardFacts" :facts="cardFacts" />
        <CommandPlace v-if="subject.call.gate === `device-command`" :cwd="subject.call.cwd" :environment="subject.call.in" />
        <template v-if="quoted">
            <Code v-if="quoted.shell" :code="quoted.text" lang="bash" wrap :scroll-lines="8" />
            <Code v-else :code="quoted.text" wrap :scroll-lines="8" />
        </template>
        <p v-if="subject.clipped === true" class="text-2xs text-subtle">{{ t(`needs.queued.clipped`) }}</p>
    </div>
</template>
