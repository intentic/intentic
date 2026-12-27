<!-- The (i) at the end of a secret's way: what the agent sees and what the value does, drawn, with what the agent said of it
     (how it will be used, what a good one looks like) under the figure. The card itself says none of this. -->
<script setup lang="ts">
import { InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import ChatCardFacts, { type CardFact } from "../../../components/card/ChatCardFacts.vue";
import HintLanes from "../../../components/hint/HintLanes.vue";
import type { HintLane, LaneStep } from "../../../components/hint/hintLanes";
import { RULE_ICONS } from "../../../models/sandbox/guardrails/guardrailWords";

const t = useT();

const {
    name,
    way,
    guarded,
    usedFor = undefined,
    looksLike = undefined,
} = defineProps<{
    name: string;
    /** Where the value goes once it is given, stop by stop. */
    way: readonly LaneStep[];
    /** It goes unasked only to the hosts at the end of its way. */
    guarded: boolean;
    usedFor?: string | undefined;
    looksLike?: string | undefined;
}>();

// A value nobody is shown: a fixed run of dots, as the Secrets page draws one.
const MASKED = `••••••••`;

const lanes = computed<HintLane[]>(() => [
    { name: t(`needs.secret.agentSees`), steps: [{ icon: `key`, text: name, mono: true }] },
    { name: t(`needs.secret.valueGoes`), steps: [{ text: MASKED, mono: true }, ...way] },
    ...(guarded ? [{ name: t(`needs.secret.elsewhere`), steps: [{ icon: RULE_ICONS.ask, text: t(`needs.secret.asksYou`) }] }] : []),
]);
const facts = computed<CardFact[]>(() => [
    ...(usedFor === undefined ? [] : [{ key: `where`, label: t(`needs.secret.usedFor`), value: usedFor }]),
    ...(looksLike === undefined ? [] : [{ key: `hint`, label: t(`needs.secret.looksLike`), value: looksLike }]),
]);
</script>

<template>
    <InfoHint :label="t(`needs.secret.explainLabel`, { name })" wide>
        <HintLanes :title="t(`needs.secret.explain`)" :lanes="lanes">
            <ChatCardFacts :facts="facts" />
        </HintLanes>
    </InfoHint>
</template>
