<!-- Agent engines before they are read: the group under its fixed title, each engine's row in the shape an installed one
     lands in (its mark, name and badge, version, the source picker and a button). The header's actions are the caller's:
     the card's live refresh (EnginesCard.vue), or a block of its size in the page's outline (EnvironmentOutline.vue). -->
<script setup lang="ts">
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
// Each engine as a typical list lands: the first ones installed here with an update offered and a version to go back to,
// which takes their verbs to a line of their own; the rest the image's copy, with the source picker alone.
const ENGINES = [
    { name: `w-20`, badges: [`w-14`, `w-28`], buttons: [`w-28`, `w-24`] },
    { name: `w-12`, badges: [`w-14`, `w-28`], buttons: [`w-28`, `w-24`] },
    { name: `w-12`, badges: [`w-14`, `w-28`], buttons: [`w-20`] },
    { name: `w-10`, badges: [`w-16`], buttons: [] },
    { name: `w-20`, badges: [`w-16`], buttons: [] },
    { name: `w-16`, badges: [`w-16`], buttons: [] },
] as const;
</script>

<template>
    <RowGroup :label="t(`sandbox.enginesCard.agentEngines`)">
        <template #actions>
            <slot name="actions"><span class="skeleton block size-5" aria-hidden="true" /></slot>
        </template>
        <Row v-for="(engine, index) in ENGINES" :key="index" aria-hidden="true">
            <template #lead><span class="skeleton block size-4.5 shrink-0" /></template>
            <template #title>
                <span class="flex min-h-[1lh] items-center gap-x-2">
                    <span class="skeleton block h-3" :class="engine.name" />
                    <span v-for="badge in engine.badges" :key="badge" class="skeleton block h-4 rounded-full" :class="badge" />
                </span>
            </template>
            <template #description><span class="flex min-h-[1lh] items-center"><span class="skeleton block h-2.5 w-12" /></span></template>
            <template #control>
                <span class="skeleton block h-7 w-32 rounded-md" />
                <span v-for="button in engine.buttons" :key="button" class="skeleton block h-7 rounded-md" :class="button" />
            </template>
        </Row>
    </RowGroup>
</template>
