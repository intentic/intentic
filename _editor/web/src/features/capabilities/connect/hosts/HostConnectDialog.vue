<script setup lang="ts">
import { userDistrosOf } from "@intentic/sandbox-contract/schemas/hosts";
import { Button, DisclosureRow, type NoticeModel, Notice, RowGroup, SegmentedControl, noticeFrom } from "@intentic/ui";
import { computed, ref, watch } from "vue";
import { useDevices } from "../../../../models/sandbox/devices/useDevices";
import { HOST_DOOR, pairWhileOpen, usePeerConnect } from "../../../../models/sandbox/devices/usePeerConnect";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { bashCommand, oneLiner, oneLinerHost, psCommand } from "../../../../app/environments/scriptCommand";
import { openDesktopLink } from "../../../../app/environments/desktop";
import { desktopDevicePairLink, desktopPairsDevices } from "../../../../app/environments/pairing/desktopPairing";
import InstallStickForm from "../../../../components/InstallStickForm.vue";
import { saveKeyFile, type StickOptions } from "../../../../components/installStick";
import RunCommand from "../../../../components/RunCommand.vue";
import { cleanName } from "../../../../models/capabilities/form";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { useT } from "@intentic/ui/i18n";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import PairingFrame from "../PairingFrame.vue";

// Connect-this-device dialog for a host-kind capability: a tab can't install anything on another machine, so this
// hands over a command instead. States the command and the exact permissions the machine will enforce. Flips to a
// live confirmation once the machine connects, no refresh needed. A Linux device that is a WSL distro of a Windows
// PC already connected can take its command from PowerShell, where a reader on that PC is sitting.
//
// A machine still wearing its tile's name (`unnamed`) is offered its own hostname the moment it connects: the id is
// the agent's handle (tool prefix, skill file), a hostname is what the owner would have typed, and nothing has used
// the name yet, so the rename is a migration with nothing to migrate.

const t = useT();

const props = defineProps<{
    visible: boolean;
    id: string;
    platform: string;
    permissions: string;
    unnamed?: boolean;
    /** Drawn under the machine's own row rather than as a dialog (PairingFrame). */
    inline?: boolean;
    /** Opened again under the name this panel just gave the machine, which is reconnecting under it: nothing to mint. */
    renamed?: boolean;
}>();
const emit = defineEmits<{ (event: "update:visible", value: boolean): void; (event: "connected"): void; (event: "renamed", to: string): void }>();

const peers = usePeerConnect(HOST_DOOR);
const { peerFor, pairToken, pairCode, pairExpiresAt, minting, error, rosterNotice, connect } = peers;
const { daemonUrl } = useSandbox();

// The distros every connected Windows PC lists, read off the fleet already held (no poll): the Linux one-liner can
// be run inside one from PowerShell, so a reader on that PC never has to open the distro's own terminal first.
const { devices } = useDevices({ poll: false });
const distros = computed(() => (props.platform === `linux` ? [...new Set(devices.value.flatMap((device) => userDistrosOf(device.facts)))] : []));
type Via = `terminal` | `powershell`;
const VIA_OPTIONS = computed((): { label: string; value: Via; title: string }[] => [
    {
        label: t(`capabilities.hostConnectDialog.terminalInDistro`),
        value: `terminal`,
        title: t(`capabilities.hostConnectDialog.runInsideLinuxEnvironment`),
    },
    { label: t(`capabilities.hostConnectDialog.powershell`), value: `powershell`, title: t(`capabilities.hostConnectDialog.runWindowsInsideDistro`) },
]);
const via = ref<Via>(`terminal`);
const distro = ref(``);
// A device named for a distro (`<pc>-wsl-<distro>`, the name the machine page connects it under) opens on the
// PowerShell form for that distro; any other Linux device opens on its own terminal.
watch(
    [() => props.visible, distros],
    ([visible, listed]) => {
        if (!visible) {
            return;
        }
        const named = listed.find((candidate) => props.id.toLowerCase().endsWith(`-wsl-${candidate.toLowerCase()}`));
        via.value = named === undefined ? `terminal` : `powershell`;
        distro.value = named ?? listed[0] ?? ``;
    },
    { immediate: true },
);
const distroOptions = computed(() =>
    distros.value.map((name) => ({ label: name, value: name, title: t(`capabilities.hostConnectDialog.runInside`, { name }) })),
);

const host = computed(() => peerFor(props.id));
const online = computed(() => host.value?.online === true);

// What the machine calls itself, in the shape the Devices board folds two doors of one PC on: `<hostname>` for a
// native install, `<hostname>-wsl-<distro>` for a distro. Absent until the machine has said, or when it says the name
// it already has.
const hostnameSuggestion = computed<string | undefined>(() => {
    const facts = host.value?.facts;
    if (props.unnamed !== true || facts?.hostname === undefined) {
        return undefined;
    }
    const suggested = cleanName(facts.wsl === undefined ? facts.hostname : `${facts.hostname}-wsl-${facts.wsl.distro}`).toLowerCase();
    return suggested === `` || suggested === props.id.toLowerCase() ? undefined : suggested;
});
// The name taken, held here so the panel stays on "named" while the machine drops and re-dials under it.
const renamedTo = ref<string>();
const renaming = ref(false);
const renameError = ref<NoticeModel>();
const takeHostname = async (): Promise<void> => {
    const to = hostnameSuggestion.value;
    if (to === undefined || renaming.value) {
        return;
    }
    renaming.value = true;
    renameError.value = undefined;
    try {
        await useCapabilities().rename.mutateAsync({ id: props.id, to });
    } catch (caught) {
        renameError.value = noticeFrom(caught, t(`capabilities.hostConnectDialog.couldNotRename`));
        return;
    } finally {
        renaming.value = false;
    }
    renamedTo.value = to;
    emit(`renamed`, to);
};
// The Linux one-liner as PowerShell hands it to a distro: one double-quoted argument for `sh -c`, which wsl.exe
// passes through verbatim under `--exec`. The line carries no `$` or backtick, so PowerShell leaves it alone.
const fromPowerShell = computed(() => props.platform === `linux` && via.value === `powershell` && distro.value !== ``);
// The `device/<host>/<code>` one-liner, carrying the single-use code the daemon minted beside the token. A sandbox no
// one-liner can reach (localhost, in local dev) or a daemon that mints no code keeps the token in environment variables.
const commandOs = computed(() => (props.platform === `windows` || fromPowerShell.value ? `windows` : `unix`));
const command = computed(() => {
    const url = daemonUrl.value ?? ``;
    if (url === `` || pairToken.value === undefined) {
        return ``;
    }
    const address = oneLinerHost(url);
    const code = pairCode.value;
    if (address !== undefined && code !== undefined) {
        const line = oneLiner(`device`, [address, code], props.platform === `windows` ? `windows` : `unix`);
        return fromPowerShell.value ? `wsl -d ${distro.value} --exec sh -c "${line}"` : line;
    }
    if (props.platform === `windows`) {
        return psCommand(`devicePs1`, `$env:SANDBOX_URL='${url}'; $env:PAIR_TOKEN='${pairToken.value}'; `);
    }
    const bash = bashCommand(`deviceSh`, `env SANDBOX_URL='${url}' PAIR_TOKEN='${pairToken.value}' `, ``);
    return fromPowerShell.value ? `wsl -d ${distro.value} --exec sh -c "${bash}"` : bash;
});
// INSIDE THE DESKTOP APP, ON A COMPUTER OF THE DEVICE'S OWN KIND, the app runs this very pairing itself
// (`intentic://device-pair`), so the reader whose computer's connection dropped presses once instead of copying a line
// into PowerShell; the command stays below for a reader at another machine. (2026-11-20: a reader in the app on her own
// Windows PC pressed Reconnect on its card six times in one evening and met only the command each time.) A WSL
// distro's line run from PowerShell is left to the command: the app pairs the side it runs on.
const appOnWindows = (): boolean => /windows/i.test(navigator.userAgent);
const pairsHere = computed(
    () => desktopPairsDevices() && !fromPowerShell.value && (props.platform === `windows`) === appOnWindows() && pairToken.value !== undefined,
);
// Pressed for this pairing; a fresh one (the dialog reopened, Renew) offers the press again.
const pairedHereWith = ref<string>();
const pairingHere = computed(() => pairedHereWith.value !== undefined && pairedHereWith.value === pairToken.value);
const pairHere = (): void => {
    const url = daemonUrl.value ?? ``;
    const token = pairToken.value;
    if (url === `` || token === undefined) {
        return;
    }
    pairedHereWith.value = token;
    openDesktopLink(desktopDevicePairLink(url, token));
};
// AN INTENTIC OS COMPUTER CONNECTS BY ITSELF from a file on the stick it is installed from, after every install. Each file
// saved replaces the key in the last one, so it is asked for and never minted by opening the panel.
const stickOpen = ref(false);
const keyFile = ref<`saving` | `saved`>();
const keyFileError = ref<NoticeModel>();
const saveStick = async ({ several, extras }: StickOptions): Promise<void> => {
    keyFile.value = `saving`;
    keyFileError.value = undefined;
    try {
        const kept = await sandboxRpc.peers.keepHost({ query: { id: props.id, ...(several ? { several: `true` } : {}) } });
        saveKeyFile(`intentic-enroll.json`, kept, extras);
        keyFile.value = `saved`;
    } catch (caught) {
        keyFile.value = undefined;
        keyFileError.value = noticeFrom(caught, t(`capabilities.installStick.couldNotSave`));
    }
};
const shell = computed(() => (props.platform === `windows` || fromPowerShell.value ? `PowerShell` : t(`capabilities.hostConnectDialog.aTerminal`)));

pairWhileOpen(props, peers, {
    // Tells the page, so the capability's status refreshes behind the dialog.
    connected: () => emit(`connected`),
    opened: async (mint) => {
        if (props.renamed === true) {
            renamedTo.value = props.id;
            return;
        }
        renamedTo.value = undefined;
        renameError.value = undefined;
        stickOpen.value = false;
        keyFile.value = undefined;
        keyFileError.value = undefined;
        await mint();
    },
});
</script>

<template>
    <PairingFrame :open="visible" :inline="inline" :header="t(`capabilities.words.connect`, { id })" @update:open="emit(`update:visible`, $event)">
        <template #description>
            <i18n-t keypath="capabilities.hostConnectDialog.runThisOn" tag="span" scope="global">
                <template #id><b>{{ id }}</b></template>
                <template #shell>{{ shell }}</template>
            </i18n-t>
        </template>
        <div class="flex flex-col gap-4">
            <!-- Said beside whatever the pairing shows, not as a link in its chain: placed inside it, it cut the chain in two, and
                 "preparing" showed under a refusal and the command under "connected". -->
            <Notice v-if="rosterNotice" tone="warning">{{ rosterNotice }}</Notice>
            <!-- Renamed stays up through the reconnect it causes: the old id goes offline for a moment, which is not a failed pairing. -->
            <Notice v-if="renamedTo !== undefined" tone="success">
                {{ t(`capabilities.hostConnectDialog.named`) }} <b>{{ renamedTo }}</b
                >{{ t(`capabilities.hostConnectDialog.reconnectsUnderThatName`) }}
            </Notice>

            <template v-else-if="online">
                <Notice tone="success">
                    <b>{{ id }}</b> {{ t(`capabilities.hostConnectDialog.connectedAgentWorkOn`) }}
                </Notice>
                <!-- Offered, not applied: the name is what the agent calls the machine, so the owner says which. -->
                <div v-if="hostnameSuggestion !== undefined" class="flex flex-col gap-2">
                    <Notice v-if="renameError" :of="renameError" />
                    <p>
                        {{ t(`capabilities.hostConnectDialog.callsItself`) }} <b class="font-mono">{{ hostnameSuggestion }}</b
                        >{{ t(`capabilities.hostConnectDialog.nameItThatToo`) }}
                    </p>
                    <div class="flex flex-wrap items-center gap-2">
                        <Button
                            tier="boring"
                            :label="t(`capabilities.hostConnectDialog.nameIt`, { name: hostnameSuggestion })"
                            size="small"
                            :loading="renaming"
                            @click="takeHostname"
                        />
                        <span class="text-2xs text-subtle">{{ t(`capabilities.hostConnectDialog.orKeep`, { id }) }}</span>
                    </div>
                </div>
            </template>

            <Notice v-else-if="error" tone="danger">{{ error }}</Notice>

            <div v-else-if="minting || pairToken === undefined" class="text-muted">
                {{ t(`capabilities.words.preparingOneTimeConnection`) }}
            </div>

            <template v-else>
                <!-- Above the command, because they rewrite it: where to run it on a PC that has both, then the script source. -->
                <div v-if="distros.length > 0" class="flex flex-wrap items-center gap-2 text-2xs text-muted">
                    <span>{{ t(`capabilities.hostConnectDialog.run`) }}</span>
                    <SegmentedControl v-model="via" :options="VIA_OPTIONS" size="xs" />
                    <template v-if="via === `powershell` && distroOptions.length > 1">
                        <span>{{ t(`capabilities.hostConnectDialog.inside`) }}</span>
                        <SegmentedControl v-model="distro" :options="distroOptions" size="xs" />
                    </template>
                </div>
                <div v-if="pairsHere" class="flex flex-wrap items-center gap-2">
                    <Button
                        tier="accent"
                        size="small"
                        :label="t(`capabilities.hostConnectDialog.connectThisComputer`)"
                        :loading="pairingHere"
                        @click="pairHere"
                    >
                        <template #icon><Icon name="desktop" /></template>
                    </Button>
                    <span class="text-xs text-subtle">{{
                        pairingHere ? t(`capabilities.hostConnectDialog.connectingThisComputer`) : t(`capabilities.hostConnectDialog.connectThisComputerNote`)
                    }}</span>
                </div>
                <RunCommand
                    :command="command"
                    :os="commandOs"
                    source-switch
                    :expires-at="pairExpiresAt"
                    :renewing="minting"
                    @renew="void connect(id)"
                />
                <p class="text-2xs text-subtle">
                    {{ t(`capabilities.hostConnectDialog.codeInCommandWorks`) }}
                </p>
            </template>

            <RowGroup v-if="platform === `linux`">
                <DisclosureRow v-model:open="stickOpen" body="drawer" icon="key" :title="t(`capabilities.installStick.title`)">
                    <template #below>
                        <Notice v-if="keyFileError" class="mb-3" :of="keyFileError" />
                        <InstallStickForm
                            several-offered
                            own-offered
                            :saving="keyFile === `saving`"
                            :note="keyFile === `saved` ? t(`capabilities.installStick.savedReplaced`) : t(`capabilities.installStick.note`)"
                            @save="saveStick"
                        />
                    </template>
                </DisclosureRow>
            </RowGroup>

            <!-- What connecting grants, as the dialog's closing footnote: on its own ground, not boxed as a second card. -->
            <p class="text-2xs text-muted">
                {{ t(`capabilities.words.onceConnectedAgentMay`) }} <b>{{ permissions }}</b
                >{{ t(`capabilities.hostConnectDialog.nothingElseThoseSwitches`) }}
            </p>
        </div>

        <template #footer>
            <Button
                :label="online || renamedTo !== undefined ? t(`ui.action.done`) : t(`ui.action.close`)"
                :tier="online || renamedTo !== undefined ? `accent` : `quiet`"
                :size="inline ? `small` : undefined"
                @click="emit(`update:visible`, false)"
            />
        </template>
    </PairingFrame>
</template>
