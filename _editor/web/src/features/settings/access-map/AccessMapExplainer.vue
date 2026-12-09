<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { BOX, FIGURE, LANE } from "../../../components/explainerAtoms";

// The (i) beside the access map's tally: the map in miniature, in the middle of being read. Its three columns as the
// stage draws them (AccessMapStage.vue: the account, its sandboxes, what they reach), one sandbox under the pointer
// and lit in the link's ink with its ties, the rest of the map dimmed, which is what pointing at anything does
// (accountGraph.ts lightingOf). Bars stand in for names; a sample, said so.

const t = useT();

// Grid cells, three columns of three rows; the ties run between their centres in a 300 × 90 drawing stretched over
// the grid, so a centre is x 50 / 150 / 250 and y 15 / 45 / 75 whatever the card's width.
const SANDBOXES = [
    { key: `a`, row: `row-start-1`, name: `w-8`, lit: false },
    { key: `b`, row: `row-start-2`, name: `w-10`, lit: true },
    { key: `c`, row: `row-start-3`, name: `w-6`, lit: false },
] as const;
const MACHINES = [
    { key: `desktop`, icon: `desktop`, row: `row-start-1`, lit: true },
    { key: `server`, icon: `server`, row: `row-start-2`, lit: true },
    { key: `mobile`, icon: `mobile`, row: `row-start-3`, lit: false },
] as const;
const DIM_TIES = `M50 45 L150 15 M50 45 L150 75 M150 15 L250 15 M150 75 L250 75`;
const LIT_TIES = `M50 45 L150 45 M150 45 L250 15 M150 45 L250 45`;

const LIT = `border-link text-link shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-link)_14%,transparent)]`;
const PLATE = `relative grid size-6 place-items-center rounded-md border bg-card text-2xs`;
</script>

<template>
    <InfoHint :label="t(`settings.explainers.about`, { name: t(`settings.section.access`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`settings.accessMap.explainer.title`) }}</p>

            <figure :class="FIGURE">
                <div class="grid grid-cols-3 text-center">
                    <span :class="LANE">{{ t(`settings.accessMap.you`) }}</span>
                    <span :class="LANE">{{ t(`settings.accessMap.columnSandboxes`) }}</span>
                    <span :class="LANE" class="truncate">{{ t(`settings.accessMap.columnReaches`) }}</span>
                </div>
                <div class="relative grid h-24 grid-cols-3 grid-rows-3 place-items-center">
                    <svg viewBox="0 0 300 90" preserveAspectRatio="none" class="absolute inset-0 size-full" aria-hidden="true">
                        <path :d="DIM_TIES" fill="none" class="stroke-line" stroke-width="1" vector-effect="non-scaling-stroke" />
                        <path :d="LIT_TIES" fill="none" class="stroke-link" stroke-width="1.75" vector-effect="non-scaling-stroke" />
                    </svg>
                    <!-- The account, tied to the lit sandbox, so lit too. -->
                    <span class="relative col-start-1 row-start-2 grid size-7 place-items-center rounded-full border bg-card" :class="LIT">
                        <Icon name="user" />
                    </span>
                    <span
                        v-for="sandbox in SANDBOXES"
                        :key="sandbox.key"
                        :class="[BOX, sandbox.row, sandbox.lit ? LIT : `opacity-50`]"
                        class="relative col-start-2"
                    >
                        <Icon name="box" :class="sandbox.lit ? `` : `text-subtle`" />
                        <span class="h-1.5 rounded-full" :class="[sandbox.name, sandbox.lit ? `bg-link/60` : `bg-line-strong`]" />
                        <!-- The pointer resting on it: what lit it. -->
                        <Icon v-if="sandbox.lit" name="pointer" class="absolute -bottom-2.5 -right-2 text-sm text-content" />
                    </span>
                    <span
                        v-for="machine in MACHINES"
                        :key="machine.key"
                        :class="[PLATE, machine.row, machine.lit ? LIT : `border-line text-subtle opacity-50`]"
                        class="col-start-3"
                    >
                        <Icon :name="machine.icon" />
                    </span>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`settings.accessMap.explainer.sample`) }}</figcaption>
            </figure>

            <p class="m-0 flex items-center gap-2 text-muted">
                <Icon name="pointer" class="shrink-0 text-subtle" />{{ t(`settings.accessMap.explainer.point`) }}
            </p>
        </div>
    </InfoHint>
</template>
