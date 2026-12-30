<!-- The cards made, newest first, as a ledger of two lines each: what was approved (or what the merchant took), the
     shop's host whole and where the card stands; under it the rail, the card's last four digits and when. A card that may
     still be charged (waiting in Link, or live) is cancelled here with one press; a Link card waiting on the owner's yes
     in Link links to where they give it. -->
<script setup lang="ts">
import type { WalletCardRow } from "@intentic/api-contract";
import { Notice, type NoticeModel, Section, StatusBadge, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { formatDate, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { cancelCard, useWalletCardApi } from "./useWalletCards";
import { cardLines } from "./walletCardsView";

const t = useT();

const props = defineProps<{ cards: readonly WalletCardRow[] }>();
const api = useWalletCardApi();

const lines = computed(() => cardLines(props.cards));
const now = Date.now();

const notice = ref<NoticeModel | undefined>(undefined);
const cancel = async (cardId: string): Promise<void> => {
    notice.value = undefined;
    try {
        await cancelCard(api, cardId);
    } catch (caught) {
        notice.value = noticeFrom(caught, t(`wallet.cards.notCancelled`));
    }
};
</script>

<template>
    <Section :label="t(`wallet.cards.history`)">
        <!-- One grid for every card: the amount, the shop's host whole (it wraps rather than being cut), and where the card
             stands on its first line; the rail, its last four digits, when, and the presses under the host. -->
        <ul v-if="lines.length > 0" class="grid grid-cols-[minmax(4.5rem,auto)_minmax(0,1fr)_auto] gap-x-3 text-xs" data-wallet-card-list>
            <li
                v-for="line in lines"
                :key="line.id"
                class="col-span-full grid grid-cols-subgrid items-baseline gap-y-0.5 border-b border-line-subtle py-1.5 last:border-b-0"
                data-wallet-card
                :data-card-id="line.id"
            >
                <span class="text-right tabular-nums text-content">{{ line.amount }}</span>
                <span class="min-w-0 font-mono wrap-anywhere text-content/85">{{ line.host }}</span>
                <StatusBadge v-tooltip.top="line.reason" :variant="line.status.variant" :label="line.status.label" size="xs" />
                <span class="col-span-2 col-start-2 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-2xs text-subtle">
                    <span class="flex items-baseline gap-1"><Icon :name="line.rail.icon" class="shrink-0" />{{ line.rail.label }}</span>
                    <span v-if="line.digits" class="font-mono" data-card-digits>{{ line.digits }}</span>
                    <span v-tooltip.top="formatDate(line.at)">{{ timeAgo(line.at, { now }) }}</span>
                    <span v-if="line.approvalUrl || line.open" class="ml-auto flex items-baseline gap-3">
                        <a
                            v-if="line.approvalUrl"
                            :href="line.approvalUrl"
                            target="_blank"
                            rel="noopener noreferrer"
                            :class="ui.textButton({ inline: true })"
                            data-card-approve-in-link
                            >{{ t(`wallet.cards.approveInLink`) }}</a
                        >
                        <button
                            v-if="line.open"
                            type="button"
                            :class="ui.textButton({ tone: `danger`, size: `xs`, flush: true })"
                            data-card-cancel
                            @click="cancel(line.id)"
                        >
                            {{ t(`wallet.cards.cancel`) }}
                        </button>
                    </span>
                </span>
            </li>
        </ul>
        <p v-else class="text-xs text-muted">{{ t(`wallet.cards.none`) }}</p>
        <Notice v-if="notice" :of="notice" />
    </Section>
</template>
