<!-- The owner's Link wallet, as one row of the cards' rails: who is connected, or Connect. Link's device sign-in: Connect
     asks the platform for a code, the row shows it with Link's page to type it on, and asks Link at the pace it names
     until the owner signed in, declined, or the code ran out (api `wallet.linkConnect`, `linkPoll`). Link cards are for
     Link customers in the US and Canada, which the row says while nothing is connected. -->
<script setup lang="ts">
import type { WalletLinkState } from "@intentic/api-contract";
import { Button, CopyButton, Notice, type NoticeModel, Row } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { browserLinkDoors, LINK_DOORS, linkSettled, pollLink } from "./useWalletCards";
import { linkLine } from "./walletCardsView";

const t = useT();

const props = defineProps<{ connection: WalletLinkState }>();

let gone = false;
onBeforeUnmount(() => {
    gone = true;
});
const doors = inject(LINK_DOORS, browserLinkDoors)(() => gone);

const state = ref<WalletLinkState>(props.connection);
const polling = ref(false);
const notice = ref<NoticeModel | undefined>(undefined);
// The page's read stands for the sign-in until this row starts one of its own.
watch(
    () => props.connection,
    (connection) => {
        if (!polling.value) {
            state.value = connection;
        }
    },
);

const follow = async (start: WalletLinkState): Promise<void> => {
    polling.value = true;
    try {
        const end = await pollLink(
            start,
            doors,
            (seen) => {
                state.value = seen;
                notice.value = undefined;
            },
            (failure) => {
                notice.value = noticeFrom(failure, t(`wallet.cards.linkPollFailed`));
            },
        );
        if (end.state !== `pending`) {
            await linkSettled();
        }
    } finally {
        polling.value = false;
    }
};
onMounted(() => {
    if (state.value.state === `pending`) {
        void follow(state.value);
    }
});

const connect = async (): Promise<void> => {
    notice.value = undefined;
    try {
        state.value = await doors.connect();
    } catch (caught) {
        notice.value = noticeFrom(caught, t(`wallet.cards.linkNotConnected`));
        return;
    }
    if (state.value.state === `pending`) {
        void follow(state.value);
    }
};
const disconnect = async (): Promise<void> => {
    notice.value = undefined;
    try {
        state.value = await doors.disconnect();
    } catch (caught) {
        notice.value = noticeFrom(caught, t(`wallet.cards.linkNotDisconnected`));
    }
};

// The page to type the code on, named by its host, the one part a person checks before typing a code into it.
const verificationHost = computed(() => {
    const url = state.value.verificationUrl;
    return url === undefined || !URL.canParse(url) ? undefined : new URL(url).host;
});
</script>

<template>
    <Row icon="link" :title="t(`wallet.cards.link`)" :description="linkLine(state)" data-wallet-link :data-link-state="state.state">
        <template #control>
            <Button v-if="state.state === `connected`" tier="quiet" size="small" tone="danger" data-link-disconnect @click="disconnect">{{
                t(`wallet.cards.linkDisconnect`)
            }}</Button>
            <Button v-else-if="state.state !== `pending`" tier="boring" size="small" data-link-connect @click="connect">{{
                t(`wallet.cards.linkConnect`)
            }}</Button>
        </template>
        <template v-if="(state.state === `pending` && state.userCode) || notice" #below>
            <div class="flex flex-col gap-2">
                <div v-if="state.state === `pending` && state.userCode" class="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span class="flex items-center gap-1">
                        <span class="font-mono text-lg tracking-widest text-content" data-link-code>{{ state.userCode }}</span>
                        <CopyButton :text="state.userCode" />
                    </span>
                    <a
                        v-if="state.verificationUrl && verificationHost"
                        :href="state.verificationUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="flex items-baseline gap-1 text-xs text-link hover:underline"
                        data-link-open
                        ><Icon name="external-link" />{{ t(`wallet.cards.linkOpen`, { host: verificationHost }) }}</a
                    >
                </div>
                <Notice v-if="notice" :of="notice" />
            </div>
        </template>
    </Row>
</template>
