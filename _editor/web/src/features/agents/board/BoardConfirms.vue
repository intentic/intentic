<!-- What the board asks before a press that cannot be taken back or takes more than its card along. Apart from the board, so a
     board drawn again leaves the closed dialogs alone, and one opening leaves the board alone. -->
<script setup lang="ts">
import { ConfirmDialog } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAuth } from "../../../client/auth/useAuth";
import { foreignShare } from "../../../models/fleet/presses/foreignPress";
import { useAgents } from "../../../models/fleet/useAgents";
import { presenceOthers } from "../../../workbench/presence/usePresence";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import type { useAgentDrag } from "./useAgentDrag";
import type { useArchiveDoor } from "./view/archiveDoor";
import type { useFamilyArchive } from "./view/familyArchive";

const { drag, familyArchive, archiveDoor } = defineProps<{
    drag: Pick<ReturnType<typeof useAgentDrag>, `pendingResolve` | `confirmResolve` | `cancelResolve` | `pendingLand` | `confirmLand` | `cancelLand`>;
    familyArchive: Pick<ReturnType<typeof useFamilyArchive>, `pending` | `heading` | `confirm` | `cancel`>;
    archiveDoor: Pick<ReturnType<typeof useArchiveDoor>, `pendingPurge` | `confirmPurge`>;
}>();
const t = useT();
const { agentById, archived } = useAgents();
const { user } = useAuth();
// The board's own for as long as it stands, so taken once.
const { pendingResolve, confirmResolve, cancelResolve, pendingLand, confirmLand, cancelLand } = drag;
const { pending: pendingFamilyArchive, heading: familyArchiveHeading, confirm: confirmFamily, cancel: cancelFamily } = familyArchive;
const { pendingPurge, confirmPurge } = archiveDoor;
// The press a phone's land confirm ends in, in the reader's words for it, and the card it names.
const words = useVocabulary();
const landingName = computed(() => pendingLand.value?.title ?? t(`agents.agentsView.thisAgent`));
// Resolved live, so a rename or a status change stays visible while the dialog asks.
const resolveTarget = computed(() => (pendingResolve.value === undefined ? undefined : agentById(pendingResolve.value)));
// How much of the archive is other people's, for the one press that deletes all of it.
const othersArchived = computed(() => foreignShare(archived.value, user.value?.email, presenceOthers.value));
</script>

<template>
    <div class="contents">
        <!-- A drag is the easiest gesture here to trigger by accident, and dropping a conflicted card on Finished spends a turn. -->
        <ConfirmDialog
            :open="pendingResolve !== undefined"
            :header="t(`agents.agentsView.agentResolveConflict`)"
            :description="t(`agents.agentsView.willStartTurn`, { agent: resolveTarget?.title ?? t(`agents.agentsView.thisAgent`) })"
            :confirm-label="t(`agents.agentsView.askAgent`)"
            :destructive="false"
            @cancel="cancelResolve"
            @confirm="confirmResolve"
        >
            <p class="text-xs text-muted">{{ t(`agents.agentsView.nothingWrittenToWorkspace`) }}</p>
        </ConfirmDialog>
        <!-- On a phone a card's land asks first (useAgentDrag.pressLand), saying what goes where: its press sits under the thumb that scrolls the board. -->
        <ConfirmDialog
            :open="pendingLand !== undefined"
            :header="t(`agents.agentsView.landConfirmTitle`)"
            :description="
                pendingLand?.chosen === `reland`
                    ? t(`agents.agentsView.relandConfirmBody`, { agent: landingName })
                    : t(`agents.agentsView.landConfirmBody`, { agent: landingName })
            "
            :confirm-label="pendingLand?.chosen === `reland` ? words.landAgain : words.land"
            :destructive="false"
            tone="success"
            @cancel="cancelLand"
            @confirm="confirmLand"
        >
            <p v-if="pendingLand?.chosen === `land` && pendingLand.files !== undefined" class="text-xs text-muted">
                {{ t(`agents.agentsView.landConfirmFiles`, { count: pendingLand.files }, pendingLand.files) }}
            </p>
        </ConfirmDialog>
        <!-- Archiving loses nothing, but one tap taking a whole family off the board is not something to do unasked. -->
        <ConfirmDialog
            :open="pendingFamilyArchive !== undefined"
            :header="familyArchiveHeading"
            :description="t(`agents.agentsView.archiveFamilyKept`)"
            :confirm-label="
                t(
                    `agents.agentsView.archiveWithSubagents`,
                    { count: (pendingFamilyArchive?.children ?? 0) + 1 },
                    (pendingFamilyArchive?.children ?? 0) + 1,
                )
            "
            :destructive="false"
            @cancel="cancelFamily"
            @confirm="confirmFamily"
        />
        <!-- The one dialog guarding something unrecoverable: says what goes in the terms the archive has promised all along ("nothing is lost"). -->
        <ConfirmDialog
            :open="pendingPurge"
            :header="t(`agents.agentsView.deleteEveryArchivedAgent`)"
            :description="t(`agents.agentsView.archivedWillBeDeleted`, { count: archived.length }, archived.length)"
            :confirm-label="t(`agents.agentsView.deleteAgents`, { count: archived.length }, archived.length)"
            @cancel="pendingPurge = false"
            @confirm="confirmPurge"
        >
            <!-- Delete all takes everybody's, and the count alone doesn't say so: whose else goes is named before the yes. -->
            <p v-if="othersArchived.count > 0" class="text-xs font-medium text-warning" data-purge-others>
                {{
                    t(
                        `agents.agentsView.archivedOthers`,
                        { count: othersArchived.count, names: othersArchived.owners.map((owner) => owner.name).join(`, `) },
                        othersArchived.count,
                    )
                }}
            </p>
            <p class="text-xs text-muted">{{ t(`agents.agentsView.workTheyAlreadyLanded`) }}</p>
        </ConfirmDialog>
    </div>
</template>
