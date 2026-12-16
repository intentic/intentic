<script lang="ts">
import type { Component } from "vue";
import { lazySection, useSectionWarmup } from "../../../workbench/hub/lazySection";
import AuditOutline from "../audit/AuditOutline.vue";
import SafetyLogOutline from "../guardrails/SafetyLogOutline.vue";
import PrivacyShieldRecordOutline from "../privacy-shield/PrivacyShieldRecordOutline.vue";

// The tabs are this section's frame, the same whatever the parts read, so the hub imports this file as it is and the
// tabs are drawn for real while a record's code is on its way; each record is a chunk of its own (lazySection.ts), waited
// for under them. The turns need no chunk here: they are the extension's view, whose host the hub hands in.
const AgentSafetyLog = lazySection(`AgentSafetyLog`, () => import("../guardrails/AgentSafetyLog.vue"), SafetyLogOutline);
const PrivacyShieldRecord = lazySection(`PrivacyShieldRecord`, () => import("../privacy-shield/PrivacyShieldRecord.vue"), PrivacyShieldRecordOutline);
const SandboxAudit = lazySection(`SandboxAudit`, () => import("../audit/SandboxAudit.vue"), AuditOutline);
</script>

<script setup lang="ts">
import { Notice, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTier } from "../../../client/sandbox/useTier";
import { useOrgPolicy } from "../../organisations/useOrgPolicy";
import SectionLink from "../SectionLink.vue";
import { ACTIVITY_PARTS, type ActivityPart } from "./activityParts";
import { here, page } from "../../../lib/routes/links";

// Activity: what happened, in four parts. Turns (what woke the agent, what it called, how each went) are the Activity
// extension's view, drawn here; every command the judge checked and every request the privacy shield handled are the
// sandbox's own records, which sat at the foot of their settings until 2026-10-16; what people did is the audit log,
// a hub row of its own beside this until 2026-10-17. Each record part ends on the way to the settings that made it, as
// those settings end on the way here. The parts are tabs, underlined as the hub's are above a row's pages, since they
// say what the pane is (Privacy & safety's pages wear the same).
//
// Core, though the turns are an extension's: switched off, the turns go and the two records stay, which is why they
// were not handed to the extension. A member sees the turns alone, narrowed to their conversations; the records are a
// maintainer's, as the daemon refuses their logs below, and an organisation hiding the pages that set them hides them.
// No organisation holds the audit log: it is the record of what an organisation's own locks were used for.

// Whether the Activity extension draws its view now; the hub, which hosts every extension view, hands it in as the
// `turns` slot, so this page names no view host of its own.
const { turns } = defineProps<{ turns: boolean }>();

const t = useT();
const route = useRoute();
const router = useRouter();
const { canShip } = useTier();
const { modeOf } = useOrgPolicy();

const LABELS = computed<Record<ActivityPart, string>>(() => ({
    turns: t(`sandbox.activityPage.turns`),
    commands: t(`sandbox.activityPage.commands`),
    personal: t(`sandbox.activityPage.personal`),
    audit: t(`sandbox.sandboxNav.audit`),
}));

// Turns while the reader can open the page at all (a member's hub drops the row when there are none to show), the two
// records for a maintainer whose organisation shows their pages.
const parts = computed<readonly ActivityPart[]>(() =>
    ACTIVITY_PARTS.filter((part) => {
        if (part === `turns`) {
            return turns || canShip.value;
        }
        if (part === `audit`) {
            return canShip.value;
        }
        return canShip.value && modeOf(part === `commands` ? `guardrails` : `privacy-shield`) !== `hidden`;
    }),
);
const options = computed(() => parts.value.map((part) => ({ label: LABELS.value[part], value: part })));
const first = computed<ActivityPart>(() => parts.value[0] ?? `turns`);

// In the query so a settings page links straight to its record; the first part writes no param. Pushed, not replaced,
// so Back returns to the part before.
const part = computed<ActivityPart>({
    get: () => parts.value.find((entry) => entry !== first.value && entry === route.query[`section`]) ?? first.value,
    set: (value) => void router.push({ query: { ...route.query, section: value === first.value ? undefined : value } }),
});

// The records the reader may open, warmed at idle once the open part has drawn, so moving to one draws at once.
const RECORDS: Partial<Record<ActivityPart, Component>> = { commands: AgentSafetyLog, personal: PrivacyShieldRecord, audit: SandboxAudit };
useSectionWarmup(() => parts.value.map((entry) => RECORDS[entry]));
</script>

<template>
    <div class="@container flex flex-col gap-6">
        <SegmentedControl v-if="options.length > 1" v-model="part" :options="options" variant="underline" :aria-label="t(`sandbox.activityPage.parts`)" />

        <template v-if="part === `turns`">
            <slot v-if="turns" name="turns" />
            <template v-else>
                <Notice tone="info">{{ t(`sandbox.activityPage.turnsOff`) }}</Notice>
                <SectionLink :text="t(`sandbox.activityPage.turnsOffHow`)" :to="here(page.sandboxSettings(`extensions`))" :label="t(`sandbox.sandboxNav.extensions`)" />
            </template>
        </template>

        <template v-else-if="part === `commands`">
            <AgentSafetyLog />
            <SectionLink :text="t(`sandbox.activityPage.commandsSettings`)" :to="here(page.sandboxSettings(`guardrails`))" :label="t(`sandbox.sandboxNav.guardrails`)" />
        </template>

        <template v-else-if="part === `personal`">
            <PrivacyShieldRecord />
            <SectionLink :text="t(`sandbox.activityPage.personalSettings`)" :to="here(page.sandboxSettings(`privacy-shield`))" :label="t(`sandbox.sandboxNav.privacyShield`)" />
        </template>

        <template v-else>
            <SandboxAudit />
            <SectionLink :text="t(`sandbox.activityPage.auditSettings`)" :to="here(page.sandboxSettings(`retention`))" :label="t(`sandbox.sandboxNav.retention`)" />
        </template>
    </div>
</template>
