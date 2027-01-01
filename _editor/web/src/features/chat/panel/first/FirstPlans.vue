<!-- AN EMPTY CHAT WITH NOTHING TO RUN ON: which AI plan the reader has, one press each, straight into that provider's
     sign-in (Sandbox ▸ Models, `modelsHref`). The first thing a new sandbox asks, since no agent starts without it.
     (2026-12-21) A new sandbox used to open on a free trial of ours, with connecting a plan a grey line under it. Of the 15
     cloud newcomers who used the trial in its last four weeks, 8 never got a finished answer from it, and none of the four
     people who came back a day later was relying on it. The trial is gone, and this stands where it was offered.
     A few presses and the way to the rest, never the whole list: the plans most people arrive with, then the ways in that
     cost nothing, under their own line. (2026-12-31) The free one was a "Free" beside one of four plans, under "Your agents
     run on the plan you already have": of 19 recorded newcomers who reached this, 10 left without pressing anything. Both
     free ways are ones their vendor allows here: a free Devin account, and Google's free API key, which its panel leads with
     because Google's terms forbid the sign-in beside it (ProviderPanel.vue).
     Under them, for a reader with another sandbox, the way to have its plans and all else here (parts/copies/CopyOffer.vue). -->
<script setup lang="ts">
import { providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { Button, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, onBeforeUnmount, ref, useId } from "vue";
import { RouterLink } from "vue-router";
import { modelsHref } from "../../../../lib/routes/modelsPath";
import { startersOnBoard } from "../../../../models/starters/starters";
import { track } from "../../../../app/analytics";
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
const PAID = [`claude`, `codex`, `grok`] as const;
const FREE = [`devin`, `gemini`] as const;
const named = (ids: readonly string[]) => ids.map((id) => ({ id, name: providerSpec(id)?.accountLabel ?? id }));
const groups = [
    { key: `paid`, plans: named(PAID), columns: `grid-cols-3` },
    { key: `free`, plans: named(FREE), columns: `grid-cols-2` },
];
const freeId = useId();
// Somebody new to all this is told what a plan is for.
const { maker } = useAudience();

const nudge = inject(ACCOUNT_NUDGE, ref(0));

// While these are on screen the notice over the composer has nothing to add, and the checklist's own marks for this step
// (the rail's, and Sandbox ▸ Models' beside the chat) have nothing to point at, so this outranks both.
const offered = inject(PLANS_OFFERED, ref(false));
offered.value = true;
if (heldBy.value === undefined) {
    track(`plan_choice_shown`, {});
}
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
        <div :key="nudge" class="flex w-full flex-col gap-4" :class="{ 'ui-shake': nudge > 0 }">
            <div v-for="group in groups" :key="group.key" class="flex flex-col gap-2" role="group" :aria-labelledby="group.key === `free` ? freeId : undefined">
                <p v-if="group.key === `free`" :id="freeId" class="text-sm font-medium text-content">{{ t(`chat.firstPlans.free`) }}</p>
                <div class="grid gap-2" :class="group.columns">
                    <Button
                        v-for="plan in group.plans"
                        :key="plan.id"
                        :as="RouterLink"
                        :to="modelsHref({ provider: plan.id })"
                        tier="boring"
                        :data-first-plan="plan.id"
                        @click="track(`plan_choice_taken`, { plan: plan.id })"
                    >
                        <span class="flex items-center gap-2"><ProviderLogo :provider="plan.id" />{{ plan.name }}</span>
                    </Button>
                </div>
            </div>
        </div>
        <RouterLink :to="modelsHref()" :class="ui.textButton({ flush: true })" data-first-plan-other @click="track(`plan_choice_taken`, { plan: `other` })">{{
            t(`chat.firstPlans.other`)
        }}</RouterLink>
        <CopyOffer v-if="!startersOnBoard" />
    </div>
</template>
