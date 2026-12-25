<!-- THE SANDBOX'S OWN DOMAIN, under its address (2026-12-24). The owner's alone, and drawn where the platform offers one:
     with none, the value is the press that adds it, and otherwise the domain, with how far along it is until it is live. -->
<script setup lang="ts">
import { StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import OverviewSettingRow from "../row/OverviewSettingRow.vue";
import OverviewValue from "../row/OverviewValue.vue";
import OwnDomainDialog from "./OwnDomainDialog.vue";
import { useOwnDomain } from "./useOwnDomain";

const t = useT();
const own = useOwnDomain();
const { answer, domain } = own;
const shown = computed(() => domain.value !== undefined || answer.value?.offered === true);

const open = ref(false);
</script>

<template>
    <OverviewSettingRow v-if="shown" data-setting="overview-domain" icon="link" :label="t(`sandbox.ownDomain.title`)">
        <OverviewValue :mark="domain ? `pencil` : `plus`" :text="domain?.domain" aria-haspopup="dialog" :aria-expanded="open" @click="open = true">
            <span v-if="!domain" class="text-muted">{{ t(`sandbox.ownDomain.add`) }}</span>
            <template v-else>{{ domain.domain }}</template>
            <template v-if="domain && domain.state !== `live`" #aside>
                <StatusBadge size="xs" variant="warning" :label="t(`sandbox.ownDomain.unfinished`)" />
            </template>
        </OverviewValue>
        <OwnDomainDialog v-model:open="open" :own="own" />
    </OverviewSettingRow>
</template>
