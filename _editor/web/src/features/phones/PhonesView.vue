<!-- The phones a reader manages or carries: one phone's rules, its screen live (`?screen=live`), the list to pick it from when there are several, or the way in for the phone the page is open on (`/phones/connect`). -->
<script setup lang="ts">
import { Await, Notice, Page, PageHeader, Row, RowGroup, RowNote, SkeletonRows, StatusBadge, useDevice } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { here, page } from "../../lib/routes/links";
import { holdingOf, holdingWords } from "../../models/phone-rules/holding";
import { usePhones } from "../../models/phone-rules/usePhoneRules";
import { PHONE_SCREEN_QUERY } from "../../models/sandbox/devices/deviceLinks";
import { useAccess } from "../../client/sandbox/access/useAccess";
import ConnectThisPhone from "./ConnectThisPhone.vue";
import PhonePage from "./PhonePage.vue";
import PhoneScreenPage from "./PhoneScreenPage.vue";

const t = useT();
const route = useRoute();
const { loaded, phones } = usePhones();
const now = useNow(true, 60_000);

const named = computed(() => {
    const phone = route.params[`phone`];
    return typeof phone === `string` && phone !== `` ? phone : undefined;
});
// Not a phone's card, unless somebody called one that.
const CONNECT = `connect`;
const connecting = computed(() => named.value === CONNECT && !phones.value.some((phone) => phone.phone === CONNECT));
const { mobile } = useDevice();
const { can } = useAccess();
const mayConnect = computed(() => mobile.value && can(`capabilities.add`) && can(`peers.pairPhone`));

// The one the address names, or the only one there is: a person with one phone never picks it from a list of one.
const shown = computed(
    () =>
        phones.value.find((phone) => phone.phone === named.value) ??
        (named.value === undefined && phones.value.length === 1 ? phones.value[0] : undefined),
);

const rows = computed(() =>
    phones.value.map((phone) => {
        const holding = holdingOf(phone, now.value);
        return {
            id: phone.phone,
            user: phone.config.user,
            asks: phone.manages ? phone.asks.length : 0,
            tone: holding.tone,
            words: holdingWords(holding.state),
        };
    }),
);
</script>

<template>
    <PhoneScreenPage v-if="named !== undefined && route.query[PHONE_SCREEN_QUERY] !== undefined" :key="named" :phone="named" />
    <ConnectThisPhone v-else-if="connecting" />
    <Await v-else :of="loaded" :imprint="`phones.${named ?? ``}`">
        <template #fallback>
            <Page>
                <!-- One phone's page is headed by the phone, whose name is not here yet; the list by its own title. -->
                <PageHeader :title="named === undefined ? t(`phoneRules.page.title`) : ``" />
                <RowGroup><SkeletonRows :rows="4" description meta /></RowGroup>
            </Page>
        </template>
        <template #failed="{ error, retry }">
            <Page>
                <PageHeader :title="t(`phoneRules.page.title`)" />
                <Notice tone="danger" :retry>{{ error }}</Notice>
            </Page>
        </template>
        <PhonePage v-if="shown !== undefined" :key="shown.phone" :phone="shown" />
        <Page v-else>
            <PageHeader :title="t(`phoneRules.page.title`)" />
            <RowGroup>
                <RowNote v-if="rows.length === 0" variant="empty">{{ t(`phoneRules.page.none`) }}</RowNote>
                <RouterLink v-for="row in rows" :key="row.id" :to="here(page.phones(row.id))" class="block">
                    <Row interactive chevron icon="mobile" :title="row.id" :description="row.user">
                        <template #meta>
                            <StatusBadge
                                v-if="row.asks > 0"
                                size="xs"
                                variant="warning"
                                loud
                                :label="t(`phoneRules.door.asks`, { count: row.asks }, row.asks)"
                            />
                            <StatusBadge v-else size="xs" :variant="row.tone" :label="row.words" class="whitespace-normal text-end" />
                        </template>
                    </Row>
                </RouterLink>
                <RouterLink v-if="mayConnect" :to="here(page.phones(CONNECT))" class="block">
                    <Row interactive chevron icon="plus" :title="t(`phoneRules.connect.title`)" />
                </RouterLink>
            </RowGroup>
        </Page>
    </Await>
</template>
