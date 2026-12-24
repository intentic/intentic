<!-- THE NEW SANDBOX'S RUN, held where leaving its page does not end it (newSandbox.ts says why). Mounted by the shell on a
     desktop while Home's address or a press in place asks for the new sandbox, or a run is under way, keyed by
     `newSandboxGeneration` so a run that ended leaves nothing behind for the next. Draws the dialog, over whatever screen
     the reader is on; the page and the rail's tile draw what it publishes. Once the press has gone somewhere it closes
     the dialog by answering the ask (taking it out of Home's address, or the in-place one), so the reader is where they
     were; a first sandbox, with no screen of its own to go back to, is shown its page. An address
     asking to finish a setup left unfinished (`?finish=<id>`) is that press, made for the reader: no dialog, the row's
     own run. `?machine=hosted` (and its `tier=`) picks a machine of ours in the dialog, and for an account's first
     sandbox is the press itself, with no dialog either (setup/add/firstCloud.ts); `?machine=mine` picks the command; `?found=` is where its reader lands
     once it is open (lib/foundOnComputer.ts).
     A SETUP STILL UNDER WAY AS THE PAGE LOADS is taken up again (2026-12-17, newSandbox.ts `setupToTakeUp`): a reload
     had left it only "Finish setting up" in the checklist.
     A READER ELSEWHERE IS TOLD WHAT CHANGED (2026-11-22): inside another sandbox the rail's tile is a small thing to watch,
     so a run that needs their answer, or stopped, stands in the notification lane for as long as that is true, with the
     press that shows it, and one that became ready says so once with the press that opens it. Nobody is moved. -->
<script setup lang="ts">
import type { SandboxSummary } from "@intentic/api-contract";
import { computed, inject, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { desktopVersion } from "../../../app/environments/desktop";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { FOUND_QUERY, foundAfterSetup, landingAfterSetup } from "../../../lib/foundOnComputer";
import { HOME_PATH } from "../../../lib/routes/firstScreens";
import { finishableSandboxes, switchableSandboxes } from "../../../models/sandbox/live/roster";
import { cloudOffered, firstCloudAsked, pickAsked } from "../../setup/add/firstCloud";
import { ADD_SANDBOX_HERE, useAddSandboxHere } from "../../setup/add/useAddSandboxHere";
import { useSetupRunProgress } from "../../setup/progress/useSetupRunProgress";
import { useT } from "@intentic/ui/i18n";
import { useDevice } from "@intentic/ui";
import { ADD_SANDBOX_HOME_PATH, closeNewSandbox, newSandboxAsked } from "../../../models/sandbox/addSandbox";
import { useNotifications } from "../../../workbench/notifications/notifications";
import NewSandboxDialog from "./NewSandboxDialog.vue";
import { desktopGauge, hostedGauge, machineGauge, type NewSandboxGauge } from "./newSandboxGauge";
import {
    againAskedBy,
    finishAskedBy,
    followedSetup,
    followedSetups,
    machineAskedBy,
    markReady,
    newSandbox,
    newSandboxBusy,
    newSandboxDialogShown,
    newSandboxGeneration,
    newSandboxShownBy,
    type NewSandboxRun,
    paidAskedBy,
    readNewSandbox,
    seenReady,
    setupToTakeUp,
    tierAskedBy,
} from "./newSandbox";

const route = useRoute();
const router = useRouter();
const sandbox = useSandbox();
const watching = computed(() => newSandboxShownBy(route));

const pressed = ref(false);
const opening = ref(false);
const resumed = ref(false);
// The row being finished and the machine it was asked to be finished on, kept for a press again after its start was refused:
// "Try again" on a machine of ours asked for by name used to answer with a command for a terminal (2026-12-24).
let finished: { readonly row: SandboxSummary; readonly asked: `hosted` | undefined } | undefined;
// How the run ended, decided once: whatever answers after that (a navigation this host made, a late report) is not news.
let settled = false;

// Over: the shell mounts the next host if Home still asks for one, and none otherwise. Its row, followed here, is not
// taken up again by itself (newSandbox.ts `setupToTakeUp`): a run let go stays let go. The ask it answered goes with it
// here, not by a watcher: the shell unmounts this host in the same flush, before one of its watchers would run.
const end = (): void => {
    closeNewSandbox();
    const id = here.add.created.value?.id;
    if (id !== undefined) {
        followedSetup(id);
    }
    newSandboxBusy.value = false;
    newSandboxGeneration.value += 1;
};

// What the desktop app found signed in on this computer, named by the address that asked: offered once it is open.
const found = route.query[FOUND_QUERY];

// Opened: into the new sandbox, on its own first screen, or on its Sandbox ▸ Models when the app found AI tools signed in
// here (landingAfterSetup), whether they asked from Home or in place. Dismissed: Home's own chat again, where the one the
// reader had is selected, or for an ask made in place the screen it was made on.
const leave = async (opened: boolean): Promise<void> => {
    // Answered before the navigation, which this host outlives: the dialog is not up over it meanwhile.
    closeNewSandbox();
    if (opened || watching.value) {
        await router.replace(opened ? landingAfterSetup(here.add.created.value?.id, foundAfterSetup(found)) : HOME_PATH);
    }
    end();
};

const t = useT();
const notifications = useNotifications();

// In the reader's list now, a tile like the rest; one they were not watching says it is ready until it is opened, and
// the notification lane says so once, with the press that opens it where a watching reader would have landed.
const readyUnseen = (sandboxId: string): void => {
    if (settled) {
        return;
    }
    settled = true;
    markReady(sandboxId);
    const name = here.add.created.value?.name ?? ``;
    const landing = landingAfterSetup(sandboxId, foundAfterSetup(found));
    notifications.report({
        tone: `done`,
        title: t(`home.newSandbox.toast.ready`, { name }),
        actions: [
            {
                label: t(`ui.action.open`),
                tier: `accent`,
                run: () => {
                    seenReady(sandboxId);
                    void router.push(landing);
                },
            },
        ],
    });
    end();
};

const here = inject(ADD_SANDBOX_HERE, useAddSandboxHere, false)({
    appStays: true,
    tier: tierAskedBy(route),
    paid: paidAskedBy(route),
    // Only a reader looking at it is moved onto it; one back in another sandbox's chat stays there.
    selects: () => watching.value,
    reportedIn: (sandboxId) => {
        if (watching.value) {
            opening.value = true;
            return;
        }
        // A sandbox connected by its address reports in on the press itself, with the dialog that asked for it still up: its
        // reader is watching, so they are taken in. (2026-12-24) It used to count as made while they were elsewhere, and the
        // ask, still unanswered, put a fresh "New sandbox" form up over the sandbox just connected, press after press.
        if (newSandboxAsked.value) {
            run.opened();
            return;
        }
        readyUnseen(sandboxId);
    },
});
// What the address asked for by name is the dialog's pick, while it is on offer; the form says why a machine of ours is not.
const cloudAsk = { machine: machineAskedBy(route), tier: tierAskedBy(route) };
const named = pickAsked(route.query[`machine`], desktopVersion() !== undefined);
if (named !== undefined) {
    here.add.pick.value = named;
}
// An account's first, asked for by name, needs no form: its page stands while the list and the offers are read, then the
// press is made for the reader. Refused, or with no machine to be had, the dialog comes up instead and says so.
const atOnce = ref(firstCloudAsked(cloudAsk, sandbox.sandboxes.value));
onMounted(async () => {
    const [rows] = await Promise.all([
        // allow(silent-catch): a list the platform could not give reads as unread, which asks with the form.
        atOnce.value ? sandbox.list().catch(() => undefined) : undefined,
        here.add.read(),
    ]);
    if (atOnce.value && firstCloudAsked(cloudAsk, rows) && cloudOffered(here.add.options.value)) {
        await run.create();
    }
    atOnce.value = false;
});

// Left while its first start was still on screen: it is ready enough to be a tile, and the reader chose another.
watch(watching, (now) => {
    const id = here.add.created.value?.id;
    if (!now && opening.value && id !== undefined) {
        readyUnseen(id);
    }
});

// Started: the dialog goes, and the reader with another sandbox stays on the screen they pressed it over (Home's chat when
// the ask was Home's address) while the tile carries the run. A first sandbox has nothing else to show, so its reader is
// shown its page. The address is replaced, not pushed, so Back still leads where it led before the + was pressed.
watch(
    () => here.add.started.value !== undefined,
    (now, before) => {
        if (!now || before) {
            return;
        }
        const askedHere = newSandboxAsked.value;
        closeNewSandbox();
        const id = here.add.created.value?.id;
        const others = switchableSandboxes(sandbox.sandboxes.value).some((box) => box.id !== id);
        if (watching.value && others) {
            void router.replace(HOME_PATH);
        } else if (askedHere && !watching.value && !others) {
            void router.replace(ADD_SANDBOX_HOME_PATH);
        }
    },
);
// Add sandbox pressed again while this run is under way: one run at a time, so the press shows it rather than nothing.
watch(newSandboxAsked, (now) => {
    if (now && here.add.started.value !== undefined) {
        closeNewSandbox();
        if (!watching.value) {
            void router.push(ADD_SANDBOX_HOME_PATH);
        }
    }
});

// HOW FAR IT HAS GOT, whichever way it runs (newSandboxGauge.ts), read here where the run lives so the tile, the cluster and
// This computer's page say it while its own page is not on screen. A machine's lines are read by the engine its page
// reads them with.
const onMachine = useSetupRunProgress(here.add.onMachine.run);
// When the press went somewhere, for a lane that does not note its own start.
const startedAt = ref<number>();
watch(
    () => here.add.started.value,
    (now) => {
        startedAt.value = now === undefined ? undefined : (startedAt.value ?? Date.now());
    },
    { immediate: true },
);
const laneGauge = (): NewSandboxGauge | undefined => {
    switch (here.add.started.value?.kind) {
        case `here`: {
            const report = here.desktopReport.value;
            return report === undefined ? undefined : desktopGauge(report);
        }
        case `machine`: {
            const read = onMachine.value;
            return read === undefined ? undefined : machineGauge(read);
        }
        case `hosted`:
            return here.add.hostedRow.value === null || here.add.hostedWait.value.failure !== undefined ? undefined : hostedGauge(here.add.hostedWait.value.steps);
        default:
            return undefined;
    }
};
const gauge = computed((): NewSandboxGauge | undefined => {
    if (here.add.started.value === undefined) {
        return undefined;
    }
    const read = laneGauge() ?? { share: undefined };
    return { ...read, startedAt: read.startedAt ?? startedAt.value };
});

const { blocked, busy } = here.add;
const run: NewSandboxRun = {
    here,
    pressed,
    opening,
    resumed,
    atOnce,
    gauge,
    create: async () => {
        // A press the form would not take starts nothing, and puts up no tile that would stand for nothing.
        if (blocked.value || busy.value) {
            return;
        }
        pressed.value = true;
        newSandboxBusy.value = true;
        await here.add.create();
    },
    resume: async (row, asked) => {
        if (busy.value || here.add.started.value !== undefined) {
            return;
        }
        // One waited on because it already had a machine of ours is a machine of ours to press for again, had it since or not.
        finished = { row, asked: asked ?? ((row.hosted ?? null) === null ? undefined : `hosted`) };
        resumed.value = true;
        pressed.value = true;
        newSandboxBusy.value = true;
        await here.add.resume(row, asked);
    },
    retry: () => {
        if (resumed.value && here.add.started.value === undefined && finished !== undefined) {
            const { row, asked } = finished;
            // As the list has it now: a start that was refused may have left the row changed (a machine handed back).
            void run.resume(sandbox.sandboxes.value.find((entry) => entry.id === row.id) ?? row, asked);
            return;
        }
        void here.add.retry();
    },
    opened: () => {
        if (settled || here.add.created.value === null) {
            return;
        }
        settled = true;
        void leave(true);
    },
    dismiss: () => {
        if (settled) {
            return;
        }
        settled = true;
        void leave(false);
    },
};
newSandbox.value = run;

// What needs the reader while they are elsewhere: an answer the run waits for, or a run that stopped. It stands as long
// as that is true and the reader is not on its page; put away, it stays away until the run stands somewhere else.
const putAway = ref<string | undefined>();
const stopHolding = notifications.hold(`new-sandbox`, () => {
    const reading = readNewSandbox(run);
    if (reading === undefined || watching.value || (reading.phase !== `asking` && reading.phase !== `failed`) || putAway.value === reading.phase) {
        return undefined;
    }
    const name = reading.name === `` ? t(`home.newSandbox.title`) : reading.name;
    const phase = reading.phase;
    return {
        kind: `condition`,
        tone: phase === `failed` ? `danger` : `warning`,
        title: phase === `failed` ? t(`home.newSandbox.toast.failed`, { name }) : t(`home.newSandbox.toast.asking`, { name }),
        actions: [{ label: phase === `failed` ? t(`home.newSandbox.toast.seeWhy`) : t(`home.newSandbox.toast.show`), tier: `accent`, run: () => void router.push(ADD_SANDBOX_HOME_PATH) }],
        dismiss: () => {
            putAway.value = phase;
        },
    };
});

// Asked by the address to finish a row: pressed for the reader once the account's list names it as theirs and unfinished,
// or as theirs and removed from its machine (the removed notice's "Set it up again"), or, where the press said so
// (`again`), as any sandbox of theirs. A row the list does not offer (a stale link, someone else's) asks nothing, and
// Home's chat comes back.
watch(
    () => [finishAskedBy(route), sandbox.sandboxes.value] as const,
    ([asked, rows]) => {
        if (asked === undefined || pressed.value) {
            return;
        }
        const row = finishableSandboxes(rows, againAskedBy(route)).find((entry) => entry.id === asked);
        if (row !== undefined) {
            void run.resume(row, machineAskedBy(route));
        } else {
            void router.replace(HOME_PATH);
        }
    },
    { immediate: true },
);
// A setup still under way as the page loaded (newSandbox.ts `setupToTakeUp`), taken up for the reader while nothing else
// asks this host for anything: its tile stands on the rail again and nobody is moved, but a reader on Home's first run,
// with no other sandbox, is shown its page, as a first sandbox's reader is.
watch(
    () => setupToTakeUp(sandbox.sandboxes.value, followedSetups.value),
    (row) => {
        if (row === undefined || pressed.value || watching.value || newSandboxAsked.value) {
            return;
        }
        followedSetup(row.id);
        void run.resume(row);
        if (route.name === `home` && !switchableSandboxes(sandbox.sandboxes.value).some((box) => box.id !== row.id)) {
            void router.replace(ADD_SANDBOX_HOME_PATH);
        }
    },
    { immediate: true },
);
const { mobile } = useDevice();
const dialogShown = computed(() => !mobile.value && newSandboxDialogShown(route, run));
onUnmounted(() => {
    stopHolding();
    if (newSandbox.value === run) {
        newSandbox.value = undefined;
    }
});
</script>

<template>
    <NewSandboxDialog v-if="dialogShown" :run="run" />
    <span v-else hidden></span>
</template>
