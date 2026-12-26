<!-- The (i) of the Changelog group: a commit message as it is written with the setting on, its line for users marked, then
     which changes get one. -->
<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import HintCard from "../../../../../components/hint/HintCard.vue";
import { AREA_GOOD, FIGURE } from "../../../../../components/explainerAtoms";

const t = useT();

// A sample subject and the trailer's own name, which no language translates.
const SUBJECT = `fix(search): debounce the query input`;
const TRAILER = `Release-Note:`;
</script>

<template>
    <InfoHint :label="t(`settings.explainers.about`, { name: t(`sandbox.agentChangelog.changelog`) })" wide>
        <HintCard :title="t(`sandbox.explainers.changelog.title`)">
            <!-- The figure is the message itself: a frame drawn inside it for the commit would be a third around one line. -->
            <figure :class="FIGURE" class="font-mono text-2xs">
                <span class="px-2 text-muted">{{ SUBJECT }}</span>
                <span class="rounded-md px-2 py-1" :class="AREA_GOOD"
                    ><span class="font-medium">{{ TRAILER }}</span> {{ t(`sandbox.explainers.changelog.note`) }}</span
                >
            </figure>
            <div class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5 text-muted">
                <Icon name="check" class="text-success" aria-hidden="true" />
                <span>{{ t(`sandbox.explainers.changelog.noticed`) }}</span>
                <Icon name="minus" class="text-subtle" aria-hidden="true" />
                <span>{{ t(`sandbox.explainers.changelog.internal`) }}</span>
            </div>
        </HintCard>
    </InfoHint>
</template>
