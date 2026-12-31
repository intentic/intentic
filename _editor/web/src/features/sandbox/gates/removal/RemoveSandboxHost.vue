<script setup lang="ts">
import type { SandboxSummary } from "@intentic/api-contract";
import { Button, Modal } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onUnmounted, ref } from "vue";
import { useRouter } from "vue-router";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { NOTHING_TO_OPEN_PATH } from "../../../../app/environments/nothingToOpen";
import { withdrawHereQuietly } from "../../../../models/contacts/listedOn";
import { closeRemoveSandbox, removeSandboxAsked } from "../../../../models/sandbox/removal/removeSandbox";
import RemoveSandboxDialog from "./RemoveSandboxDialog.vue";

// THE WINDOW'S ONE REMOVE SANDBOX DIALOG (models/sandbox/removal/removeSandbox.ts), mounted by the shell above every page: the
// sandbox's settings, the gates and the Getting-started ring ask for it, and removing the sandbox on screen switches to
// another one, which would take a dialog mounted by the page that asked along with it. The countdown and the run are
// the window's (removalRun.ts), so this only says which sandbox the dialog is about; opening it on a sandbox whose
// removal is under way shows that removal.

const t = useT();
const router = useRouter();
const sandbox = useSandbox();

// A sandbox that was left on the account but could not be asked to take this person off its own member list, so it still
// lists them: said until it is dismissed, since the row it would have been said on is gone.
const stillListed = ref<{ readonly name: string; readonly reason: string }>();

// Drops the account row (a member first leaves the sandbox's own list), which goes on in the sandbox used before it; with
// none to go on in, the reader goes to Home: its first run with none left (app/environments/nothingToOpen.ts), else the
// ones to choose from.
// Leaving the shell takes the dialog with it: nothing shows the question any more, so a removal that ends now is said
// where the reader went (removalRun.ts reads whether the dialog is on its sandbox).
onUnmounted(closeRemoveSandbox);

const removeRow = async (target: SandboxSummary): Promise<void> => {
    // One this platform's directory lists on its own signed word (listedOn.ts) takes that word back first, while its row
    // still says where it answers, so it does not keep announcing to a row that is gone.
    if (target.identityPinned === true) {
        await withdrawHereQuietly(target.id);
    }
    const outcome = await sandbox.remove(target.id);
    // Only once the row is really gone: leaving for the setup on the optimistic drop took the reader off the shell, and
    // the dialog with it, before a refusal could bring the row back and say why.
    if (sandbox.activeSandboxId.value === undefined) {
        void router.push(NOTHING_TO_OPEN_PATH);
    }
    if (outcome?.grant === `kept`) {
        stillListed.value = { name: target.name, reason: outcome.reason };
    }
};
</script>

<template>
    <RemoveSandboxDialog :target="removeSandboxAsked" :remove-row="removeRow" @close="closeRemoveSandbox" />
    <Modal
        :open="stillListed !== undefined"
        size="sm"
        :header="t(`sandbox.sandboxSwitcher.leftStillListedHeader`)"
        :description="stillListed === undefined ? undefined : t(`sandbox.sandboxSwitcher.leftStillListed`, stillListed)"
        @update:open="(open: boolean) => open || (stillListed = undefined)"
    >
        <template #footer>
            <Button :label="t(`ui.action.done`)" tier="accent" @click="stillListed = undefined" />
        </template>
    </Modal>
</template>
