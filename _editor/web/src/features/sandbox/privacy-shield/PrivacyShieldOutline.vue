<!-- Privacy shield before its code and reads have come: the page's two signposts drawn for real, the shield's group as its
     own wait draws it, and the rows of what is sent to Intentic with their fixed titles and the switches as blocks. Drawn by the wait for the
     page's code (SandboxHub.vue). -->
<script setup lang="ts">
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";
import { activityPart } from "../activity/activityParts";
import SectionLink from "../../../parts/sandbox/SectionLink.vue";
import PrivacyShieldRowOutline from "./PrivacyShieldRowOutline.vue";

const t = useT();
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="@container flex flex-col gap-6">
        <SectionLink :text="t(`sandbox.privacyShieldPage.intro`)" :to="here(page.sandboxSettings(`data-protection`, { query: { step: `places` } }))" :label="t(`sandbox.privacyShieldPage.wherePlaces`)" />
        <PrivacyShieldRowOutline />
        <!-- SandboxAnalytics.vue's rows, each switch a block of the switch's size. -->
        <RowGroup :label="t(`sandbox.privacyShieldPage.sentToIntentic`)">
            <Row icon="eye" :title="t(`sandbox.analytics.title`)">
                <template #control><span class="skeleton block h-6 w-11 rounded-full" aria-hidden="true" /></template>
            </Row>
            <Row icon="exclamation-triangle" :title="t(`sandbox.analytics.problems`)">
                <template #control><span class="skeleton block h-6 w-11 rounded-full" aria-hidden="true" /></template>
            </Row>
        </RowGroup>
        <SectionLink :text="t(`sandbox.privacyShieldPage.record`)" :to="activityPart(`personal`)" :label="t(`sandbox.privacyShieldPage.recordLink`)" />
    </div>
</template>
