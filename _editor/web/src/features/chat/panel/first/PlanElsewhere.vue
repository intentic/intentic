<!-- The AI plan the reader has in the sandbox they use, for this one with one press. Nothing where none can go. -->
<script setup lang="ts">
import { Button, Notice, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { usualSource } from "../../../../models/copies/copyFrom";
import { usePlanElsewhere } from "../../../../models/copies/planElsewhere";
import { pinnedSandboxes } from "../../../../models/home/pinnedSandboxes";

const t = useT();
const { sandboxes, activeSandboxId, active } = useSandbox();
const source = computed(() =>
    active.value?.tier === `owner` && supportsRoute(`copies.state`)
        ? usualSource(sandboxes.value, activeSandboxId.value, pinnedSandboxes.value)
        : undefined,
);
const { plans, from, bring, busy, failure } = usePlanElsewhere(source);
</script>

<template>
    <div v-if="plans && from" class="flex w-full flex-col gap-2" data-plan-elsewhere>
        <Button tier="accent" :label="t(`chat.firstPlans.from`, { plan: plans, name: from.name })" :loading="busy" @click="bring">
            <template #icon><SandboxLogo :image="from.image ?? null" :name="from.name" :size="16" /></template>
        </Button>
        <Notice v-if="failure" :of="failure" />
    </div>
</template>
