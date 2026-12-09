<script setup lang="ts">
import type { CommitAttribution } from "@intentic/sandbox-contract/schemas/settings";
import { Notice, Row, RowGroup, RowNote, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import FactsHint, { type HintFact } from "../../../../components/FactsHint.vue";
import { SANDBOX_SETTINGS_KEY, useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import CommitIdentityRow from "./CommitIdentityRow.vue";

// Whose name the commits made here carry, and the reader's own name and address for them. The choice is the sandbox's
// (settings.commitAttribution); the name and address are each person's own (settings.commitIdentity, CommitIdentityRow).
// What the choices mean and that the sign-in address is never used are said once, in the (i); each row says only what is
// true now, so pressing a choice changes the line under it.

const t = useT();

const { settings, patch, refusal } = inject(SANDBOX_SETTINGS_KEY, useSandboxSettings, true);

const attribution = computed((): CommitAttribution => settings.value?.commitAttribution ?? `trailer`);

const ATTRIBUTION_OPTIONS = computed((): { label: string; value: CommitAttribution }[] => [
    { label: t(`sandbox.agentCommitAuthor.asAuthor`), value: `person` },
    { label: t(`sandbox.agentCommitAuthor.asCoAuthor`), value: `trailer` },
    { label: t(`sandbox.agentCommitAuthor.nobody`), value: `intentic` },
]);

const ATTRIBUTION_NOTES = {
    person: () => t(`sandbox.agentCommitAuthor.namesYouAuthor`),
    trailer: () => t(`sandbox.agentCommitAuthor.namesYouCoAuthor`),
    intentic: () => t(`sandbox.agentCommitAuthor.namesNobody`),
} satisfies Record<CommitAttribution, () => string>;

// The three choices as a legend, then the one rule no row states. That a pushed commit publishes the address is said under
// the field it is typed in, and that an unset one names nobody by the row itself, so neither is said again here.
const hintFacts = computed((): HintFact[] => [
    { icon: `user`, term: t(`sandbox.agentCommitAuthor.asAuthor`), text: t(`sandbox.agentCommitAuthor.hint.author`) },
    { icon: `users`, term: t(`sandbox.agentCommitAuthor.asCoAuthor`), text: t(`sandbox.agentCommitAuthor.hint.coAuthor`) },
    { icon: `robot`, term: t(`sandbox.agentCommitAuthor.nobody`), text: t(`sandbox.agentCommitAuthor.hint.nobody`) },
    { icon: `lock`, text: t(`sandbox.agentCommitAuthor.hint.signIn`) },
]);
</script>

<template>
    <RowGroup data-setting="agent-commit-author" :label="t(`sandbox.agentCommitAuthor.group`)">
        <template #info>
            <FactsHint
                :label="t(`settings.explainers.about`, { name: t(`sandbox.agentCommitAuthor.group`) })"
                :title="t(`sandbox.agentCommitAuthor.hint.title`)"
                :facts="hintFacts"
            />
        </template>
        <Row icon="users" :title="t(`sandbox.agentCommitAuthor.attribution`)" :description="ATTRIBUTION_NOTES[attribution]()">
            <template #control>
                <SegmentedControl
                    :model-value="attribution"
                    :options="ATTRIBUTION_OPTIONS"
                    @update:model-value="(next: CommitAttribution) => patch({ commitAttribution: next })"
                />
            </template>
        </Row>
        <CommitIdentityRow :attribution />
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
