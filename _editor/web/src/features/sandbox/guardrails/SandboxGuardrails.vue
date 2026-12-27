<script setup lang="ts">
import { Await, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { groupTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { activityPart } from "../activity/activityParts";
import SectionLink from "../../../parts/sandbox/SectionLink.vue";
import AgentSafetyPolicy from "./AgentSafetyPolicy.vue";
import GuardrailActions from "./GuardrailActions.vue";
import GuardrailAdmission from "./GuardrailAdmission.vue";
import GuardrailGroup from "./GuardrailGroup.vue";
import GuardrailPaymentCap from "./GuardrailPaymentCap.vue";
import GuardrailPaymentConversationCap from "./GuardrailPaymentConversationCap.vue";
import GuardrailPosture from "./GuardrailPosture.vue";
import GuardrailsSandbox from "./GuardrailsSandbox.vue";
import GuardrailRow from "../../../parts/sandbox/GuardrailRow.vue";
import GuardrailsOutline from "./GuardrailsOutline.vue";
import GuardrailExceptions from "./GuardrailExceptions.vue";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// Guardrails: what the sandbox does wherever it would stop for a person. The posture
// first, Comfort or Secure, with how many use cases answer otherwise; then every use case, grouped by the question a
// reader brings: in the sandbox, on your computers, secrets and connections, agents, out in the world (with work the
// owner's own setup starts, still in settings.json), new capabilities, money; then the policy the safety judge reads
// while flagged commands ask, a long document, after every answer rather than between them. Every decision the judge
// made is Activity's; one line says so at the foot. Until 2026-12-02 each of these was a switch of its own in
// settings.json, which the agent can write; the guardrails document is not.

// THE POSTURE AND ITS EXCEPTIONS (2026-12-19). Simple is the one answer, Comfort or Secure, and every place this sandbox
// answers otherwise (GuardrailExceptions.vue), each taken back with one press, with the yeses given to single
// conversations counted beside them. This page is the one owner of what waits for a person's yes: an agent's question
// (`agents.questions`), and one asked while they are away (`agents.nightQuestions`), included, which the Agent page, the
// board's moon and a conversation's menu show and link here. Advanced is every use case with its own answer, in the
// groups below, behind the page's one switch beside its title (parts/sandbox/pageDetail.ts).
const t = useT();
const { loaded: settingsRead } = useSandboxSettings();
const SIMPLE_ANCHORS: ReadonlySet<string> = new Set([`guardrails-posture`, `guardrails-exceptions`]);
const detail = usePageDetail(`guardrails`, () => t(`sandbox.sandboxNav.guardrails`), (id) => id.startsWith(`guardrails-`) && !SIMPLE_ANCHORS.has(id));
const { advanced, level } = detail;
</script>

<template>
    <!-- The page draws the sandbox's guardrails and settings: never their defaults standing in for a read that has not
         answered or failed. The guardrails read joins this region by itself. -->
    <Await :of="settingsRead" :imprint="advanced ? `sandbox.guardrails.advanced` : `sandbox.guardrails`">
        <!-- The first screen as it lands, the same outline the wait for this page's code draws (GuardrailsOutline.vue). -->
        <template #fallback><GuardrailsOutline /></template>
        <div class="@container flex flex-col gap-6">
            <!-- The page's switch, where no hub draws it beside the title. -->
            <div v-if="!detail.hosted" class="flex justify-end">
                <DetailSwitch v-model="level" page :label="t(`sandbox.sandboxNav.guardrails`)" />
            </div>
            <GuardrailPosture />
            <GuardrailExceptions />
            <template v-if="advanced">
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
                    <GuardrailPaymentConversationCap />
                </RowGroup>
                <AgentSafetyPolicy />
            </template>
            <SectionLink :text="t(`sandbox.guardrails.record`)" :to="activityPart(`commands`)" :label="t(`sandbox.guardrails.recordLink`)" />
        </div>
    </Await>
</template>
