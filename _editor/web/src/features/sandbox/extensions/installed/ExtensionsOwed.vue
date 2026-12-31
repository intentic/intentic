<!-- What waits for a person, first on the page and counted by extensionsOwed.ts: extensions written in this workspace and not approved in their current shape, folders that don't read as an extension, ones running here that the sandbox doesn't list, and the installed ones in trouble, as tiles. The first three have no page to open, so each is a card, as wide as the list wherever its words are to be read whole. -->
<script setup lang="ts">
import { extensionIdOf, extensionTitleOf } from "@intentic/extension-manifest";
import type { InvalidWorkspaceExtension, PendingWorkspaceExtension } from "@intentic/sandbox-contract/schemas/extension-updates";
import { Button, Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import type { ExtensionHostStatus } from "../../../../workbench/views/extensionStatuses";
import { hostStateWord } from "../../../extensions/extensionState";
import AccessDiff from "../detail/AccessDiff.vue";
import type { ExtensionEntry } from "../../../extensions/useExtensionList";
import ExtensionCard from "../ExtensionCard.vue";
import { extensionBusy } from "../extensionWork";
import WaitingApprovalExplainer from "../WaitingApprovalExplainer.vue";
import ExtensionGrid from "./ExtensionGrid.vue";

const t = useT();

const { waiting, manage } = defineProps<{
    waiting: readonly PendingWorkspaceExtension[];
    invalid: readonly InvalidWorkspaceExtension[];
    unlisted: readonly ExtensionHostStatus[];
    /** The installed ones that don't work as they should. */
    troubled: readonly ExtensionEntry[];
    /** The worst of what it holds: danger once anything failed. */
    tone: `danger` | `warning`;
    manage: boolean;
}>();
const emit = defineEmits<{
    approve: [extension: PendingWorkspaceExtension];
    toggle: [entry: ExtensionEntry, enabled: boolean];
    startAgain: [entry: ExtensionEntry];
    open: [entry: ExtensionEntry];
}>();

// The yes is offered once what it allows is on screen: Review draws that under the head and turns into Approve. Whoever
// may not give it reads the same, with nothing to press.
const reviewed = ref<ReadonlySet<string>>(new Set());
const opened = (extension: PendingWorkspaceExtension): boolean => !manage || reviewed.value.has(extension.digest);
const review = (extension: PendingWorkspaceExtension): void => {
    reviewed.value = new Set([...reviewed.value, extension.digest]);
};
const folderOf = (dir: string): string => `.intentic/config/workspace-extensions/${dir}`;
</script>

<template>
    <!-- "Needs you" only to whoever may answer it: everyone else reads the same cards with nothing to press. -->
    <Section :label="manage ? t(`shared.needs`) : t(`sandbox.words.needsAttention`)" :tone="tone" data-extensions-owed>
        <!-- Why one waits is how the page works, so it is the (i)'s; what a yes allows is on each card. -->
        <template v-if="waiting.length > 0" #info><WaitingApprovalExplainer /></template>
        <ExtensionGrid
            :entries="troubled"
            :manage="manage"
            @toggle="(entry, enabled) => emit(`toggle`, entry, enabled)"
            @start-again="(entry) => emit(`startAgain`, entry)"
            @open="(entry) => emit(`open`, entry)"
        >
            <ExtensionCard
                v-for="extension in waiting"
                :key="extension.id"
                :data-waiting="extension.id"
                :class="opened(extension) ? `col-span-full` : ``"
                :name="extensionTitleOf(extension.manifest)"
                :line="extension.manifest.description ?? folderOf(extension.dir)"
                :art="extension.manifest.art"
                :logo="extension.manifest.logo"
                :icon="extension.manifest.icon"
            >
                <template v-if="manage" #control>
                    <Button v-if="!opened(extension)" tier="boring" size="small" :label="t(`sandbox.extensionsInstalled.review`)" @click="review(extension)" />
                    <Button
                        v-else
                        tier="accent"
                        size="small"
                        :label="t(`sandbox.extensionsInstalled.approve`)"
                        :loading="extensionBusy(extension.id)"
                        @click="emit(`approve`, extension)"
                    />
                </template>
                <!-- What a yes allows, drawn as the update on offer draws it (AccessDiff). Starting agent runs spends the
                     owner's subscriptions, so its jobs and the setup each runs on are under that line, to be moved before
                     the yes. -->
                <template v-if="opened(extension)" #default>
                    <AccessDiff
                        :added="extension.powers.added"
                        :removed="extension.powers.removed"
                        :extension="extensionIdOf(extension.manifest)"
                        :jobs="extension.manifest.contributes?.modelRoles"
                        :editable="manage"
                    />
                </template>
            </ExtensionCard>
            <ExtensionCard v-for="entry in invalid" :key="entry.dir" class="col-span-full" :name="entry.dir" :line="folderOf(entry.dir)">
                <p class="text-danger">{{ entry.error }}</p>
            </ExtensionCard>
            <ExtensionCard v-for="status in unlisted" :key="status.id" class="col-span-full" :name="status.extensionId">
                <template #line>
                    <span class="first-letter:uppercase" :class="status.state === `error` ? `text-danger` : `text-warning`">{{
                        hostStateWord(status.state)
                    }}</span>
                </template>
                <p v-if="status.detail" class="text-warning">{{ status.detail }}</p>
            </ExtensionCard>
        </ExtensionGrid>
    </Section>
</template>
