<script setup lang="ts">
import { Await, RowGroup, RowNote, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { groupTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { activityPart } from "../activity/activityParts";
import SectionLink from "../SectionLink.vue";
import AgentSafetyPolicy from "./AgentSafetyPolicy.vue";
import GuardrailActions from "./GuardrailActions.vue";
import GuardrailAdmission from "./GuardrailAdmission.vue";
import GuardrailGroup from "./GuardrailGroup.vue";
import GuardrailPaymentCap from "./GuardrailPaymentCap.vue";
import GuardrailPosture from "./GuardrailPosture.vue";
import GuardrailsSandbox from "./GuardrailsSandbox.vue";
import GuardrailRow from "../../../parts/sandbox/GuardrailRow.vue";

// Guardrails: what the sandbox does wherever it would stop for a person (docs/architecture/guardrails.md). The posture
// first, Comfort or Secure, with how many use cases answer otherwise; then every use case, grouped by the question a
// reader brings: in the sandbox, on your computers, secrets and connections, agents, out in the world (with work the
// owner's own setup starts, still in settings.json), new capabilities, money; then the policy the safety judge reads
// while flagged commands ask, a long document, after every answer rather than between them. Every decision the judge
// made is Activity's; one line says so at the foot. Until 2026-12-02 each of these was a switch of its own in
// settings.json, which the agent can write; the guardrails document is not.

const t = useT();
const { loaded: settingsRead } = useSandboxSettings();
</script>

<template>
    <!-- The page draws the sandbox's guardrails and settings: never their defaults standing in for a read that has not
         answered or failed. The guardrails read joins this region by itself. -->
    <Await :of="settingsRead" imprint="sandbox.guardrails">
        <!-- The first screen as it lands: the posture's two choices, then the first group's rows, each titled, described
             and with a control at its end. The groups' titles never change, so they are drawn for real. -->
        <template #fallback>
            <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="@container flex flex-col gap-6">
                <RowGroup :label="t(`sandbox.guardrails.posture.group`)">
                    <RowNote variant="block"><span class="grid grid-cols-1 gap-3 @lg:grid-cols-2" aria-hidden="true">
                        <span v-for="index in 2" :key="index" class="flex flex-col gap-2">
                            <span class="skeleton block h-4 w-24" />
                            <span class="skeleton block h-3 w-11/12" />
                        </span>
                    </span></RowNote>
                </RowGroup>
                <RowGroup :label="groupTitle(`sandbox`)"><SkeletonRows :rows="3" description control /></RowGroup>
            </div>
        </template>
        <div class="@container flex flex-col gap-6">
            <GuardrailPosture />
            <GuardrailsSandbox />
            <GuardrailGroup group="computers" data-setting="guardrails-computers" />
            <GuardrailGroup group="secrets" data-setting="guardrails-secrets" />
            <GuardrailGroup group="agents" data-setting="guardrails-agents" />
            <GuardrailActions />
            <GuardrailAdmission />
            <GuardrailGroup group="capabilities" data-setting="guardrails-capabilities" />
            <RowGroup data-setting="guardrails-money" :label="groupTitle(`money`)">
                <GuardrailRow use-case="payments" />
                <GuardrailPaymentCap />
            </RowGroup>
            <AgentSafetyPolicy />
            <SectionLink :text="t(`sandbox.guardrails.record`)" :to="activityPart(`commands`)" :label="t(`sandbox.guardrails.recordLink`)" />
        </div>
    </Await>
</template>
