<!-- Cards for one purchase each, on the wallet's page (api `wallet.cards`): the rails this platform offers the owner, and
     the cards made. Stripe Issuing needs its cardholder once (name, address, the issuer's terms), and says here what it
     still wants before its cards work; Link needs the owner's Link wallet connected. Drawn only for the owner (the wallet
     page's activity, which holds it, is theirs alone), and only where the platform offers a rail at all. -->
<script setup lang="ts">
import type { WalletCardholder } from "@intentic/api-contract";
import { Button, Notice, Row, RowGroup, RowNote, StatusBadge } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { ORPCError } from "@orpc/client";
import { computed, ref } from "vue";
import { useOperation } from "../../../workbench/operations/operations";
import { CARDHOLDER_SAVE, useWalletCards } from "./useWalletCards";
import WalletCardholderForm from "./WalletCardholderForm.vue";
import WalletCardRows from "./WalletCardRows.vue";
import WalletLinkConnect from "./WalletLinkConnect.vue";

const t = useT();

// The owner's own address, which the cardholder form starts from.
defineProps<{ email: string }>();

const { cards } = useWalletCards();
const owner = computed(() => cards.data.value);
const rails = computed(() => owner.value?.rails);
const offered = computed(() => rails.value !== undefined && (rails.value.issuing.available || rails.value.link.available));
const cardholder = computed(() => rails.value?.issuing.cardholder);
// A platform from before cards answers the route as one it never heard of: no section, rather than an error.
const unreadable = computed(() => {
    const error = cards.error.value;
    return error === null || (error instanceof ORPCError && error.code === `NOT_FOUND`) ? undefined : error;
});

// The form stays open until its save is done (WalletCardholderForm runs it in the operations ledger); opening it again
// puts the last save away first.
const save = useOperation<WalletCardholder>(CARDHOLDER_SAVE);
const settingUp = ref(false);
const setUp = (): void => {
    save.dismiss();
    settingUp.value = true;
};
const formOpen = computed(() => settingUp.value && cardholder.value === undefined && save.value.value === undefined);
</script>

<template>
    <div v-if="offered || unreadable" class="flex flex-col gap-5" data-wallet-cards>
        <RowGroup v-if="rails && offered" :label="t(`wallet.cards.title`)">
            <template v-if="rails.issuing.available">
                <Row
                    icon="credit-card"
                    :title="t(`wallet.cards.issuing`)"
                    :description="cardholder ? t(`wallet.cards.issuingFor`, { name: cardholder.name }) : t(`wallet.cards.issuingNone`)"
                    data-wallet-issuing
                >
                    <template v-if="cardholder" #meta>
                        <StatusBadge
                            :variant="rails.issuing.ready ? `success` : `warning`"
                            :label="rails.issuing.ready ? t(`wallet.cards.ready`) : t(`wallet.cards.notReady`)"
                            size="xs"
                        />
                    </template>
                    <template v-if="!cardholder && !settingUp" #control>
                        <Button tier="boring" size="small" data-wallet-issuing-setup @click="setUp">{{ t(`wallet.cards.setUp`) }}</Button>
                    </template>
                    <!-- What Stripe still wants before the cards work, in Stripe's own words. -->
                    <template v-if="cardholder && cardholder.requirementsDue.length > 0" #below>
                        <p class="text-2xs text-warning" data-wallet-issuing-due>
                            {{ t(`wallet.cards.due`) }}
                            <span v-for="(due, at) in cardholder.requirementsDue" :key="due" class="font-mono"
                                >{{ due }}<template v-if="at < cardholder.requirementsDue.length - 1">, </template></span
                            >
                        </p>
                    </template>
                </Row>
                <RowNote v-if="formOpen" variant="block">
                    <WalletCardholderForm :currency="rails.issuing.currency" :email="email" @cancel="settingUp = false" />
                </RowNote>
            </template>
            <WalletLinkConnect v-if="rails.link.available" :connection="rails.link.connection" />
        </RowGroup>

        <WalletCardRows v-if="owner && offered" :cards="owner.cards" />
        <Notice v-if="unreadable" :of="noticeFrom(unreadable, t(`wallet.cards.unreadable`))" />
    </div>
</template>
