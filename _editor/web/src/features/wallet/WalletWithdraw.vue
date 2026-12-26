<!-- Money back out of the wallet, to an address of the owner's: the address and the amount, then one press that is the
     owner's approval of exactly that withdrawal on the platform (with their passkey where the wallet asks one) and the
     withdrawal itself. Opened under the wallet's balance; a refusal stays here, saying why. -->
<script setup lang="ts">
import type { WalletPaymentRow } from "@intentic/api-contract";
import type { WalletNetwork } from "@intentic/sandbox-contract/schemas/capabilities";
import { Button, LeaveAsk, Notice, type NoticeModel, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useOperation } from "../../workbench/operations/operations";
import { approvalRefusal } from "./walletApproval";
import { withdraw, WITHDRAWAL } from "./useWallet";
import { usdOf, withdrawalAddressLabel, withdrawalProblem } from "./walletView";

const t = useT();

const props = defineProps<{ network: WalletNetwork; balanceUsd: string | undefined }>();
const emit = defineEmits<{ cancel: [] }>();

const to = ref(``);
const amount = ref(``);
const attempted = ref(false);
const problem = computed(() => withdrawalProblem(props.network, to.value, amount.value, props.balanceUsd));
const addressLabel = computed(() => withdrawalAddressLabel(props.network));
// The withdrawal runs in the operations ledger, so closing the wallet mid-passkey neither loses it nor sends it twice;
// the overview closes this form once it is done.
const withdrawal = useOperation<WalletPaymentRow>(WITHDRAWAL);
const notice = computed<NoticeModel | undefined>(() => withdrawal.failure.value);

const submit = async (): Promise<void> => {
    attempted.value = true;
    if (problem.value !== undefined || withdrawal.busy.value) {
        return;
    }
    const { network } = props;
    const address = to.value;
    const usd = amount.value;
    await withdrawal.run({
        what: t(`wallet.withdraw.running`, { amount: usdOf(usd.trim().replace(/^\$/, ``)) }),
        quiet: true,
        failed: (caught) =>
            noticeFrom(new Error(approvalRefusal(caught instanceof Error ? caught : new Error(String(caught)))), t(`wallet.withdraw.failed`)),
        task: () => withdraw(network, address, usd),
    });
};

const label = computed(() => {
    const usd = amount.value.trim().replace(/^\$/, ``);
    return usd === `` ? t(`wallet.withdraw.submit`) : t(`wallet.withdraw.submitAmount`, { amount: usdOf(usd) });
});
</script>

<template>
    <div class="flex flex-col gap-2" data-wallet-withdraw>
        <!-- Where money goes is typed afresh each time, never offered again from an earlier visit. -->
        <LeaveAsk :when="(to.trim() !== `` || amount.trim() !== ``) && !withdrawal.busy.value" @leave="emit(`cancel`)" />
        <div class="flex flex-wrap gap-2">
            <input
                v-model="to"
                :placeholder="addressLabel"
                :aria-label="addressLabel"
                spellcheck="false"
                autocomplete="off"
                :class="ui.input({ size: `sm` }, 'min-w-0 flex-[3_1_16rem] font-mono')"
                data-wallet-withdraw-to
                @keydown.enter.prevent="submit"
            />
            <label class="flex flex-[1_1_7rem] items-center gap-1 text-xs text-muted">
                <span aria-hidden="true">$</span>
                <input
                    v-model="amount"
                    inputmode="decimal"
                    :placeholder="balanceUsd"
                    :aria-label="t(`wallet.withdraw.amount`)"
                    :class="ui.input({ size: `sm` }, 'w-full text-right')"
                    data-wallet-withdraw-amount
                    @keydown.enter.prevent="submit"
                />
            </label>
        </div>
        <p v-if="attempted && problem" class="text-2xs text-warning">{{ problem }}</p>
        <div class="flex flex-wrap items-center gap-2">
            <Button tier="accent" size="small" :loading="withdrawal.busy.value" data-wallet-withdraw-submit @click="submit">{{ label }}</Button>
            <Button tier="quiet" size="small" @click="emit(`cancel`)">{{ t(`wallet.withdraw.cancel`) }}</Button>
        </div>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
