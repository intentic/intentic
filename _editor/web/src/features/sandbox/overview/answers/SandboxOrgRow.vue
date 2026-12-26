<!-- WHO THIS SANDBOX BELONGS TO, on the Overview of one an organisation manages: its name, and what that comes to on the
     hover card. A computer added to an organisation is its owner's alone to open until they say its admins may too, and
     they say it here, on the sandbox itself (POST /org/join): the platform's word alone opens nobody's computer. -->
<script setup lang="ts">
import { Button, ConfirmDialog, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { letAdminsIn, useOrgPolicy } from "../../../../client/sandbox/access/useOrgPolicy";
import { useOperation } from "../../../../workbench/operations/operations";
import OrgHint from "../hints/OrgHint.vue";
import OverviewSettingRow from "../row/OverviewSettingRow.vue";
import OverviewValue from "../row/OverviewValue.vue";

const t = useT();
const { tier } = useTier();
const { policy, admin, joined } = useOrgPolicy();
const org = computed(() => policy.value?.orgName ?? ``);
// Only its owner can say it, and only one of the admins: anyone else would be handing over what they then could not open.
const mayLetIn = computed(() => joined.value === false && admin.value && tier.value === `owner`);

const asking = ref(false);
const letting = useOperation(() => `sandbox/org/join`);
const refusal = letting.failure;
const letIn = async (): Promise<void> => {
    const { value } = policy;
    if (value === undefined) {
        return;
    }
    await letting.run({
        what: t(`organisations.working.lettingIn`, { name: value.orgName }),
        failed: t(`organisations.detail.couldntLetIn`),
        quiet: true,
        task: () => letAdminsIn(value.orgId),
    });
    asking.value = false;
};
</script>

<template>
    <OverviewSettingRow v-if="policy !== undefined" data-setting="overview-organisation" icon="users" :label="t(`organisations.overview.label`)">
        <template #hint><OrgHint :org="org" /></template>
        <OverviewValue :text="org" />
        <template v-if="mayLetIn" #action>
            <Button :label="t(`organisations.detail.letIn`)" size="small" tier="boring" :loading="letting.busy.value" @click="asking = true" />
        </template>
        <template v-if="refusal" #below><Notice :of="refusal" /></template>
    </OverviewSettingRow>
    <ConfirmDialog
        :open="asking"
        :header="t(`organisations.overview.letInHeader`, { org })"
        :description="t(`organisations.overview.letInNote`, { org })"
        :confirm-label="t(`organisations.detail.letIn`)"
        :destructive="false"
        :loading="letting.busy.value"
        @cancel="asking = false"
        @confirm="letIn"
    />
</template>
