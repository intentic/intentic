<!-- THE SANDBOX'S OWN DOMAIN, under its address (2026-12-24). The owner's alone, and drawn where the platform offers one:
     with none, the value is the press that adds it, and otherwise the domain, with how far along it is until it is live. -->
<script setup lang="ts">
import { StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import OverviewSettingRow from "../OverviewSettingRow.vue";
import { EDITABLE_VALUE } from "../overviewLook";
import OwnDomainDialog from "./OwnDomainDialog.vue";
import { useOwnDomain } from "./useOwnDomain";

const t = useT();
const own = useOwnDomain();
const { answer, domain } = own;
const shown = computed(() => domain.value !== undefined || answer.value?.offered === true);

const open = ref(false);
</script>

<template>
    <OverviewSettingRow v-if="shown" stacked data-setting="overview-domain" :label="t(`sandbox.ownDomain.title`)">
        <button type="button" :class="EDITABLE_VALUE" aria-haspopup="dialog" :aria-expanded="open" @click="open = true">
            <span class="flex min-w-0 items-baseline gap-1.5">
                <span v-if="domain" class="min-w-0 font-mono [overflow-wrap:anywhere]">{{ domain.domain }}</span>
                <span v-else class="min-w-0 text-muted">{{ t(`sandbox.ownDomain.add`) }}</span>
                <Icon
                    :name="domain ? `pencil` : `plus`"
                    class="shrink-0 text-2xs text-subtle opacity-60 transition-opacity group-hover/value:opacity-100"
                    aria-hidden="true"
                />
            </span>
        </button>
        <StatusBadge v-if="domain && domain.state !== `live`" size="xs" variant="warning" :label="t(`sandbox.ownDomain.unfinished`)" />
        <OwnDomainDialog v-model:open="open" :own="own" />
    </OverviewSettingRow>
</template>
