<!-- This sandbox's files in a folder on one computer, or its ports alone: which computer, what, where, and one press. A
     computer that is already connected is set up from here; any other runs a command, and the one this app is on picks its
     folder in the system's own dialog. A task of its own rather than a part of adding a device (2026-12-28): most
     computers are added for an agent to work on, and keep none of these files. -->
<script setup lang="ts">
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { Button, Modal, Notice, type NoticeModel, Picker, SegmentedControl, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { desktopVersion, openDesktopLink } from "../../../../app/environments/desktop";
import RunCommand from "../../../../components/RunCommand.vue";
import { runDeviceCommand, useDevices } from "../../../../models/sandbox/devices/useDevices";
import { type SyncMode, useDesktopSync } from "../../../../models/sandbox/devices/useDesktopSync";
import { machineKeyOf } from "../../../../models/sandbox/devices/work/deviceWork";
import { useOperations } from "../../../../workbench/operations/operations";
import { setupSaid, suggestedFolder } from "./syncSetup";

const t = useT();

const { on } = defineProps<{
    /** The connected computer it was opened for, by its connection; the first that could take it where none was named. */
    on?: string | undefined;
}>();
const open = defineModel<boolean>("open", { required: true });

const { active, daemonUrl } = useSandbox();
const sync = useDesktopSync();
const {
    canOperate,
    available,
    statusError,
    folder,
    defaultFolder,
    pairToken,
    pairMode,
    pairExpiresAt,
    minting,
    mintFailure,
    takeover,
    command,
    desktopLink,
} = sync;
const { devices, refetch } = useDevices({ poll: false });

// Connected and answering, and holding nothing of this sandbox yet: set up from here, with nothing to paste. One that
// already syncs or mirrors is changed on its own page.
const reachable = computed(() =>
    devices.value.filter((device) => device.hostId !== undefined && device.online === true && device.sync === undefined),
);

const HERE = `here`;
const OTHER = `other`;
const inApp = desktopVersion() !== undefined;
const targets = computed(() => [
    ...(canOperate.value ? reachable.value.map((device) => ({ value: device.hostId!, label: device.label })) : []),
    ...(inApp ? [{ value: HERE, label: t(`sandbox.syncFolder.thisComputer`) }] : []),
    { value: OTHER, label: t(`sandbox.syncFolder.anotherComputer`) },
]);
const picked = ref<string>();
// A command still waiting to be pasted is what the dialog comes back to; else the computer it was opened for, else the
// first on the list. One that drops while the dialog is open gives its place to the next.
const target = computed<string>({
    get: () => {
        const wanted = picked.value ?? on ?? (pairToken.value === undefined ? undefined : OTHER);
        return targets.value.find(({ value }) => value === wanted)?.value ?? targets.value[0]!.value;
    },
    set: (value) => (picked.value = value),
});
const device = computed<Device | undefined>(() => reachable.value.find(({ hostId }) => hostId === target.value));

// Files are one computer's at a time, ports any number's; below maintainer the daemon grants ports alone.
const wanted = ref<SyncMode>(`sync`);
const mode = computed<SyncMode>({ get: () => (canOperate.value ? wanted.value : `mirror`), set: (value) => (wanted.value = value) });
const modes = computed(() => [
    { value: `sync` as const, label: t(`sandbox.syncFolder.filesAndPorts`) },
    { value: `mirror` as const, label: t(`sandbox.syncFolder.portsOnly`) },
]);

// The computer that keeps the files now, which stops when another starts.
const holder = computed(() => devices.value.find((each) => each.sync?.mode === `sync`));
watch(
    [mode, holder],
    () => {
        takeover.value = mode.value === `sync` && holder.value !== undefined;
    },
    { immediate: true },
);

// A folder nobody typed follows the computer, spelled in that computer's own paths.
const typed = ref(false);
watch(
    device,
    (now) => {
        if (!typed.value && pairToken.value === undefined) {
            folder.value =
                now === undefined ? defaultFolder.value : suggestedFolder(now.facts?.home, active.value?.name ?? `sandbox`, daemonUrl.value);
        }
    },
    { immediate: true },
);
const picksFolder = computed(() => mode.value === `sync` && target.value !== HERE);

// Installing the sync agent out there is a download and a first pass over the folder, minutes rather than a switch being
// flipped, so the run is the ledger's: the dialog closed on it and opened again finds it still going, and then what the
// computer said.
const installs = useOperations<string>(`devices/desktop-sync/install`);
const last = computed(() => installs.all.value.find((run) => run.tag === target.value));
const failure = computed(() => (last.value?.state === `failed` ? last.value.failure : mintFailure.value));
const done = computed(() => (last.value?.state === `done` ? setupSaid(last.value.value ?? ``) || t(`sandbox.syncFolder.started`) : undefined));

// Thrown by the task for a computer that answered no, so the ledger keeps its words as the failure.
class InstallRefused extends Error {}

const installOn = async (chosen: Device): Promise<void> => {
    const id = chosen.hostId!;
    const localDir = folder.value.trim();
    const ask = mode.value === `mirror` ? { mode: mode.value } : { mode: mode.value, localDir, ...(takeover.value ? { takeover: true } : {}) };
    installs.dismiss(id);
    await installs.run(id, {
        what: t(`sandbox.deviceOps.doingOn`, { doing: t(`sandbox.deviceOps.workingInstall`), machine: chosen.label }),
        tag: id,
        // The computer's card and the Devices tile carry it while the reader looks elsewhere.
        machines: { on: [machineKeyOf(devices.value, chosen)], doing: t(`sandbox.deviceOps.workingInstall`) },
        // The computer's own words either way: a refusal names the switch to flip rather than throwing.
        failed: (error): NoticeModel =>
            error instanceof InstallRefused
                ? { tone: `warning`, title: t(`sandbox.deviceOps.refusedInstall`), detail: error.message }
                : noticeFrom(error, t(`sandbox.deviceOps.unreachedInstall`), { tone: `warning` }),
        task: async () => {
            try {
                const result = await runDeviceCommand(id, `sync-install`, ask);
                if (!result.ok) {
                    throw new InstallRefused(result.message);
                }
                return result.message;
            } finally {
                // The computer's row is what confirms it, so ask for a fresh reading either way.
                refetch();
            }
        },
    });
};

const pressing = computed(() => minting.value || last.value?.state === `running`);
const ready = computed(() => !picksFolder.value || folder.value.trim() !== ``);
const shownCommand = computed(() => (target.value === OTHER ? command.value : undefined));
const press = async (): Promise<void> => {
    if (device.value !== undefined) {
        await installOn(device.value);
        return;
    }
    await sync.enable(mode.value);
    if (target.value === HERE && desktopLink.value !== undefined) {
        openDesktopLink(desktopLink.value);
    }
};
const verb = computed(() =>
    device.value !== undefined
        ? mode.value === `sync`
            ? t(`sandbox.syncFolder.startSyncing`)
            : t(`sandbox.syncFolder.mirrorPorts`)
        : target.value === HERE
          ? mode.value === `sync`
              ? t(`sandbox.syncFolder.chooseFolder`)
              : t(`sandbox.syncFolder.mirrorPorts`)
          : t(`sandbox.syncFolder.getCommand`),
);

// What was picked is this opening's; a command nobody has run yet is kept until it lapses (useDesktopSync.ts).
watch(open, (shown) => {
    if (shown) {
        picked.value = undefined;
        typed.value = false;
    }
});
</script>

<template>
    <Modal v-model:open="open" :header="canOperate ? t(`sandbox.syncFolder.title`) : t(`sandbox.syncFolder.portsTitle`)">
        <p v-if="available === undefined && statusError !== undefined" class="text-sm text-danger">
            {{ t(`sandbox.syncFolder.couldntCheck`, { reason: statusError }) }}
        </p>
        <div v-else class="flex flex-col gap-5">
            <div class="flex flex-col gap-1.5">
                <span class="text-xs text-muted">{{ t(`sandbox.syncFolder.computer`) }}</span>
                <Picker v-model="target" :options="targets" :aria-label="t(`sandbox.syncFolder.computer`)" class="w-full justify-between" />
            </div>

            <div v-if="canOperate" class="flex flex-col gap-1.5">
                <SegmentedControl v-model="mode" :options="modes" class="self-start" :aria-label="t(`sandbox.syncFolder.what`)" />
                <p v-if="mode === `mirror`" class="text-xs text-subtle">{{ t(`sandbox.syncFolder.portsMean`) }}</p>
            </div>
            <p v-else class="text-xs text-subtle">{{ t(`sandbox.syncFolder.portsMean`) }}</p>

            <div v-if="picksFolder" class="flex flex-col gap-1.5">
                <label class="text-xs text-muted" for="sync-folder">{{ t(`sandbox.syncFolder.folder`) }}</label>
                <input id="sync-folder" v-model="folder" spellcheck="false" :class="ui.input({}, `w-full font-mono`)" @input="typed = true" />
            </div>

            <!-- Names the computer that stops, since starting here is what stops it. -->
            <Notice v-if="takeover && holder && !done" tone="warning">{{ t(`sandbox.syncFolder.takesOver`, { device: holder.label }) }}</Notice>

            <RunCommand
                v-if="shownCommand !== undefined"
                :command="shownCommand"
                source-switch
                :expires-at="pairExpiresAt"
                :renewing="minting"
                @renew="void sync.enable(pairMode ?? mode)"
            />
            <Notice v-if="failure" :of="failure" />
            <Notice v-else-if="done" tone="success">{{ done }}</Notice>
        </div>

        <template #footer>
            <Button v-if="done || shownCommand !== undefined" tier="boring" :label="t(`ui.action.close`)" @click="open = false" />
            <template v-else>
                <Button tier="quiet" :label="pressing ? t(`ui.action.close`) : t(`ui.action.cancel`)" @click="open = false" />
                <Button tier="accent" :label="verb" :loading="pressing" :disabled="!ready || available !== true" @click="void press()" />
            </template>
        </template>
    </Modal>
</template>
