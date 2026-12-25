<!-- ADD A SANDBOX WHERE THERE IS NO HOME TO DO IT ON: a phone, and a guest's window (models/sandbox/addSandbox.ts says who
     gets this and who gets Home's new sandbox in place). A name, where it runs (its "More ways" included), one press
     (useAddSandbox.ts). Mounted by the shell while asked for and, from Create, until its run is over (addSandbox.ts
     `keepAddSandbox`), so the registry watch and the offers it reads live as long as the run, not as long as the dialog:
     closed mid-press or mid-run and opened again, it shows the run still going (2026-12-16). A run that needs nothing
     more from the reader goes when its dialog closes: one refused or failed, a command never run, one already open.
     Home's address asking for it keeps what it named once the shell took its ask: a row to finish
     (`finish=<id>`), a machine of ours (`machine=hosted`, `tier=`); it is taken from the address here, as the press. An
     account's first cloud sandbox, asked for by that address, is made with no form (firstCloud.ts). Once the new sandbox reports in, the setup row selects it, which re-points the workspace there behind
     the dialog; the dialog stays up through its first start (AddSandboxOpening.vue) and closes onto a workspace ready to
     use. -->
<script setup lang="ts">
import { isHostedTierId } from "@intentic/constants";
import { Button, Modal, overlayBackSettled, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { desktopVersion } from "../../../app/environments/desktop";
import { nativeTakesBack } from "../../../app/environments/nativeApp";
import { useOwnBar } from "../../../app/environments/nativeBar";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { AGAIN_VALUE } from "../../../models/sandbox/finishOnHome";
import { finishableSandboxes } from "../../../models/sandbox/live/roster";
import { addSandboxAsked, closeAddSandbox, endAddSandbox, keepAddSandbox } from "../../../models/sandbox/addSandbox";
import { landOnAfterSwitch } from "../../../models/sandbox/sandboxScreen";
import { masterRail } from "../../../models/home/masterRail";
import { page, toHome, toInside } from "../../../lib/routes/links";
import AddSandboxForm from "./AddSandboxForm.vue";
import AddSandboxRun from "./AddSandboxRun.vue";
import { keptOnClose } from "./addSandboxKept";
import { cloudOffered, firstCloudAsked, pickAsked } from "./firstCloud";
import { ATTACH, HOSTED } from "./useAddSandbox";
import { useAddSandboxHere } from "./useAddSandboxHere";

const t = useT();
const { mobile } = useDevice();
// Set once the new sandbox reported in and was selected: the dialog then waits on its first start, not on its setup.
const opening = ref(false);

const route = useRoute();
const router = useRouter();
const { sandboxes, list } = useSandbox();
const asked = { finish: route.query[`finish`], again: route.query[`again`], machine: route.query[`machine`], tier: route.query[`tier`], plan: route.query[`plan`] };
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
// Put away by the reader. In the Android app, Home was opened for this ask alone, so its screen goes with the dialog
// rather than leaving them on a second home; the dialog's own step back first (useBackDismiss.ts).
const putAway = async (): Promise<void> => {
    close();
    if (nativeTakesBack() && route.name === `home`) {
        await nextTick();
        await overlayBackSettled();
        router.back();
    }
};
// Left by the app's own way back, or for one of its tabs, the page is only sent elsewhere: the dialog stood over whatever
// it showed next.
watch(
    () => nativeTakesBack() && route.name === `home`,
    (here, before) => {
        if (before && !here && addSandboxAsked.value) {
            close();
        }
    },
);
// The dialog has the name and a way out: the Android app's bar over it said both again.
useOwnBar(() => addSandboxAsked.value);
// Its first start is on screen. A phone that asked from Home's list is taken into the new sandbox's chat, which is where
// its first run asks what to run on: closed onto the list, a newcomer was left to press the one sandbox in it.
const shown = (): void => {
    const id = created.value?.id;
    close();
    if (id !== undefined && mobile.value && route.name === `home`) {
        void router.push(toHome(id));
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
const cloudAsk = { machine: asked.machine === `hosted` ? asked.machine : undefined, tier: isHostedTierId(asked.tier) ? asked.tier : undefined } as const;
const named = pickAsked(asked.machine, desktopVersion() !== undefined);
if (named !== undefined) {
    pick.value = named;
}
// An account's first cloud sandbox asks nothing: the dialog says it is getting ready until the press made for the reader
// went somewhere, and is the form again when it could not (firstCloud.ts).
const atOnce = ref(firstCloudAsked(cloudAsk, sandboxes.value));
onMounted(async () => {
    // What the address named is taken from it, so a reload asks nothing again.
    if (asked.finish !== undefined || asked.machine !== undefined || asked.tier !== undefined) {
        const { finish: _finish, again: _again, machine: _machine, tier: _tier, ...rest } = route.query;
        void router.replace({ query: rest });
    }
    const [rows] = await Promise.all([
        // allow(silent-catch): a list the platform could not give reads as unread, which asks with the form.
        atOnce.value ? list().catch(() => undefined) : undefined,
        here.add.read(),
    ]);
    if (atOnce.value && firstCloudAsked(cloudAsk, rows) && cloudOffered(here.add.options.value)) {
        await create();
    }
    atOnce.value = false;
    // The rows Home finishes, on the machine the address asked for, as Home does it (features/home/newSandbox/NewSandboxHost.vue):
    // the failure mail's "start on our servers" and a removed sandbox's "Set it up again" are pressed on phones too.
    const row = finishableSandboxes(sandboxes.value, asked.again === AGAIN_VALUE).find((entry) => entry.id === asked.finish);
    if (row !== undefined) {
        keepAddSandbox();
        await here.add.resume(row, cloudAsk.machine);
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
        @update:open="(open: boolean) => open || putAway()"
    >
        <p v-if="started === undefined && atOnce" class="flex items-center gap-2 text-sm text-muted">
            <Icon name="spinner" spin aria-hidden="true" />
            {{ t(`home.newSandbox.preparing`) }}
        </p>
        <!-- THE FORM: until the press has gone somewhere. -->
        <AddSandboxForm v-else-if="started === undefined" :add="here.add" @submit="create" />
        <!-- THE RUN: what the press started. -->
        <template v-else>
            <AddSandboxRun :here="here" :opening="opening" @shown="shown" />
            <p v-if="!opening" class="mt-3 text-2xs text-muted">{{ t(`setup.addSandbox.keepsGoing`, { name: created?.name ?? `` }) }}</p>
        </template>

        <template #footer>
            <div class="flex w-full flex-wrap items-center justify-end gap-2">
                <template v-if="started === undefined && !atOnce">
                    <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="putAway" />
                    <Button
                        :label="pick === ATTACH ? t(`ui.action.connect`) : (paidPlan?.label ?? t(`ui.action.create`))"
                        :tier="paidPlan?.paid ? `loud` : `accent`"
                        :loading="busy"
                        :disabled="blocked"
                        @click="create"
                    />
                </template>
                <template v-else-if="started !== undefined">
                    <Button v-if="machineFailed" :label="t(`ui.action.tryAgain`)" tier="accent" @click="here.add.retry" />
                    <Button :tier="machineFailed ? `quiet` : `accent`" :label="t(`ui.action.close`)" @click="putAway" />
                </template>
            </div>
        </template>
    </Modal>
</template>
