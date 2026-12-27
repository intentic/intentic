<!-- The checkout moved in a way a quick restart picks up, as a row of SandboxUpdateCard's "Built from your checkout" group:
     what moved, and the restart. One that needs a new image is DevRebuild's own row, with the rebuild on it. -->
<script setup lang="ts">
import type { CheckoutFreshness } from "@intentic/sandbox-contract/schemas/environment";
import { Notice, Row, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import CheckoutChanges from "../../environment/rebuild/CheckoutChanges.vue";
import { useDevRestart } from "./devRestart";
import RestartControl from "./RestartControl.vue";

const props = defineProps<{
    checkout: CheckoutFreshness;
    slug?: string | undefined;
    root?: string | undefined;
}>();

const t = useT();

const restart = useDevRestart(
    () => props.slug,
    () => props.root,
);
const { failed } = restart;
</script>

<template>
    <Row icon="refresh" tone="warning" indent :data-checkout-freshness="checkout.state">
        <template #title>{{ t(`sandbox.checkoutFreshness.restartHeading`) }}</template>
        <template #control><RestartControl :restart="restart" /></template>
        <template v-if="checkout.changes.length > 0" #below><CheckoutChanges :checkout="checkout" /></template>
    </Row>
    <RowNote v-if="failed" variant="block"><Notice :of="failed" class="text-2xs" /></RowNote>
</template>
