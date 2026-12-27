<!-- The model a run button would start, on its caret half (the kit's AgentRunButton, handed this by main.ts): the provider's
     mark, the model's name and the effort it runs at, or, `compact`, the mark and the model's tier alone, as a card on the
     agents board says it. All in the button's own ink. Nothing at all where nothing here could run it. -->
<script setup lang="ts">
import { AgentHarnessSchema } from "@intentic/sandbox-contract/schemas/agent";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import type { AgentRunChoice } from "@intentic/ui";
import { computed } from "vue";
import { accessKnown, providerReadyOn, runningHarness } from "../../models/providers/access";
import { effortRungOf } from "../../models/providers/effortScale";
import { modelTierOf } from "../../models/providers/modelTier";
import EffortRungs from "./EffortRungs.vue";
import ProviderLogo from "./ProviderLogo.vue";
import TierDots from "./TierDots.vue";

const { choice, compact = false } = defineProps<{ choice: AgentRunChoice; compact?: boolean }>();

const auto = computed(() => choice.auto === true);
// A loop this build does not name is judged as the provider's own.
const harness = computed(() => AgentHarnessSchema.safeParse(choice.harness).data ?? `native`);
const named = computed(() => choice.model !== `` && (!accessKnown.value || providerReadyOn(choice.provider, runningHarness(choice.provider, harness.value))));
const tier = computed(() => modelTierOf(choice.provider, choice.model));
const ladder = computed(() => effortRungOf(choice.effort, choice.provider, choice.model, choice.thinking, harness.value));
</script>

<template>
    <!-- The caret's name and its tooltip say all of this in words. -->
    <span v-if="auto" class="flex min-w-0 items-center gap-1 text-2xs" data-run-face aria-hidden="true">
        <Icon name="sparkles" class="shrink-0" />
        <span>{{ choice.label }}</span>
    </span>
    <span v-else-if="named" class="flex min-w-0 items-center gap-1 text-2xs" data-run-face :data-model-tier="tier" aria-hidden="true">
        <ProviderLogo :provider="choice.provider" class="shrink-0" />
        <TierDots v-if="compact && tier !== undefined" :tier="tier" />
        <template v-if="!compact">
            <span class="max-w-36 truncate">{{ shortModelLabel(choice.label) }}</span>
            <EffortRungs v-if="ladder !== undefined" :rungs="ladder.rungs" :rung="ladder.rung" ink />
        </template>
    </span>
</template>
