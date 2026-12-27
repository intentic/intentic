<!-- AN EMPTY CHAT WITH NOTHING TO RUN ON: which AI plan the reader has, one press each, straight into that provider's
     sign-in (Sandbox ▸ Models, `modelsHref`). The first thing a new sandbox asks, since no agent starts without it.
     (2026-12-21) A new sandbox used to open on a free trial of ours, with connecting a plan a grey line under it. Of the 15
     cloud newcomers who used the trial in its last four weeks, 8 never got a finished answer from it, and none of the four
     people who came back a day later was relying on it. The trial is gone, and this stands where it was offered.
     Four presses and the way to the rest, never the whole list: the plans most people arrive with, one of them free. Under
     them, for a reader with another sandbox, the way to have its plans and all else here (parts/copies/CopyOffer.vue). -->
<script setup lang="ts">
import { providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, onBeforeUnmount, ref } from "vue";
import { RouterLink } from "vue-router";
import { modelsHref } from "../../../../lib/routes/modelsPath";
import { startersOnBoard } from "../../../../models/starters/starters";
import { useAudience } from "../../../../app/useAudience";
import CopyOffer from "../../../../parts/copies/CopyOffer.vue";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import { useOrgPolicy } from "../../../../client/sandbox/access/useOrgPolicy";
import { registerMark } from "../../../tour/tourMarks";
import { ACCOUNT_NUDGE, PLANS_OFFERED } from "../../accounts/accountNudge";
import PlanElsewhere from "./PlanElsewhere.vue";

const t = useT();

// Where the organisation holds the AI accounts, none can be connected here: who does it is said instead of offering it.
const { policy, modeOf } = useOrgPolicy();
const heldBy = computed(() => (modeOf(`models`) === `open` ? undefined : policy.value?.orgName));

// The plans offered by name, as the site names them; a reader with another one is a press away from the full list.
const OFFERED = [`claude`, `codex`, `gemini`, `grok`] as const;
const plans = OFFERED.map((id) => ({ id, spec: providerSpec(id) }));
// Somebody new to all this is told what a plan is for.
const { maker } = useAudience();

const nudge = inject(ACCOUNT_NUDGE, ref(0));

// While these are on screen the notice over the composer has nothing to add, and the checklist's own marks for this step
// (the rail's, and Sandbox ▸ Models' beside the chat) have nothing to point at, so this outranks both.
const offered = inject(PLANS_OFFERED, ref(false));
offered.value = true;
const mark = registerMark(`models`, `chat`, 4);
onBeforeUnmount(() => {
    offered.value = false;
    mark.release();
});
</script>

<template>
    <div v-if="heldBy !== undefined" class="m-auto flex w-full max-w-sm flex-col gap-1 px-2 text-center" data-first-plans-held>
        <h2 class="text-base font-semibold text-content">{{ t(`common.access.title.org`, { org: heldBy, place: t(`shared.models`) }) }}</h2>
        <p class="text-xs text-muted">{{ t(`common.access.line.org`) }}</p>
    </div>
    <div v-else class="m-auto flex w-full max-w-sm flex-col items-center gap-4 px-2 text-center" data-first-plans>
        <div class="flex flex-col gap-1">
            <h2 class="text-base font-semibold text-content">{{ maker ? t(`chat.firstPlans.plain.title`) : t(`chat.firstPlans.title`) }}</h2>
            <p class="text-xs text-muted">{{ maker ? t(`chat.firstPlans.plain.line`) : t(`chat.firstPlans.line`) }}</p>
        </div>
        <PlanElsewhere />
        <!-- Keyed by the nudge, so each press on a composer that cannot send shakes them again. -->
        <div :key="nudge" class="grid w-full grid-cols-2 gap-2" :class="{ 'ui-shake': nudge > 0 }">
            <Button
                v-for="plan in plans"
                :key="plan.id"
                :as="RouterLink"
                :to="modelsHref({ provider: plan.id })"
                tier="boring"
                :data-first-plan="plan.id"
            >
                <span class="flex items-baseline gap-2">
                    <ProviderLogo :provider="plan.id" class="self-center" />
                    {{ plan.spec?.accountLabel ?? plan.id }}
                    <span v-if="plan.spec?.access.kind === `free`" class="text-2xs font-medium text-success">{{ t(`connect.connect.free`) }}</span>
                </span>
            </Button>
        </div>
        <RouterLink :to="modelsHref()" class="touch-target text-xs text-link hover:underline" data-first-plan-other>{{
            t(`chat.firstPlans.other`)
        }}</RouterLink>
        <CopyOffer v-if="!startersOnBoard" />
    </div>
</template>
