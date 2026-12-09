<!-- THE NEW SANDBOX'S DIALOG, over the reader's screen while it asks for one and nothing has started yet (newSandbox.ts
     says why it is a dialog), drawn by the host (NewSandboxHost.vue): a name, where it runs (its "More ways" included: a command for a server, an address already answering), Create. The press goes to the host's run (NewSandboxHost.vue), which takes the ask out
     of Home's address (or answers the ask made in place) once the press went somewhere, and that closes this. A press the platform refused stays here with
     the reason; one still in flight cannot be put away, since what it makes would be left running with no tile. -->
<script setup lang="ts">
import { Button, Modal } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { closeNewSandbox } from "../../../models/sandbox/addSandbox";
import { HOME_PATH } from "../../../lib/routes/firstScreens";
import AddSandboxForm from "../../setup/add/AddSandboxForm.vue";
import { ATTACH, HOSTED } from "../../setup/add/useAddSandbox";
import { closesBackTo, newSandboxShownBy, type NewSandboxRun } from "./newSandbox";

const { run } = defineProps<{ run: NewSandboxRun }>();

const t = useT();
const router = useRouter();
const route = useRoute();
const { blocked, pick, busy: creating, plan } = run.here.add;
// An address already answering is connected, not created; a machine of ours on a paid plan carries its price, and is the
// dialog's one paid step: the press says which.
const paidPlan = computed(() => (pick.value === HOSTED ? plan.offer.value : undefined));
const pressLabel = computed(() => (pick.value === ATTACH ? t(`ui.action.connect`) : (paidPlan.value?.label ?? t(`home.newSandbox.create`))));

// Put away. Never pressed and asked in place: nothing moved, so only the dialog goes. Asked by Home's address: back where
// that came from (the chat, or a sandbox the reader was in), else Home's chat; never Back onto a page that would ask
// again (newSandbox.ts `closesBackTo`).
// Pressed and refused: the run is let go, which takes the reader to Home's chat as well.
const close = (): void => {
    if (creating.value) {
        return;
    }
    if (run.pressed.value) {
        run.dismiss();
        return;
    }
    if (!newSandboxShownBy(route)) {
        closeNewSandbox();
        return;
    }
    closeNewSandbox();
    if (closesBackTo(router.options.history.state[`back`])) {
        router.back();
        return;
    }
    void router.replace(HOME_PATH);
};
</script>

<template>
    <Modal
        :open="true"
        size="md"
        :header="t(`home.newSandbox.title`)"
        :description="t(`setup.addSandbox.description`)"
        :dismissable="!creating"
        data-new-sandbox-dialog
        @update:open="(open: boolean) => open || close()"
    >
        <AddSandboxForm :add="run.here.add" @submit="run.create" />

        <template #footer>
            <div class="flex w-full flex-wrap items-center justify-end gap-2">
                <Button :label="t(`ui.action.cancel`)" tier="quiet" :disabled="creating" @click="close" />
                <Button
                    :label="pressLabel"
                    :tier="paidPlan?.paid ? `loud` : `accent`"
                    :loading="creating"
                    :disabled="blocked"
                    data-new-sandbox-create
                    @click="run.create"
                />
            </div>
        </template>
    </Modal>
</template>
