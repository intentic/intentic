<!-- The way in for the phone this page is open on: named, and connected in one press. The chat app opens it from More, and a phone's browser from the list of phones. -->
<script setup lang="ts">
import { Button, Notice, type NoticeModel, Page, PageHeader, Row, RowGroup, RowNote, ui, useDevice } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { nativePairsPhone } from "../../app/environments/nativeApp";
import { useAccess } from "../../client/sandbox/access/useAccess";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { here, page } from "../../lib/routes/links";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { connectThisPhone } from "../../models/sandbox/devices/connectThisPhone";
import { PHONE_DOOR, usePeerConnect } from "../../models/sandbox/devices/usePeerConnect";

const t = useT();
const route = useRoute();
const router = useRouter();
const { mobile } = useDevice();
const { known, can } = useAccess();
const { daemonUrl, active } = useSandbox();
const { capabilities, add } = useCapabilities();
const { peerFor, pairToken, error, connect } = usePeerConnect(PHONE_DOOR);

const mayConnect = computed(() => can(`capabilities.add`) && can(`peers.pairPhone`));

// The app names the phone it is on; a browser cannot tell one phone from another.
const named = route.query[`name`];
const typed = ref(typeof named === `string` && named.trim() !== `` ? named.trim() : undefined);
const name = computed({ get: () => typed.value ?? t(`phoneRules.connect.defaultName`), set: (value) => (typed.value = value) });

const id = ref<string>();
const link = ref<string>();
const connecting = ref(false);
const failure = ref<NoticeModel>();
const press = async (): Promise<void> => {
    connecting.value = true;
    failure.value = undefined;
    link.value = undefined;
    try {
        const made = await connectThisPhone(name.value, {
            cards: capabilities.value,
            paired: (card) => peerFor(card) !== undefined,
            add,
            pair: async (card) => {
                await connect(card);
                return error.value === undefined ? pairToken.value : undefined;
            },
            sandboxUrl: daemonUrl.value ?? ``,
        });
        id.value = made.id;
        link.value = made.link;
        if (made.link !== undefined) {
            globalThis.location.assign(made.link);
        }
    } catch (caught) {
        failure.value = noticeFrom(caught, t(`phoneRules.connect.failed`));
    } finally {
        connecting.value = false;
    }
};

// Answered on the phone's own screen; once it is in, its own page says the rest.
const connected = computed(() => id.value !== undefined && peerFor(id.value)?.online === true);
watch(connected, (now) => {
    if (now && id.value !== undefined) {
        void router.replace(here(page.phones(id.value)));
    }
});
</script>

<template>
    <Page>
        <PageHeader :title="t(`phoneRules.connect.title`)" />
        <div v-if="known" class="flex flex-col gap-4">
            <RowGroup>
                <RowNote v-if="!mayConnect" variant="empty">{{ t(`phoneRules.connect.notYours`, { sandbox: active?.name ?? `` }) }}</RowNote>
                <RouterLink v-else-if="!mobile" :to="here(page.capabilities(`android`))" class="block">
                    <Row interactive chevron icon="android" :title="t(`phoneRules.connect.elsewhere`)" />
                </RouterLink>
                <Row v-else icon="mobile" :title="t(`phoneRules.connect.name`)">
                    <template #control>
                        <input v-model="name" :class="ui.input('w-44')" maxlength="40" :aria-label="t(`phoneRules.connect.name`)" @keyup.enter="press" />
                    </template>
                </Row>
            </RowGroup>
            <template v-if="mayConnect && mobile">
                <Notice v-if="failure" :of="failure" />
                <Notice v-else-if="error" tone="danger">{{ error }}</Notice>
                <div class="flex flex-wrap items-center gap-3">
                    <a v-if="link !== undefined && !connecting" :href="link"><Button tier="accent" :label="t(`phoneRules.connect.open`)" /></a>
                    <Button v-else tier="accent" :label="t(`phoneRules.connect.press`)" :loading="connecting" :disabled="name.trim() === ``" @click="press" />
                    <a v-if="!nativePairsPhone()" href="https://intentic.dev/phone" target="_blank" rel="noreferrer" :class="ui.textButton({ tone: `quiet` })">{{
                        t(`phoneRules.connect.getApp`)
                    }}</a>
                </div>
            </template>
        </div>
    </Page>
</template>
