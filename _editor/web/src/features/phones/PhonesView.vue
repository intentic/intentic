<!-- The phones a reader manages or carries: one phone's rules, or the list to pick it from when there are several. -->
<script setup lang="ts">
import { Await, Notice, Page, PageHeader, Row, RowGroup, RowNote, SkeletonRows, StatusBadge } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { here, page } from "../../lib/routes/links";
import { holdingOf, holdingWords } from "../../models/phone-rules/holding";
import { usePhones } from "../../models/phone-rules/usePhoneRules";
import PhonePage from "./PhonePage.vue";

const t = useT();
const route = useRoute();
const { loaded, phones } = usePhones();
const now = useNow(true, 60_000);

const named = computed(() => {
    const phone = route.params[`phone`];
    return typeof phone === `string` && phone !== `` ? phone : undefined;
});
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
    <Await :of="loaded" :imprint="`phones.${named ?? ``}`">
        <template #fallback>
            <Page>
                <PageHeader title="" />
                <RowGroup><SkeletonRows :rows="4" description control /></RowGroup>
            </Page>
        </template>
        <template #failed="{ error }">
            <Page>
                <PageHeader :title="t(`phoneRules.page.title`)" />
                <Notice tone="danger">{{ error }}</Notice>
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
                            <StatusBadge v-else size="xs" :variant="row.tone" :label="row.words" />
                        </template>
                    </Row>
                </RouterLink>
            </RowGroup>
        </Page>
    </Await>
</template>
