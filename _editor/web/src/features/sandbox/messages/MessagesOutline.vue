<!-- Messages before its first read (/messages/me) has answered, until it has been seen once: the groups under their real
     headings and with their fixed buttons, the profile's hero (a face, a name, an address) and its four facts named for
     real with each value a bar, the directory's switch row, one domain, one vouch and the key's row. Drawn by the page's
     own wait (SandboxMessages.vue) and by the wait for its code (SandboxHub.vue), so the two cannot differ; on Simple, the
     profile and the switch alone. Inert: a press here would act on an identity not read yet. -->
<script setup lang="ts">
import { Button, Icon, Row, RowGroup, RowNote, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { listingServed } from "../../../models/messages/directory";
import { attestationsServed } from "../../../models/messages/useMessages";
import { storedDetail } from "../../../parts/sandbox/detailLevel";
import AttestationsExplainer from "./identity/AttestationsExplainer.vue";
import DirectoryExplainer from "./identity/DirectoryExplainer.vue";
import DomainExplainer from "./identity/DomainExplainer.vue";
import ProfileExplainer from "./identity/ProfileExplainer.vue";
import ProfileField from "./identity/ProfileField.vue";
import SecurityExplainer from "./identity/SecurityExplainer.vue";
import { MESSAGES_ADVANCED, MESSAGES_PAGE } from "./messagesLevel";

const t = useT();
// The page's own switch, read where it is kept: the wait for the page's code stands outside the page that provides it.
const { level } = storedDetail(`page:${MESSAGES_PAGE}`, MESSAGES_ADVANCED);
const advanced = computed(() => level.value === `advanced`);
// The profile's facts as ProfileCard names them, each value a bar of a typical answer's width; Simple draws the first.
const FACTS = [
    { field: `description`, label: `sandbox.messages.profile.description`, width: `w-40` },
    { field: `keywords`, label: `sandbox.messages.profile.keywords`, width: `w-32` },
    { field: `languages`, label: `sandbox.messages.profile.languages`, width: `w-36` },
    { field: `offers`, label: `sandbox.messages.profile.offers`, width: `w-32` },
] as const;
const facts = computed(() => (advanced.value ? FACTS : FACTS.slice(0, 1)));
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="flex flex-col gap-6" inert>
        <RowGroup :label="t(`sandbox.messages.profile.title`)">
            <template #info><ProfileExplainer /></template>
            <template #actions><Button size="small" tier="quiet" :label="t(`sandbox.messages.settings.open`)" /></template>
            <RowNote variant="block">
                <div class="flex min-w-0 items-center gap-3" aria-hidden="true">
                    <span class="skeleton block size-11 shrink-0 rounded-full" />
                    <div class="flex min-w-0 flex-1 flex-col">
                        <span class="flex h-[1lh] items-center text-base"><span class="skeleton block h-3.5 w-28" /></span>
                        <span class="flex h-[1lh] items-center gap-1 text-xs"><span class="skeleton block h-2.5 w-32" /><span class="skeleton block size-5 rounded-md" /></span>
                    </div>
                </div>
            </RowNote>
            <RowNote v-if="listingServed()" variant="block">
                <dl class="flex flex-col gap-1">
                    <ProfileField v-for="fact in facts" :key="fact.field" :field="fact.field" :label="t(fact.label)" :header="t(fact.label)" :open="false">
                        <span class="flex h-[1lh] items-center"><span class="skeleton block h-3 max-w-full" :class="fact.width" /></span>
                    </ProfileField>
                </dl>
            </RowNote>
            <Row v-if="listingServed()" :title="t(`sandbox.messages.profile.personal`)" aria-hidden="true">
                <template #description><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-48 max-w-full" /></span></template>
                <template #control><span class="skeleton block h-5 w-9 rounded-full" /></template>
            </Row>
        </RowGroup>

        <RowGroup v-if="listingServed()" :label="t(`sandbox.messages.listing.title`)">
            <template #info><DirectoryExplainer /></template>
            <Row :title="t(`sandbox.messages.listing.listed`)" aria-hidden="true">
                <template #description><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-56 max-w-full" /></span></template>
                <template #control><span class="skeleton block h-5 w-9 rounded-full" /></template>
            </Row>
        </RowGroup>

        <RowGroup v-if="advanced" :label="t(`sandbox.messages.domains.title`)">
            <template #info><DomainExplainer /></template>
            <template #actions>
                <Button :label="t(`sandbox.messages.domains.add`)" size="small" tier="boring">
                    <template #icon><Icon name="plus" /></template>
                </Button>
            </template>
            <SkeletonRows :rows="1" :lead="false" description control />
        </RowGroup>

        <RowGroup v-if="advanced && attestationsServed()" :label="t(`sandbox.messages.attestations.title`)">
            <template #info><AttestationsExplainer /></template>
            <template #actions>
                <Button :label="t(`sandbox.messages.attestations.ask`)" size="small" tier="boring">
                    <template #icon><Icon name="send" /></template>
                </Button>
            </template>
            <SkeletonRows :rows="1" description control />
        </RowGroup>

        <RowGroup v-if="advanced" :label="t(`sandbox.messages.security.title`)">
            <template #info><SecurityExplainer /></template>
            <Row :title="t(`sandbox.messages.identity.key`)" aria-hidden="true">
                <template #description><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-40" /></span></template>
                <template #control><span class="flex gap-2"><span class="skeleton block h-7 w-28 rounded-lg" /><span class="skeleton block h-7 w-16 rounded-lg" /></span></template>
            </Row>
        </RowGroup>
    </div>
</template>
