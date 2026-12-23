<!-- The judge's log before it is read: the shape a log with entries has, the filter bar (drawn only once there are entries,
     so nothing can be typed in it yet) and decisions as they land, a command with its reason under it, the
     verdict and when at its end, and the chevron that opens it. Drawn by the log's own wait (AgentSafetyLog.vue) and by
     the wait for its code (SandboxActivity.vue), so the two cannot differ. -->
<script setup lang="ts">
import { Row, RowGroup, SearchBar } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
// The command and its reason, as wide as typical ones; two rows, the shortest log worth promising.
const DECISIONS = [
    [`w-52`, `w-80`],
    [`w-40`, `w-72`],
] as const;
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-2" aria-hidden="true">
            <SearchBar
                model-value=""
                variant="field"
                :placeholder="t(`sandbox.agentSafetyLog.filterDecisionsByCommand`)"
                class="min-w-[min(100%,14rem)] flex-1"
                disabled
            />
            <span class="skeleton block h-8 w-56 rounded-md max-md:h-10" />
        </div>
        <RowGroup :label="t(`sandbox.words.recentDecisions`)">
            <Row v-for="([command, reason], index) in DECISIONS" :key="index" chevron aria-hidden="true">
                <template #lead><span class="skeleton block size-4.5 shrink-0" /></template>
                <template #title><span class="flex min-h-[1lh] items-center"><span class="skeleton block h-3 max-w-full" :class="command" /></span></template>
                <template #description><span class="flex min-h-[1lh] items-center"><span class="skeleton block h-2.5 max-w-full" :class="reason" /></span></template>
                <template #meta><span class="skeleton block h-4 w-9 rounded-full" /><span class="skeleton block h-2.5 w-12" /></template>
            </Row>
        </RowGroup>
    </div>
</template>
