<!-- WHAT MOVED IN THE CHECKOUT, as a chip each. Their card sorts them by what picks them up: the new image, or the restart
     it ends in, with the packages the image lacks and the commit the checkout is at. -->
<script setup lang="ts">
import type { CheckoutChangeKind, CheckoutFreshness } from "@intentic/sandbox-contract/schemas/environment";
import { Icon, type IconName, InfoHint, toneInk, toneRim, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, BOX_GOOD, FIGURE, LANE } from "../../../../components/explainerAtoms";
import HintCard from "../../../../components/hint/HintCard.vue";

const { checkout } = defineProps<{ checkout: CheckoutFreshness }>();

const t = useT();

const KINDS = {
    "no-dev-mounts": { icon: `link-broken`, rebuilds: true, label: () => t(`sandbox.checkoutFreshness.changes.noDevMounts`) },
    dependencies: { icon: `boxes`, rebuilds: true, label: () => t(`sandbox.checkoutFreshness.changes.dependencies`) },
    dockerfile: { icon: `docker`, rebuilds: true, label: () => t(`sandbox.checkoutFreshness.changes.dockerfile`) },
    bins: { icon: `terminal`, rebuilds: true, label: () => t(`sandbox.checkoutFreshness.changes.bins`) },
    skills: { icon: `book`, rebuilds: true, label: () => t(`sandbox.checkoutFreshness.changes.skills`) },
    policy: { icon: `shield`, rebuilds: true, label: () => t(`sandbox.checkoutFreshness.changes.policy`) },
    dist: { icon: `box`, rebuilds: false, label: () => t(`sandbox.checkoutFreshness.changes.dist`) },
    source: { icon: `code`, rebuilds: false, label: () => t(`sandbox.checkoutFreshness.changes.source`) },
    netd: { icon: `globe`, rebuilds: false, label: () => t(`sandbox.checkoutFreshness.changes.netd`) },
} as const satisfies Readonly<Record<CheckoutChangeKind, { readonly icon: IconName; readonly rebuilds: boolean; readonly label: () => string }>>;

const drawn = computed(() => checkout.changes.map((kind) => ({ kind, ...KINDS[kind] })));
const lanes = computed(() =>
    [
        { key: `rebuild`, icon: `hammer` as const, name: t(`sandbox.checkoutFreshness.newImage`), kinds: drawn.value.filter((each) => each.rebuilds) },
        { key: `restart`, icon: `refresh` as const, name: t(`sandbox.checkoutFreshness.justRestart`), kinds: drawn.value.filter((each) => !each.rebuilds) },
    ].filter((lane) => lane.kinds.length > 0),
);
const rebuild = computed(() => checkout.state === `rebuild`);
const title = computed(() => t(rebuild.value ? `sandbox.checkoutFreshness.rebuildWhy` : `sandbox.checkoutFreshness.restartWhy`));
</script>

<template>
    <!-- The label heads the card's sheet on a phone, over the title. -->
    <InfoHint v-if="drawn.length > 0" :label="t(`sandbox.sandboxUpdateCard.builtFromCheckout`)" wide class="max-w-full *:min-w-0">
        <template #trigger>
            <span class="flex flex-wrap items-center gap-1.5" data-checkout-changes>
                <span
                    v-for="{ kind, icon, label, rebuilds } in drawn"
                    :key="kind"
                    :class="ui.chip({ size: `sm` }, toneRim(`warning`, `soft`), rebuild && rebuilds && toneInk(`warning`))"
                >
                    <Icon :name="icon" aria-hidden="true" />{{ label() }}
                </span>
            </span>
        </template>
        <HintCard :title="title">
            <figure :class="FIGURE">
                <div v-for="lane in lanes" :key="lane.key" class="flex items-center gap-2">
                    <span class="flex min-w-0 flex-1 flex-wrap gap-1.5">
                        <span v-for="{ kind, icon, label } in lane.kinds" :key="kind" :class="BOX"><Icon :name="icon" class="text-subtle" />{{ label() }}</span>
                    </span>
                    <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                    <span :class="BOX_GOOD"><Icon :name="lane.icon" />{{ lane.name }}</span>
                </div>
            </figure>
            <div v-if="checkout.missingDeps && checkout.missingDeps.length > 0" class="flex flex-col gap-1.5" data-checkout-missing-deps>
                <span :class="LANE">{{ t(`sandbox.checkoutFreshness.missingPackages`) }}</span>
                <ul class="m-0 flex list-none flex-wrap gap-1.5 p-0">
                    <li v-for="dep in checkout.missingDeps" :key="dep" class="font-mono" :class="BOX">{{ dep }}</li>
                </ul>
            </div>
            <span v-if="checkout.head !== undefined" class="flex items-center gap-1.5 font-mono text-2xs text-subtle"><Icon name="git-branch" aria-hidden="true" />{{ checkout.head }}</span>
        </HintCard>
    </InfoHint>
</template>
