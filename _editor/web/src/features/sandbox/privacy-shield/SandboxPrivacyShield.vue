<script setup lang="ts">
import { RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import SandboxAnalytics from "../analytics/SandboxAnalytics.vue";
import { activityPart } from "../activity/activityParts";
import SectionLink from "../../../parts/sandbox/SectionLink.vue";
import AgentPrivacyShield from "./AgentPrivacyShield.vue";
import { here, page } from "../../../lib/routes/links";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// Privacy shield: what may leave this sandbox, and in what form. The shield first, since it is what keeps personal data
// from a model provider nobody trusted, then the one other thing that sends anything about this box out, Intentic's own
// product analytics. Where data can go at all is Data protection's second step, and what the shield did is Activity's:
// one line each says so, so the page holds its settings and nothing else. The shield sat in Agent ▸ Safety, beside the
// command judge, and the analytics switch on Access until 2026-10-16.
//
// The page's one Simple | Advanced switch (parts/sandbox/pageDetail.ts): Simple is the shield's Off / Watch / On and the
// analytics switch; Advanced adds everything the shield is told, its leaks and its datasets (AgentPrivacyShield.vue). A
// search answer for the shield's card names those rows too, so landing on it opens Advanced.

const t = useT();
const detail = usePageDetail(`privacy-shield`, () => t(`sandbox.sandboxNav.privacyShield`), [`privacy-shield-personal-data`, `privacy-shield-leaks`]);
const { level } = detail;
</script>

<template>
    <div class="@container flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`sandbox.sandboxNav.privacyShield`)" />
        </div>
        <SectionLink :text="t(`sandbox.privacyShieldPage.intro`)" :to="here(page.sandboxSettings(`data-protection`, { query: { step: `places` } }))" :label="t(`sandbox.privacyShieldPage.wherePlaces`)" />

        <AgentPrivacyShield />

        <!-- Not the agent's traffic but the editor's: usage events and recordings of visits, which this box can refuse whatever each person agreed to. -->
        <RowGroup data-setting="privacy-shield-analytics" :label="t(`sandbox.privacyShieldPage.sentToIntentic`)">
            <SandboxAnalytics />
        </RowGroup>

        <SectionLink
            :text="t(`sandbox.privacyShieldPage.record`)"
            :to="activityPart(`personal`)"
            :label="t(`sandbox.privacyShieldPage.recordLink`)"
        />
    </div>
</template>
