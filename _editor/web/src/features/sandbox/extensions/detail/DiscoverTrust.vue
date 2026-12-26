<script setup lang="ts">
import { REVIEW_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { type AgentRunChoice, Row, RowGroup } from "@intentic/ui";
import { computed } from "vue";
import type { DiscoverListing } from "../../../../models/sandbox/discoverListing";
import { useT } from "@intentic/ui/i18n";
import StartAgentButton from "../../../../parts/fleet/StartAgentButton.vue";
import TrustCheckExplainer from "./TrustCheckExplainer.vue";
import { trustChecksOf } from "./trustChecks";

// What installing a listing would trust, split by whether it holds: what was checked, then what nothing covers. The two
// gaps a reader has to weigh stand apart instead of hiding among six bullets, and the one thing a reader can do about
// the first gap (have their own agent read the code) sits quietly on that line, an optional extra check. Each line's
// commit, run and picture wait behind its (i).

const t = useT();

const { listing, readable = false } = defineProps<{
    listing: DiscoverListing;
    /** Whether the human-review line offers the owner's agent read; false where there is no commit to read. */
    readable?: boolean;
}>();

const emit = defineEmits<{ audit: [run: AgentRunChoice | undefined] }>();

const checks = computed(() => trustChecksOf(listing));
const held = computed(() => checks.value.filter((check) => check.passed));
const gaps = computed(() => checks.value.filter((check) => !check.passed));
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowGroup v-if="held.length > 0" id="listing-trust" :label="t(`sandbox.discoverDetail.checked`)">
            <Row v-for="check in held" :key="check.id" :icon="check.icon" tone="success" :title="check.title" :description="check.detail">
                <template v-if="check.hint" #meta><TrustCheckExplainer :label="check.title" :hint="check.hint" /></template>
                <template v-if="check.id === `human` && readable" #control>
                    <StartAgentButton :job="REVIEW_JOB" tier="quiet" :label="t(`sandbox.discoverDetail.agentRead`)" @run="(run) => emit(`audit`, run)" />
                </template>
            </Row>
        </RowGroup>

        <RowGroup :id="held.length > 0 ? undefined : `listing-trust`" :label="t(`sandbox.discoverDetail.notCovered`)" tone="warning">
            <Row v-for="check in gaps" :key="check.id" :icon="check.icon" tone="warning" :title="check.title" :description="check.detail">
                <template v-if="check.hint" #meta><TrustCheckExplainer :label="check.title" :hint="check.hint" /></template>
                <template v-if="check.id === `human` && readable" #control>
                    <StartAgentButton :job="REVIEW_JOB" tier="quiet" :label="t(`sandbox.discoverDetail.agentRead`)" @run="(run) => emit(`audit`, run)" />
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
