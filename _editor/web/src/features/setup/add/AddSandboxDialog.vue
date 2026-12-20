<!-- ADD A SANDBOX WHERE THERE IS NO HOME TO DO IT ON: a phone, and a guest's window (models/sandbox/addSandbox.ts says who
     gets this and who gets Home's new sandbox in place). A name, where it runs (its "More ways" included), one press
     (useAddSandbox.ts). Mounted by the shell while asked for and, from Create, until its run is over (addSandbox.ts
     `keepAddSandbox`), so the registry watch and the offers it reads live as long as the run, not as long as the dialog:
     closed mid-press or mid-run and opened again, it shows the run still going (2026-12-16). A run that needs nothing
     more from the reader goes when its dialog closes: one refused or failed, a command never run, one already open.
     Home's address asking for it keeps what it named once the shell took its ask: a row to finish
     (`finish=<id>`), a machine of ours (`machine=hosted`, `tier=`); it is taken from the address here, as the press. Once the new sandbox reports in, the setup row selects it, which re-points the workspace there behind
     the dialog; the dialog stays up through its first start (AddSandboxOpening.vue) and closes onto a workspace ready to
     use. -->
<script setup lang="ts">
import { isHostedTierId } from "@intentic/constants";
import { Button, Modal, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { unfinishedSandboxes } from "../../../models/sandbox/live/roster";
import { addSandboxAsked, closeAddSandbox, endAddSandbox, keepAddSandbox } from "../../../models/sandbox/addSandbox";
import { landOnAfterSwitch } from "../../../models/sandbox/sandboxScreen";
import { masterRail } from "../../../models/home/masterRail";
import { page, toInside } from "../../../lib/routes/links";
import AddSandboxForm from "./AddSandboxForm.vue";
import AddSandboxRun from "./AddSandboxRun.vue";
import { keptOnClose } from "./addSandboxKept";
import { ATTACH, HOSTED } from "./useAddSandbox";
import { useAddSandboxHere } from "./useAddSandboxHere";

const t = useT();
const { mobile } = useDevice();
// Set once the new sandbox reported in and was selected: the dialog then waits on its first start, not on its setup.
const opening = ref(false);

const route = useRoute();
const router = useRouter();
const { sandboxes } = useSandbox();
const asked = { finish: route.query[`finish`], machine: route.query[`machine`], tier: route.query[`tier`], plan: route.query[`plan`] };
const here = useAddSandboxHere({
    appStays: false,
    tier: isHostedTierId(asked.tier) ? asked.tier : undefined,
    paid: asked.plan === `welcome`,
    selects: () => true,
    reportedIn: () => {
        opening.value = true;
        // Selected behind a dialog nobody has up: the workspace it opens onto is the news, and the run is over.
        if (!addSandboxAsked.value) {
            endAddSandbox();
        }
    },
});
const { blocked, pick, busy, started, created, onMachine, plan } = here.add;

// Put away: the run stays while it still goes by itself, and goes with the dialog once it needs nothing more.
const close = (): void => {
    closeAddSandbox();
    const add = here.add;
    const report = here.desktopReport.value;
    const kept = keptOnClose({
        busy: busy.value,
        started: started.value?.kind,
        opened: opening.value,
        claimed: add.claimedAt.value !== null,
        failed:
            (started.value?.kind === `machine` && onMachine.run.failure.value !== undefined) ||
            (started.value?.kind === `hosted` && add.hostedRow.value !== null && add.hostedWait.value.failure !== undefined) ||
            (started.value?.kind === `command` && add.command.wait.reportFailures.value !== null) ||
            (started.value?.kind === `here` && (report?.state === `failed` || report?.state === `stopped`)),
    });
    if (!kept) {
        endAddSandbox();
    }
};
// The press keeps the run from here on, dialog or not; one refused before anything started, with nobody to read why, is over.
const create = async (): Promise<void> => {
    keepAddSandbox();
    await here.add.create();
    if (!addSandboxAsked.value && started.value === undefined && !busy.value) {
        endAddSandbox();
    }
};
// A machine of ours on a paid plan: the press carries its price, and is the dialog's one paid step.
const paidPlan = computed(() => (pick.value === HOSTED ? plan.offer.value : undefined));
if (asked.machine === `hosted`) {
    pick.value = HOSTED;
}
onMounted(async () => {
    // What the address named is taken from it, so a reload asks nothing again.
    if (asked.finish !== undefined || asked.machine !== undefined || asked.tier !== undefined) {
        const { finish: _finish, machine: _machine, tier: _tier, ...rest } = route.query;
        void router.replace({ query: rest });
    }
    await here.add.read();
    const row = unfinishedSandboxes(sandboxes.value).find((entry) => entry.id === asked.finish);
    if (row !== undefined) {
        keepAddSandbox();
        await here.add.resume(row);
    }
});
// Added from inside a sandbox, the new one opens on the full-screen chat, where its first session starts, rather than on
// the shell's default (the file tree with the chat docked). Recorded the moment the row exists: the switch lands on it
// once the row is selected. A phone keeps its own landing, a conversation already.
watch(
    () => created.value?.id,
    (id) => {
        if (id !== undefined && !mobile.value && !masterRail.value) {
            landOnAfterSwitch(id, toInside(id, page.chat()));
        }
    },
);

const machineFailed = computed(() => started.value?.kind === `machine` && onMachine.run.failure.value !== undefined);
</script>

<template>
    <Modal
        :open="addSandboxAsked"
        size="md"
        :header="t(`setup.addSandbox.title`)"
        @update:open="(open: boolean) => open || close()"
    >
        <!-- THE FORM: until the press has gone somewhere. -->
        <AddSandboxForm v-if="started === undefined" :add="here.add" @submit="create" />
        <!-- THE RUN: what the press started. -->
        <template v-else>
            <AddSandboxRun :here="here" :opening="opening" @shown="close" />
            <p v-if="!opening" class="mt-3 text-2xs text-muted">{{ t(`setup.addSandbox.keepsGoing`, { name: created?.name ?? `` }) }}</p>
        </template>

        <template #footer>
            <div class="flex w-full flex-wrap items-center justify-end gap-2">
                <template v-if="started === undefined">
                    <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="close" />
                    <Button
                        :label="pick === ATTACH ? t(`ui.action.connect`) : (paidPlan?.label ?? t(`ui.action.create`))"
                        :tier="paidPlan?.paid ? `loud` : `accent`"
                        :loading="busy"
                        :disabled="blocked"
                        @click="create"
                    />
                </template>
                <template v-else>
                    <Button v-if="machineFailed" :label="t(`ui.action.tryAgain`)" tier="accent" @click="here.add.retry" />
                    <Button :tier="machineFailed ? `quiet` : `accent`" :label="t(`ui.action.close`)" @click="close" />
                </template>
            </div>
        </template>
    </Modal>
</template>
