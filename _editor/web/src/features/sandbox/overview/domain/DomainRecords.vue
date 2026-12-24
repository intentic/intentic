<!-- The DNS records a sandbox's own domain takes, each as the DNS panel asks for it (type, name, value) with what was
     found of it beside its title. One that is there is a line, so what is left to add is what stands out. -->
<script setup lang="ts">
import type { DomainRecord } from "@intentic/api-contract";
import { CopyButton, StatusBadge, type StatusVariant } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const { records } = defineProps<{ records: readonly DomainRecord[] }>();

const t = useT();

const titleOf = (record: DomainRecord): string =>
    ({ sandbox: t(`sandbox.ownDomain.forSandbox`), apps: t(`sandbox.ownDomain.forApps`), proof: t(`sandbox.ownDomain.forCertificate`) })[record.kind];

const standing = (record: DomainRecord): { readonly variant: StatusVariant; readonly label: string } => {
    switch (record.state) {
        case `ok`:
            return { variant: `success`, label: t(`sandbox.ownDomain.found`) };
        case `elsewhere`:
            return { variant: `warning`, label: t(`sandbox.ownDomain.pointsElsewhere`, { found: record.found ?? `` }) };
        case `proxied`:
            return { variant: `warning`, label: t(`sandbox.ownDomain.proxied`) };
        case `missing`:
            return { variant: `neutral`, label: t(`sandbox.ownDomain.notFound`) };
        case `unchecked`:
            return { variant: `neutral`, label: t(`sandbox.ownDomain.unchecked`) };
    }
};
</script>

<template>
    <ul class="flex flex-col divide-y divide-line-subtle">
        <li v-for="record in records" :key="record.kind" :data-record="record.kind" class="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
            <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <h4 class="text-xs font-medium text-content">{{ titleOf(record) }}</h4>
                <StatusBadge size="xs" :variant="standing(record).variant" :label="standing(record).label" />
            </div>
            <p v-if="record.state === `ok`" class="font-mono text-2xs text-muted [overflow-wrap:anywhere]">{{ record.name }}</p>
            <dl v-else class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 text-2xs">
                <dt class="text-subtle">{{ t(`sandbox.ownDomain.type`) }}</dt>
                <dd class="col-span-2 font-mono text-content">{{ record.type }}</dd>
                <dt class="text-subtle">{{ t(`sandbox.ownDomain.name`) }}</dt>
                <dd class="font-mono text-content [overflow-wrap:anywhere]">{{ record.name }}</dd>
                <dd><CopyButton :text="record.name" :aria-label="t(`sandbox.ownDomain.copyName`)" /></dd>
                <dt class="text-subtle">{{ t(`sandbox.ownDomain.value`) }}</dt>
                <dd class="font-mono text-content [overflow-wrap:anywhere]">{{ record.value }}</dd>
                <dd><CopyButton :text="record.value" :aria-label="t(`sandbox.ownDomain.copyValue`)" /></dd>
            </dl>
        </li>
    </ul>
</template>
