<script setup lang="ts">
import type { DataFlow } from "@intentic/sandbox-contract/schemas/compliance";
import { Notice, Row, RowGroup, type Tone, toneDot, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import HintedTitle from "./HintedTitle.vue";
import IdleExplainer from "./IdleExplainer.vue";
import PlacesExplainer from "./PlacesExplainer.vue";
import PlacesSummary from "./PlacesSummary.vue";
import { flowFacts, flowTitle, GROUP_ICON, keyOf, questionText, sortFlows } from "./dataProtection";
import type { usePlaceFaces } from "./usePlaceFaces";

// Where data goes, once it is read (PlacesStep.vue): a view over its props, so both postures and both levels of detail are
// tested as they are drawn.
//
// The posture decides who it is written for. Under Secure it is the officer's list of recipients: what only the office can
// find out comes first, since it is the step's one errand, then the places in use, one row each with its three facts on
// one line. Under Comfort there is no errand: Simple is who receives what (PlacesSummary.vue), and the officer's list is
// Advanced, its facts plain and each question a quiet line on its own place's row. Until 2026-12-22 a Comfort sandbox
// opened on "2 open questions for your office" and an amber dot on every provider outside the EEA, for a setup nobody was
// asked to change.
//
// Either way Advanced ends with what a single switch would open. The places were seven cards of their own until
// 2026-10-13, each row wearing the same three pills, so nothing stood out. A row is its name and its facts; which data it
// receives and the hosts it reaches are behind the (i) beside the name, for the officer filling in the record.

const { flows, recommends, advanced, faceOf } = defineProps<{
    flows: readonly DataFlow[];
    recommends: boolean;
    advanced: boolean;
    faceOf: ReturnType<typeof usePlaceFaces>[`faceOf`];
}>();

const t = useT();
const list = computed(() => sortFlows(flows));
const questions = computed(() => list.value.inUse.filter((flow): flow is DataFlow & { question: string } => flow.question !== undefined));

// A neutral fact is plain reading text rather than the tone's faint ink: it is most of what the line says.
const inkOf = (tone: Tone): string => (tone === `neutral` ? `text-muted` : toneInk(tone));

const dataOf = (flow: DataFlow): string => t(`sandbox.dataProtection.data.${keyOf(flow.kind)}`);
</script>

<template>
    <div class="flex flex-col gap-6">
        <Notice v-if="recommends && questions.length > 0" tone="warning">
            <p class="font-medium">{{ t(`sandbox.dataProtection.questionsTitle`, { count: questions.length }, questions.length) }}</p>
            <ul class="mt-1.5 flex flex-col gap-1">
                <li v-for="flow in questions" :key="flow.id">
                    <span class="font-medium">{{ flowTitle(flow) }}:</span> {{ questionText(flow.question) }}
                </li>
            </ul>
        </Notice>

        <template v-if="list.inUse.length > 0">
            <PlacesSummary v-if="!recommends && !advanced" :flows="list.inUse" :face-of="faceOf" />
            <RowGroup v-else :label="t(`sandbox.dataProtection.inUse`)">
                <template #info>
                    <PlacesExplainer :recommends />
                </template>
                <Row v-for="flow in list.inUse" :key="flow.id" :icon="GROUP_ICON[flow.group]" indent>
                    <template #title>
                        <HintedTitle :title="flowTitle(flow)">
                            {{ dataOf(flow) }}
                            <span v-if="flow.hosts.length > 0" class="mt-2 block font-mono text-2xs text-muted [overflow-wrap:anywhere]">{{
                                flow.hosts.join(` · `)
                            }}</span>
                        </HintedTitle>
                    </template>
                    <template #description>
                        <span class="flex flex-wrap gap-x-3 gap-y-0.5">
                            <span v-for="fact in flowFacts(flow, recommends)" :key="fact.text" class="flex items-center gap-1.5">
                                <span :class="toneDot(fact.tone, `size-1.5 shrink-0 rounded-full`)" aria-hidden="true"></span>
                                <span :class="inkOf(fact.tone)">{{ fact.text }}</span>
                            </span>
                        </span>
                    </template>
                    <template v-if="!recommends && flow.question !== undefined" #below>
                        <p class="text-xs text-muted">{{ t(`sandbox.dataProtection.leftBlank`, { question: questionText(flow.question) }) }}</p>
                    </template>
                </Row>
            </RowGroup>
        </template>

        <RowGroup v-if="advanced && list.idle.length > 0" :label="t(`sandbox.dataProtection.notInUse`)">
            <template #info>
                <IdleExplainer />
            </template>
            <Row v-for="flow in list.idle" :key="flow.id" :icon="GROUP_ICON[flow.group]" class="opacity-70">
                <template #title>
                    <HintedTitle :title="flowTitle(flow)">{{ dataOf(flow) }}</HintedTitle>
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
