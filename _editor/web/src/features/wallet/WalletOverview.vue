<!-- The connected wallet as it stands, first on its own form (kindSlots.ts `formLead`): the balance with the two ways money
     moves by the owner's hand (in, and back out to an address of theirs), the address it is paid into, and today's spend
     against the cap beside the ceiling the platform signs to without asking. Every figure is the platform's answer for
     the signed-in owner (api `wallet.status`); anyone else sees none of it, since theirs would be another wallet. -->
<script setup lang="ts">
import type { WalletPaymentRow } from "@intentic/api-contract";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { WalletNetworkSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { Button, CopyButton, Meter, Notice, type NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useTier } from "../../client/sandbox/useTier";
import { useOperation } from "../../workbench/operations/operations";
import { openFunding, useWallet, WITHDRAWAL } from "./useWallet";
import { isTestNetwork, networkName, spentToday, usdOf, walletDoors } from "./walletView";
import WalletWithdraw from "./WalletWithdraw.vue";

const t = useT();

const props = defineProps<{ editing: CapabilitySummary }>();

const { isOwner } = useTier();
// The saved card's network (its schema's default where it names none): the form's own pick is not saved yet.
const network = computed(() => {
    const parsed = WalletNetworkSchema.safeParse(props.editing.config[`network`]);
    return parsed.success ? parsed.data : `eip155:8453`;
});
const testnet = computed(() => isTestNetwork(network.value));
const doors = computed(() => walletDoors(network.value));
const wallet = useWallet(network, isOwner);
const status = computed(() => wallet.status.data.value);
const spent = computed(() => (status.value === undefined ? undefined : spentToday(status.value)));
const balance = computed(() => (status.value?.balanceUsd === undefined ? `—` : usdOf(status.value.balanceUsd)));

const notice = ref<NoticeModel | undefined>(undefined);
// The funding page, where the browser would not open a tab for it.
const fundLink = ref<string | undefined>(undefined);
const addFunds = async (): Promise<void> => {
    notice.value = undefined;
    fundLink.value = undefined;
    try {
        const funding = await openFunding(network.value);
        fundLink.value = funding.opened ? undefined : funding.url;
    } catch (caught) {
        notice.value = noticeFrom(caught, t(`wallet.fund.failed`));
    }
};

// The form stays open until its withdrawal is done (WalletWithdraw runs it in the operations ledger); opening it again
// puts the last one's outcome away.
const withdrawal = useOperation<WalletPaymentRow>(WITHDRAWAL);
const withdrawing = ref(false);
const toggleWithdraw = (): void => {
    withdrawal.dismiss();
    withdrawing.value = !withdrawing.value;
};
const withdrawFormOpen = computed(() => withdrawing.value && withdrawal.value.value === undefined);
</script>

<template>
    <section v-if="isOwner" class="flex flex-col gap-3 pb-2" data-wallet-overview>
        <div class="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
            <div class="flex min-w-0 flex-col gap-1">
                <span class="text-2xs text-muted">{{ networkName(network) }}</span>
                <span class="text-2xl font-semibold leading-none tabular-nums text-content" data-wallet-balance>{{ balance }}</span>
            </div>
            <div class="flex flex-wrap gap-2">
                <Button v-if="doors.fund" tier="boring" size="small" data-wallet-fund @click="addFunds"
                    ><Icon name="plus" />{{ testnet ? t(`wallet.fund.faucet`) : t(`wallet.fund.add`) }}</Button
                >
                <Button v-if="doors.withdraw" tier="boring" size="small" :disabled="status === undefined" data-wallet-withdraw-open @click="toggleWithdraw"
                    ><Icon name="arrow-up-right" />{{ t(`wallet.withdraw.open`) }}</Button
                >
            </div>
        </div>

        <div v-if="status" class="flex min-w-0 items-center gap-1.5 text-xs text-muted">
            <span class="min-w-0 truncate font-mono" data-wallet-address>{{ status.address }}</span>
            <CopyButton :text="status.address" />
        </div>

        <dl v-if="status && spent" class="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1.5 text-xs">
            <dt class="text-muted">{{ t(`wallet.status.spentToday`) }}</dt>
            <dd class="flex min-w-0 items-center gap-2">
                <Meter :value="spent.share" :tone="spent.tone" class="w-20 shrink-0" />
                <span class="tabular-nums text-content" data-wallet-spent>{{ spent.words }}</span>
            </dd>
            <dt class="text-muted">{{ t(`wallet.status.unasked`) }}</dt>
            <dd class="flex min-w-0 items-baseline gap-2 text-content" data-wallet-unasked>
                <span class="tabular-nums">{{ t(`wallet.status.upTo`, { amount: usdOf(status.unaskedMaxUsd) }) }}</span>
                <span v-if="status.requirePasskey" class="flex items-baseline gap-1 text-muted"
                    ><Icon name="key" />{{ t(`wallet.status.passkey`) }}</span
                >
            </dd>
        </dl>

        <WalletWithdraw v-if="withdrawFormOpen && status" :network="network" :balance-usd="status.balanceUsd" @cancel="withdrawing = false" />

        <a
            v-if="fundLink"
            :href="fundLink"
            target="_blank"
            rel="noopener noreferrer"
            class="text-xs text-link hover:underline"
            data-wallet-fund-link
            >{{ testnet ? t(`wallet.fund.openFaucet`) : t(`wallet.fund.openOnramp`) }}</a
        >
        <Notice v-if="notice" :of="notice" />
        <Notice v-else-if="wallet.status.error.value" :of="noticeFrom(wallet.status.error.value, t(`wallet.status.unreadable`))" />
    </section>
</template>
