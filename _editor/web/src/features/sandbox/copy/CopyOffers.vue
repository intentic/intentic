<!-- Who may copy from here now: one line each, with the way to stop it. Nothing while nobody may. -->
<script setup lang="ts">
import type { CopyGrant } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { Button } from "@intentic/ui";
import { formatDayMonthTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import type { Copies } from "./useCopies";

const { copies } = defineProps<{ copies: Copies }>();

const t = useT();
const line = (grant: CopyGrant): string => {
    const words = { name: grant.to.name, until: formatDayMonthTime(grant.until) };
    return grant.copying
        ? t(`sandbox.copy.offerCopying`, words)
        : grant.credentials
          ? t(`sandbox.copy.offerWithSignIns`, words)
          : t(`sandbox.copy.offer`, words);
};
</script>

<template>
    <p
        v-for="grant in copies.offers.value"
        :key="grant.id"
        class="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted"
        data-copy-offer
    >
        <span class="min-w-0">{{ line(grant) }}</span>
        <Button tier="quiet" size="small" :loading="copies.pressing(`revoke/${grant.id}`)" @click="copies.revoke(grant.id)">{{
            t(`sandbox.copy.stop`)
        }}</Button>
    </p>
</template>
