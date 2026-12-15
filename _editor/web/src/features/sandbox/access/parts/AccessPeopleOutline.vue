<!-- People before its code has come: its groups under their real headings, the roster as person cards (the same card its own wait draws) and the two settings as rows. Drawn by the wait for People's code (SandboxAccess.vue) until the part has been seen once. -->
<script setup lang="ts">
import { Row, RowGroup, Section, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { useTier } from "../../../../client/sandbox/useTier";
import PersonCardSkeleton from "./PersonCardSkeleton.vue";

const t = useT();
// The AI notice is a maintainer's setting, so it is promised only where People draws it (AccessPeople.vue).
const { canShip } = useTier();
// Adding someone is offered to whoever holds People, as the part offers it.
const access = useAccess();
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`sandbox.sandboxAccess.readingWhoAccess`)" class="flex flex-col gap-6">
        <Section :label="t(`sandbox.sandboxAccess.people`)">
            <template v-if="access.holds(`people`)" #actions><span class="skeleton block h-7 w-28 rounded-lg" aria-hidden="true" /></template>
            <div class="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-1">
                <PersonCardSkeleton v-for="card in 3" :key="card" />
            </div>
        </Section>
        <!-- The house rule's row (AccessConversations.vue): its fixed title, the hint as a bar, the three-way choice as a block. -->
        <RowGroup :label="t(`sandbox.sealHouse.title`)">
            <Row :title="t(`sandbox.sealHouse.rule`)" aria-hidden="true">
                <template #description><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-56 max-w-full" /></span></template>
                <template #control><span class="skeleton block h-6 w-72 max-w-full rounded-lg" /></template>
            </Row>
        </RowGroup>
        <RowGroup v-if="canShip" :label="t(`sandbox.sandboxAccess.aiNotice`)">
            <SkeletonRows :rows="1" description control />
        </RowGroup>
    </div>
</template>
