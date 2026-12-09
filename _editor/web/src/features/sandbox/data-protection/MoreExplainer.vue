<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { BOX, FIGURE, LANE } from "../../../components/explainerAtoms";

// The (i) beside "More you can switch on": unlike Recommended above it, nothing here is applied from this page. Each row
// is off here and carries a Change that leads to the page the protection lives on (dataProtection.ts MEASURE_LINKS),
// where it is switched on: drawn as three sample rows, the same switch off on the left and on at its own page on the
// right. Optional, which the headline says; samples, which the caption says.

const t = useT();

const ROWS = computed(
    () =>
        [
            {
                key: `trusted`,
                name: t(`sandbox.dataProtection.measure.trustedProviders.name`),
                page: t(`sandbox.sandboxNav.privacyShield`),
                icon: `eye-slash`,
            },
            { key: `areas`, name: t(`sandbox.dataProtection.measure.areas.name`), page: t(`sandbox.words.access`), icon: `shield` },
            { key: `local`, name: t(`sandbox.dataProtection.measure.localModels.name`), page: t(`shared.models`), icon: `sparkles` },
        ] as const,
);

// A switch drawn small, off here and on at its page: the shape every toggle in the editor has.
const TRACK = `flex h-2.5 w-4.5 shrink-0 items-center rounded-full p-px`;
const KNOB = `size-2 rounded-full bg-card`;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.dataProtection.more`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.dataProtection.explainer.more.title`) }}</p>

            <figure :class="FIGURE">
                <div class="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2.5 gap-y-2">
                    <span :class="LANE" class="col-span-2">{{ t(`sandbox.dataProtection.explainer.more.here`) }}</span>
                    <span :class="LANE">{{ t(`sandbox.dataProtection.explainer.more.there`) }}</span>
                    <template v-for="row in ROWS" :key="row.key">
                        <!-- The row on this page: off, and its name. -->
                        <span class="flex min-w-0 items-center gap-1.5 text-2xs leading-tight text-content">
                            <span :class="TRACK" class="justify-start bg-line-strong" aria-hidden="true"><span :class="KNOB" /></span>
                            <span class="min-w-0">{{ row.name }}</span>
                        </span>
                        <!-- Its Change, which leaves for the page the protection lives on. -->
                        <span class="flex items-center gap-0.5 text-2xs text-accent">
                            {{ t(`sandbox.dataProtection.change`) }}<Icon name="arrow-up-right" class="text-subtle" />
                        </span>
                        <!-- That page, where the same switch is on once it is changed there. -->
                        <span :class="BOX">
                            <Icon :name="row.icon" class="text-subtle" />{{ row.page }}
                            <span :class="TRACK" class="ms-1 justify-end bg-primary-fill" aria-hidden="true"><span :class="KNOB" /></span>
                        </span>
                    </template>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.dataProtection.explainer.more.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
