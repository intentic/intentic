<script setup lang="ts">
import type { Measure, PresetItem } from "@intentic/sandbox-contract/schemas/compliance";
import { Button, Row, RowGroup, StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import HintedTitle from "./HintedTitle.vue";
import MoreExplainer from "./MoreExplainer.vue";
import PresetGroup from "./PresetGroup.vue";
import ProtectionsOutline from "./ProtectionsOutline.vue";
import { keyOf, measureHref, planProtections, statusTone } from "./dataProtection";
import { useComplianceReport, usePreset } from "./useCompliance";
import { useRecommends } from "./useRecommends";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

// Step 1: every protection the sandbox offers, sorted by what the reader can do about it: the public-office preset's
// changes (PresetGroup.vue), what is in place, and what else could be switched on where it lives. One list where there
// were two: the protections under six GDPR headings and the preset below them named most switches twice. What each
// protection does is behind the (i) beside its name: the name says enough to scan the list, and three lines of
// explanation under every row made the list the longest thing on the page.
//
// The posture decides what leads (useRecommends.ts). Under Secure the preset is the one errand here: Simple is it alone,
// and the rest is the page's Advanced side. Under Comfort there is no errand: Simple is what is in place, and Advanced
// adds what else there is, the preset last.

const t = useT();
const recommends = useRecommends();
const { report, isLoading: reportLoading } = useComplianceReport();
const { items, isLoading: presetLoading } = usePreset();
const advanced = usePageAdvanced();

const plan = computed(() => planProtections(report.value?.measures ?? [], items.value ?? [], recommends.value === true));

const nameOf = (measure: Measure): string => t(`sandbox.dataProtection.measure.${keyOf(measure.id)}.name`);
const whatOf = (measure: Measure): string => t(`sandbox.dataProtection.measure.${keyOf(measure.id)}.what`);
const statusOf = (measure: Measure): string => t(`sandbox.dataProtection.status.${measure.status}`);
const reasonOf = (item: PresetItem): string => t(`sandbox.dataProtection.unavailable.${keyOf(item.id)}`);
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- Unread, the list a new sandbox gets (ProtectionsOutline.vue). -->
        <ProtectionsOutline v-if="recommends === undefined || reportLoading || presetLoading" />
        <template v-else>
            <PresetGroup v-if="recommends" :entries="plan.preset" recommends />

            <RowGroup v-if="(advanced || !recommends) && plan.inPlace.length > 0" :label="t(`sandbox.dataProtection.inPlace`)">
                <Row v-for="measure in plan.inPlace" :key="measure.id">
                    <template #title><HintedTitle :title="nameOf(measure)">{{ whatOf(measure) }}</HintedTitle></template>
                    <template #control>
                        <div class="flex items-center gap-2">
                            <StatusBadge :variant="statusTone(measure.status, recommends)" :label="statusOf(measure)" size="xs" />
                            <Button v-if="measureHref(measure.id) !== undefined" :as="RouterLink" :to="measureHref(measure.id)" size="small" tier="quiet">
                                {{ t(`sandbox.dataProtection.change`) }}
                            </Button>
                        </div>
                    </template>
                </Row>
            </RowGroup>

            <RowGroup v-if="advanced && plan.more.length > 0" :label="t(`sandbox.dataProtection.more`)">
                <template #info>
                    <MoreExplainer />
                </template>
                <Row v-for="entry in plan.more" :key="entry.measure.id" indent>
                    <template #title><HintedTitle :title="nameOf(entry.measure)">{{ whatOf(entry.measure) }}</HintedTitle></template>
                    <template #control>
                        <div class="flex items-center gap-2">
                            <StatusBadge :variant="statusTone(entry.measure.status, recommends)" :label="statusOf(entry.measure)" size="xs" />
                            <Button v-if="measureHref(entry.measure.id) !== undefined" :as="RouterLink" :to="measureHref(entry.measure.id)" size="small" tier="quiet">
                                {{ t(`sandbox.dataProtection.change`) }}
                            </Button>
                        </div>
                    </template>
                    <template v-if="entry.unavailable.length > 0" #below>
                        <p v-for="item in entry.unavailable" :key="item.id" class="text-xs text-muted">{{ reasonOf(item) }}</p>
                    </template>
                </Row>
            </RowGroup>

            <PresetGroup v-if="!recommends && advanced" :entries="plan.preset" :recommends="false" />
        </template>
    </div>
</template>
