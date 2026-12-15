<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import SandboxPlanCard from "../../settings/hosted-plan/SandboxPlanCard.vue";
import { useHostedPlan } from "../../../models/hosted-plan/useHostedPlan";
import { useSandbox } from "../../../client/sandbox/useSandbox";

// WHETHER THIS SANDBOX'S AWAKE TIME COSTS HOURS, answered on the page about what the sandbox uses. A limit belongs
// beside the thing it limits: shown only at account level, it reads as a limit on every sandbox, and one on the
// owner's own computer spends none. So a sandbox on its owner's computer says it is never metered, a hosted one shows its
// owner its plan and the hours that plan gives it (the Plan card, as on Overview), and a guest on a hosted one is told
// whose hours those are. Nothing at all where the platform hosts nothing, since there is nothing metered to speak of.

const t = useT();
const { active } = useSandbox();
const { state: plan } = useHostedPlan();

// The platform runs machines at all: its plan state carries a hosted half only where it does.
const lane = computed(() => plan.value?.hosted !== undefined);
const onOurMachine = computed(() => (active.value?.hosted ?? null) !== null);
const owner = computed(() => active.value?.tier === `owner`);
const machine = computed(() => plan.value?.hosted?.machines.find((row) => row.sandboxId === active.value?.id));
</script>

<template>
    <template v-if="lane">
        <!-- On the owner's own computer: the question a limit anywhere else raises, answered where it is asked, in one
             line over the plans' limits, since it is a statement of what intentic never counts rather than a limit. -->
        <p v-if="!onOurMachine" class="flex items-start gap-2 text-xs leading-relaxed">
            <Icon name="desktop" class="shrink-0 text-muted" aria-hidden="true" />
            <span class="flex min-w-0 flex-wrap gap-x-1.5">
                <span class="font-medium text-content">{{ t(`sandbox.sandboxHours.ownComputer`) }}</span>
                <span class="text-muted">{{ t(`sandbox.sandboxHours.ownComputerNeverMetered`) }}</span>
            </span>
        </p>

        <!-- Hosted, read by its owner: its plan, whose hours these are (SandboxPlanCard.vue, the Overview's card too). -->
        <SandboxPlanCard v-else-if="owner && machine && active" :sandbox-id="active.id" />

        <!-- Hosted, read by a guest: the hours are the owner's to spend and to buy, never the reader's. -->
        <p v-else-if="!owner" class="flex items-start gap-2 text-xs leading-relaxed">
            <Icon name="server" class="shrink-0 text-muted" aria-hidden="true" />
            <span class="flex min-w-0 flex-wrap gap-x-1.5">
                <span class="font-medium text-content">{{ t(`sandbox.sandboxHours.hostedForOwner`) }}</span>
                <span class="text-muted">{{ t(`sandbox.sandboxHours.ownersHours`) }}</span>
            </span>
        </p>
    </template>
</template>
