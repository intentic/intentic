<script setup lang="ts">
import { Icon, InfoHint, type Tone, toneDot, toneFill, toneInk, toneRim } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { BOX, FIGURE, LANE } from "../../../components/explainerAtoms";

// The (i) beside "In use": every place is a recipient in the officer's record, and the one line that matters among them
// is the EEA's border. Drawn as the border itself, a dashed rule with two places inside and one past it; under each
// place the fact its row wears (dataProtection.ts flowFacts), so the warning dot on a real row reads as what it is: a
// transfer to a third country, which needs a legal basis of its own (GDPR chapter V). Sample places, said so. Under
// Comfort the rows wear no warning, so neither does the far side of the border.

const { recommends } = defineProps<{ recommends: boolean }>();

const t = useT();
const abroad = computed<Tone>(() => (recommends ? `warning` : `neutral`));

const INSIDE = computed(
    () =>
        [
            { key: `mail`, icon: `envelope`, label: t(`sandbox.dataProtection.kind.emailImap`) },
            { key: `model`, icon: `sparkles`, label: t(`sandbox.dataProtection.kind.modelEndpoint`) },
        ] as const,
);
// A region is the operator's own word, the same in every language.
const REGION_IN = `EU`;
const REGION_OUT = `US`;

const FACT = `flex min-w-0 items-center gap-1 text-[0.625rem] leading-none`;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.dataProtection.step.places`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.dataProtection.explainer.places.title`) }}</p>

            <figure :class="FIGURE">
                <!-- Two grounds and the border between them: the EEA quiet, the rest of the world in the tint its rows' dots wear. -->
                <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] overflow-hidden rounded-md">
                    <div class="flex min-w-0 flex-col gap-2 border-r-2 border-dashed border-line-strong bg-card/50 p-2">
                        <span :class="LANE" class="flex min-w-0 flex-col gap-0.5">
                            <span class="flex items-center gap-1 text-content"
                                ><Icon name="globe" class="text-subtle" />{{ t(`sandbox.dataProtection.explainer.places.eea`) }}</span
                            >
                            <span class="truncate text-[0.625rem] font-normal">{{ t(`sandbox.dataProtection.explainer.places.eeaName`) }}</span>
                        </span>
                        <span v-for="place in INSIDE" :key="place.key" class="flex min-w-0 flex-col items-start gap-1">
                            <span :class="BOX" class="max-w-full"
                                ><Icon :name="place.icon" class="shrink-0 text-subtle" /><span class="truncate">{{ place.label }}</span></span
                            >
                            <span :class="FACT" class="text-muted"
                                ><span :class="toneDot(`neutral`, `size-1.5 shrink-0 rounded-full`)" />{{ REGION_IN }}</span
                            >
                        </span>
                    </div>
                    <div :class="toneFill(abroad, `soft`, `flex min-w-0 flex-col gap-2 p-2`)">
                        <span :class="[LANE, toneInk(abroad)]" class="flex items-center gap-1"
                            ><Icon name="arrow-right" />{{ t(`sandbox.dataProtection.explainer.places.transfer`) }}</span
                        >
                        <span class="flex min-w-0 flex-col items-start gap-1">
                            <span :class="BOX" class="max-w-full"
                                ><Icon name="sparkles" class="shrink-0 text-subtle" /><span class="truncate">{{
                                    t(`sandbox.dataProtection.kind.modelProvider`)
                                }}</span></span
                            >
                            <span :class="[FACT, toneInk(abroad)]"
                                ><span :class="toneDot(abroad, `size-1.5 shrink-0 rounded-full`)" /><span class="truncate">{{
                                    t(`sandbox.dataProtection.outsideEeaIn`, { region: REGION_OUT })
                                }}</span></span
                            >
                        </span>
                        <!-- What crossing the border asks for. -->
                        <span
                            :class="
                                toneRim(
                                    abroad,
                                    `strong`,
                                    `mt-auto flex min-w-0 items-start gap-1.5 border-t border-dashed pt-1.5 text-2xs leading-snug`,
                                )
                            "
                        >
                            <Icon name="file-edit" :class="toneInk(abroad, `shrink-0`)" />
                            <span class="flex min-w-0 flex-col">
                                <span class="text-content">{{ t(`sandbox.dataProtection.explainer.places.legalBasis`) }}</span>
                                <span class="text-[0.625rem] text-subtle">{{ t(`sandbox.dataProtection.explainer.places.chapter`) }}</span>
                            </span>
                        </span>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.dataProtection.explainer.places.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
