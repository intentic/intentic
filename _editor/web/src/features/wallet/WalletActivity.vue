<!-- Under the connected wallet's fields (kindSlots.ts `formTail`): what it paid, the cards it buys with (cards/WalletCards),
     and who may approve what it pays.
     Payments read as a ledger, newest first: how much, to which host (or address, for a withdrawal), where it stands
     on the chain (signed, settled, expired), how it was let through, and its transaction one press away. The approvers
     are the passkeys pinned to the wallet; one is added here on this device (two touches: make it, then prove holding
     it) and taken off with one press. Both are the platform's answers for the signed-in owner, and nobody else's. -->
<script setup lang="ts">
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { WalletNetworkSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { Button, Notice, type NoticeModel, Row, RowGroup, RowNote, Section, StatusBadge, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { formatDate, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAuth } from "../../client/auth/useAuth";
import { useTier } from "../../client/sandbox/useTier";
import WalletCards from "./cards/WalletCards.vue";
import { addApprover, removeApprover, useWallet } from "./useWallet";
import { approvalRefusal } from "./walletApproval";
import { passkeysAvailable } from "./walletPasskey";
import { historyLines } from "./walletView";

const t = useT();

const props = defineProps<{ editing: CapabilitySummary }>();

const { isOwner } = useTier();
const { user } = useAuth();
const network = computed(() => {
    const parsed = WalletNetworkSchema.safeParse(props.editing.config[`network`]);
    return parsed.success ? parsed.data : `eip155:8453`;
});
const wallet = useWallet(network, isOwner);
const lines = computed(() => historyLines(wallet.history.data.value ?? []));
const approvers = computed(() => wallet.status.data.value?.approvers ?? []);
const here = location.hostname;
const now = Date.now();

const notice = ref<NoticeModel | undefined>(undefined);
const naming = ref(false);
const label = ref(``);

const add = async (): Promise<void> => {
    notice.value = undefined;
    try {
        await addApprover({ label: label.value, account: user.value?.email ?? ``, approvers: approvers.value });
        naming.value = false;
        label.value = ``;
        await wallet.refresh();
    } catch (caught) {
        const error = caught instanceof Error ? caught : new Error(String(caught));
        notice.value = noticeFrom(new Error(approvalRefusal(error)), t(`wallet.approvers.notAdded`));
    }
};
const remove = async (credentialId: string): Promise<void> => {
    notice.value = undefined;
    try {
        await removeApprover(credentialId);
        await wallet.refresh();
    } catch (caught) {
        notice.value = noticeFrom(caught, t(`wallet.approvers.notRemoved`));
    }
};
</script>

<template>
    <div v-if="isOwner" class="flex flex-col gap-5 pt-2" data-wallet-activity>
        <Section :label="t(`wallet.history.title`)">
            <!-- One grid for every row, so each column (status, time) lines up down the list. -->
            <ul v-if="lines.length > 0" class="grid grid-cols-[4.5rem_minmax(0,1fr)_auto_auto_1rem] gap-x-3 text-xs" data-wallet-history>
                <li
                    v-for="line in lines"
                    :key="line.id"
                    class="col-span-full grid grid-cols-subgrid items-baseline border-b border-line-subtle py-1.5 last:border-b-0"
                    data-wallet-payment
                >
                    <span class="text-right tabular-nums text-content">{{ line.withdrawal ? `−${line.amount}` : line.amount }}</span>
                    <span class="flex min-w-0 items-baseline gap-1.5">
                        <Icon
                            v-if="line.withdrawal"
                            name="arrow-up-right"
                            class="shrink-0 text-subtle"
                            :aria-label="t(`wallet.history.withdrawal`)"
                        />
                        <span class="min-w-0 truncate font-mono text-content/85">{{ line.to }}</span>
                        <Icon
                            v-tooltip.top="line.approved.label"
                            :name="line.approved.icon"
                            class="shrink-0 text-subtle"
                            :aria-label="line.approved.label"
                        />
                    </span>
                    <StatusBadge :variant="line.status.variant" :label="line.status.label" size="xs" />
                    <span v-tooltip.top="formatDate(line.at)" class="text-right text-subtle">{{ timeAgo(line.at, { now }) }}</span>
                    <!-- Its own column, empty where nothing is on chain yet, so every row's time ends at one edge. -->
                    <a
                        v-if="line.link"
                        :href="line.link"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="text-link"
                        :aria-label="t(`wallet.history.transaction`)"
                        data-wallet-tx
                        ><Icon name="external-link"
                    /></a>
                    <span v-else aria-hidden="true" />
                </li>
            </ul>
            <p v-else-if="wallet.history.isSuccess.value" class="text-xs text-muted">{{ t(`wallet.history.none`) }}</p>
        </Section>

        <WalletCards :email="user?.email ?? ``" />

        <RowGroup :label="t(`wallet.approvers.title`)" data-wallet-approvers>
            <template v-if="passkeysAvailable() && !naming" #actions>
                <Button tier="boring" size="small" data-wallet-approver-add @click="naming = true"
                    ><Icon name="plus" />{{ t(`wallet.approvers.add`) }}</Button
                >
            </template>
            <RowNote v-if="naming" variant="block">
                <div class="flex flex-wrap items-center gap-2">
                    <input
                        v-model="label"
                        :placeholder="t(`wallet.approvers.label`)"
                        :aria-label="t(`wallet.approvers.label`)"
                        :class="ui.input({ size: `sm` }, 'min-w-0 flex-1')"
                        data-wallet-approver-label
                        @keydown.enter.prevent="add"
                    />
                    <Button tier="accent" size="small" data-wallet-approver-create @click="add"
                        ><Icon name="key" />{{ t(`wallet.approvers.create`) }}</Button
                    >
                    <Button tier="quiet" size="small" @click="naming = false">{{ t(`wallet.withdraw.cancel`) }}</Button>
                </div>
            </RowNote>
            <Row
                v-for="approver in approvers"
                :key="approver.credentialId"
                icon="key"
                :title="approver.label ?? t(`wallet.approvers.unnamed`)"
                :description="
                    approver.rpId === here
                        ? t(`wallet.approvers.added`, { date: formatDate(Date.parse(approver.createdAt)) })
                        : t(`wallet.approvers.elsewhere`, { host: approver.rpId })
                "
                data-wallet-approver
            >
                <template #control>
                    <Button tier="quiet" size="small" tone="danger" @click="remove(approver.credentialId)">{{ t(`wallet.approvers.remove`) }}</Button>
                </template>
            </Row>
            <RowNote v-if="approvers.length === 0 && !naming && wallet.status.isSuccess.value" variant="empty">{{
                t(`wallet.approvers.none`)
            }}</RowNote>
        </RowGroup>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
