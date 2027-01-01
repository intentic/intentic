<script lang="ts">
import type { Component } from "vue";
import { lazySection, useSectionWarmup } from "../../../workbench/hub/lazySection";
import SafetyLogOutline from "../guardrails/SafetyLogOutline.vue";
import PrivacyShieldRecordOutline from "../privacy-shield/PrivacyShieldRecordOutline.vue";

// The tabs are this section's frame, the same whatever the parts read, so the hub imports this file as it is and the
// tabs are drawn for real while a record's code is on its way; each record is a chunk of its own (lazySection.ts), waited
// for under them. The turns need no chunk here: they are the extension's view, whose host the hub hands in.
const AgentSafetyLog = lazySection(`AgentSafetyLog`, () => import("../guardrails/AgentSafetyLog.vue"), SafetyLogOutline);
const PrivacyShieldRecord = lazySection(`PrivacyShieldRecord`, () => import("../privacy-shield/PrivacyShieldRecord.vue"), PrivacyShieldRecordOutline);
</script>

<script setup lang="ts">
import { Notice, SegmentedControl, Stage } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTier } from "../../../client/sandbox/useTier";
import { useOrgPolicy } from "../../../client/sandbox/access/useOrgPolicy";
import SectionLink from "../../../parts/sandbox/SectionLink.vue";
import { ACTIVITY_PARTS, type ActivityPart } from "./activityParts";
import { here, page } from "../../../lib/routes/links";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// Activity: what the agents did, in three parts, the first of Records' pages (sandboxNav.ts). Turns (what woke the agent,
// what it called, how each went) are the Activity extension's view, drawn here; every command the judge checked and every
// request the privacy shield handled are the sandbox's own records, which sat at the foot of their settings until
// 2026-10-16. What people did, the audit log, was a fourth part from 2026-10-17 to 2026-12-20; it is Records' second
// page now, and a link naming it here lands there. Each record part ends on the way to the settings that made it, as
// those settings end on the way here. The parts are tabs a size below Records' own, which stand right above them.
//
// Core, though the turns are an extension's: switched off, the turns go and the two records stay, which is why they
// were not handed to the extension. A member sees the turns alone, narrowed to their conversations; the records are a
// maintainer's, as the daemon refuses their logs below, and an organisation hiding the pages that set them hides them.
// No organisation holds the audit log: it is the record of what an organisation's own locks were used for.
//
// ONE SIMPLE | ADVANCED SWITCH FOR THE PAGE (parts/sandbox/pageDetail.ts). Simple is the turns, what the agents did,
// which is what nearly every reader comes for; Advanced adds the two records as tabs beside them. A link to a record
// (a settings page's "… Activity") opens Advanced for the visit. A reader with nothing beyond the turns (a member, or a
// maintainer whose organisation hides both settings pages) is offered no switch.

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
}));

// Turns while the reader can open the page at all (a member's hub drops the row when there are none to show), the two
// records for a maintainer whose organisation shows their pages.
const readable = computed<readonly ActivityPart[]>(() =>
    ACTIVITY_PARTS.filter((part) => {
        if (part === `turns`) {
            return turns || canShip.value;
        }
        return canShip.value && modeOf(part === `commands` ? `guardrails` : `privacy-shield`) !== `hidden`;
    }),
);
const detail = usePageDetail(`activity`, () => t(`sandbox.sandboxNav.activity`), [], { shown: () => readable.value.some((part) => part !== `turns`) });
const { level } = detail;
// `?section=audit` named the audit log while it was a part here: it is Records' own page now, which the link opens, the
// rest of its address kept. Replaced, so Back does not return to a page that only sends the reader on.
watch(
    () => route.query[`section`] === `audit`,
    (audit) => {
        if (audit) {
            const query = Object.fromEntries(Object.entries(route.query).filter((entry): entry is [string, string] => entry[0] !== `section` && typeof entry[1] === `string`));
            void router.replace(here(page.sandboxSettings(`audit`, { query, hash: route.hash })));
        }
    },
    { immediate: true },
);
const parts = computed<readonly ActivityPart[]>(() => (detail.advanced.value ? readable.value : readable.value.filter((part) => part === `turns`)));
// A link that names a record lands on it, in Advanced for the visit.
watch(
    () => route.query[`section`] !== `turns` && readable.value.some((part) => part === route.query[`section`]),
    (record) => {
        if (record) {
            detail.land();
        }
    },
    { immediate: true },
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
const RECORDS: Partial<Record<ActivityPart, Component>> = { commands: AgentSafetyLog, personal: PrivacyShieldRecord };
useSectionWarmup(() => parts.value.map((entry) => RECORDS[entry]));
</script>

<template>
    <div class="@container flex flex-col gap-6 pointer-coarse:gap-4">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted && detail.offered.value" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`sandbox.sandboxNav.activity`)" />
        </div>
        <!-- Tabs, as parts are (SegmentedControl's rule), a size below Records' own tabs right above: the page's parts under
             the row's pages. -->
        <SegmentedControl v-if="options.length > 1" v-model="part" :options="options" variant="underline" size="xs" class="pointer-coarse:-mt-3" :aria-label="t(`sandbox.activityPage.parts`)" />

        <Stage :at="part" by="section" view="flex flex-col gap-6 pointer-coarse:gap-4">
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

            <template v-else>
                <PrivacyShieldRecord />
                <SectionLink :text="t(`sandbox.activityPage.personalSettings`)" :to="here(page.sandboxSettings(`privacy-shield`))" :label="t(`sandbox.sandboxNav.privacyShield`)" />
            </template>
        </Stage>
    </div>
</template>
