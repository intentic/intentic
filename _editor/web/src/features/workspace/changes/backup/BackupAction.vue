<script setup lang="ts">
import { Button, type ButtonTier, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { RouterLink, useRouter } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { agentById } from "../../../../models/fleet/useAgents-fleet";
import { type BackupAction, sendForReviewLabel } from "../../../../models/changes/backup/backupWords";
import { useBackup } from "../../../../models/changes/backup/useBackup";
import FixWithAgent from "../../../../parts/fleet/FixWithAgent.vue";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { useAudience } from "../../../../app/useAudience";
import { PUBLISH_ANCHOR } from "../../../../models/sandbox/publishAnchor";

// THE ONE PRESS A REPOSITORY'S BACKUP ASKS FOR (backupWords.ts backupAction), wherever its status is shown: the Save
// panel's line and the developer's banner draw the same press for the same kind. A secret's two presses stand together.

const t = useT();
const words = useVocabulary();
// A maker's word for publishing is "Back up", which beside a line saying nothing is backed up reads as the press itself.
const { audience, maker } = useAudience();
const router = useRouter();
const backup = useBackup();

const { action, repo, tier = `accent` } = defineProps<{
    action: BackupAction;
    repo: string;
    // Accent where it is the one way forward from the failure the surface reports; a list of several keeps them boring.
    tier?: ButtonTier;
}>();
// A press the surface answers itself: the Back up flow, which asks before anything leaves (usePushFlow).
const emit = defineEmits<{ "back-up": [] }>();

const conversationTitle = (id: string): string => agentById(id)?.title ?? id.slice(0, 8);

const reconnect = (capability: `github` | `gitlab` | undefined): void => {
    void router.push(here(page.capabilities(capability)));
};
</script>

<template>
    <FixWithAgent v-if="action.kind === `fix`" :fix="action.fix" :tier="tier" :label="t(`workspace.backup.fixIt`)" />

    <!-- Somebody is on it already; their conversation, rather than a second press racing them. -->
    <span v-else-if="action.kind === `fixing`" class="flex min-w-0 items-center gap-1.5 text-2xs text-muted" data-backup-fixing>
        <Icon name="spinner" spin class="shrink-0 text-2xs text-link" />
        <i18n-t keypath="workspace.backup.fixingBy" tag="span" scope="global" class="min-w-0 truncate">
            <template #conversation>
                <RouterLink :to="here(page.agent(action.conversation))" class="text-link hover:underline">{{
                    conversationTitle(action.conversation)
                }}</RouterLink>
            </template>
        </i18n-t>
    </span>

    <Button
        v-else-if="action.kind === `reconnect`"
        size="small"
        :tier="tier"
        :label="t(`workspace.backup.reconnect`, { host: action.host === `` ? words.repo : action.host })"
        @click="reconnect(action.capability)"
    />

    <Button
        v-else-if="action.kind === `pull-request`"
        size="small"
        :tier="tier"
        :label="sendForReviewLabel(audience)"
        :loading="backup.busy(repo)"
        @click="backup.sendAsPullRequest(repo)"
    />

    <!-- Taking it out is the safe way forward, so it leads; letting it go needs the tip the finding was shown on. -->
    <span v-else-if="action.kind === `secret`" class="flex flex-wrap items-center gap-1.5">
        <FixWithAgent :fix="action.takeOut" :tier="tier" :label="t(`workspace.backup.takeItOut`)" />
        <Button
            v-if="action.through !== undefined"
            size="small"
            tier="boring"
            :label="t(`workspace.backup.notASecret`)"
            :loading="backup.busy(repo)"
            @click="backup.allow(repo, action.through)"
        />
    </span>

    <Button
        v-else-if="action.kind === `retry`"
        size="small"
        :tier="tier"
        :label="t(`ui.action.tryAgain`)"
        :loading="backup.busy(repo)"
        @click="backup.backupNow(repo)"
    />

    <RouterLink
        v-else-if="action.kind === `publish`"
        :to="here(page.sandboxSettings(`environment`, { hash: PUBLISH_ANCHOR }))"
        class="text-xs text-link hover:underline"
        >{{ maker ? t(`workspace.backup.setUp`) : words.publish }}</RouterLink
    >

    <Button v-else-if="action.kind === `back-up`" size="small" :tier="tier" :label="words.push" @click="emit(`back-up`)" />
</template>
