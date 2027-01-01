<script setup lang="ts">
import type { IntenticOsChannel } from "@intentic/sandbox-contract/schemas/intentic-os";
import { Button, DeviceRunLog, Notice, Row, RowGroup, RowNote, SegmentedControl, StatusBadge, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { openUrl } from "../desktop";
import {
    checkOsUpdate,
    dismissOsRun,
    downloadOsUpdate,
    loadOs,
    osCheck,
    osCheckError,
    osChecking,
    osKeyError,
    osRun,
    osRunEnd,
    osRunError,
    osState,
    restartOs,
    restartToRecovery,
    rollBackOs,
    showOsLog,
    showRecoveryKey,
    switchOsChannel,
    useDockScreens,
    useGraphicsDriver,
} from "../device/intenticOs/system";
import {
    canRollBack,
    canSwitchChannel,
    channelOf,
    CHANNELS,
    checkSaidOf,
    dockOf,
    endSaidOf,
    failedUpdateOf,
    graphicsOf,
    healthOf,
    isolationOf,
    nextChannelOf,
    undrivenOf,
    waitingOf,
    waitingVersionOf,
} from "../device/intenticOs/systemCard";
import { ownTerminal, ownTerminalSet, systemSettingsLeads } from "../osSettings";
import BrowserBackup from "./BrowserBackup.vue";
import PcCheck from "./PcCheck.vue";
import SshAccess from "./SshAccess.vue";

// THE SYSTEM: the version this computer runs, its boot's health, and one step with it (look for an update, download the
// one found, restart into the one that waits), whichever comes next. While a change runs, its lines; after, how it ended.
// Under it an older NVIDIA card with the driver it has, a DisplayLink dock with the program its screens take, and what is in
// the computer and has no driver that works, then the quieter choices: which versions this computer
// gets, the one before, how sandboxes are kept apart, and a terminal on the computer itself, off until the owner turns it
// on, as is signing in from another computer; then the hardware check and the browser's backup. Last, what helps on the day it will not start: the disk's recovery key, and the menu that
// repairs it.

const t = useT();

const status = computed(() => osState.value);
const running = computed(() => osRun.value !== undefined);
const health = computed(() => (status.value === undefined ? undefined : healthOf(status.value)));
const waiting = computed(() => (status.value === undefined ? undefined : waitingOf(status.value)));
/** The boot's health beside the version, but where a healthy one would only stand beside the restart it waits for. */
const healthShown = computed(() => !running.value && (waiting.value === undefined || health.value?.verdict !== `healthy`));
const checkSaid = computed(() => (status.value === undefined ? undefined : checkSaidOf(osCheck.value, status.value)));
const endSaid = computed(() => endSaidOf(osRunEnd.value));

// An edition or channel a newer image names is shown as ic says it rather than as a missing message.
const editionName = computed(() => {
    const edition = status.value?.edition;
    return edition === `desktop` || edition === `server` ? t(`desktop.os.edition.${edition}`) : edition;
});
const channelName = (value: string): string => {
    const channel = channelOf(value);
    return channel === undefined ? value : t(`desktop.os.channelName.${channel}`);
};

/** What the first row says under the version: what waits, what a check found, that nothing is newer, else the edition. */
const standing = computed(() => {
    const version = status.value === undefined ? undefined : waitingVersionOf(status.value);
    if (waiting.value === `rollback`) {
        return version === undefined ? t(`desktop.os.waiting.rollback`) : t(`desktop.os.waiting.rollbackTo`, { version });
    }
    if (waiting.value === `update`) {
        return version === undefined ? t(`desktop.os.waiting.update`) : t(`desktop.os.waiting.updateTo`, { version });
    }
    if (checkSaid.value?.kind === `available`) {
        return checkSaid.value.version === undefined
            ? t(`desktop.os.available`)
            : t(`desktop.os.availableVersion`, { version: checkSaid.value.version });
    }
    return checkSaid.value?.kind === `current` ? t(`desktop.os.upToDate`) : editionName.value;
});

const runningLabel = computed(() => {
    const run = osRun.value;
    if (run === undefined) {
        return ``;
    }
    if (run.verb === `channel`) {
        return run.channel === undefined ? t(`desktop.os.running.channel`) : t(`desktop.os.running.channelTo`, { channel: channelName(run.channel) });
    }
    if (run.verb === `update` || run.verb === `rollback`) {
        return t(`desktop.os.running.${run.verb}${run.apply ? `Apply` : ``}`);
    }
    return t(`desktop.os.running.${run.verb}`);
});

const failedSentence = (version: string | undefined): string =>
    version === undefined ? t(`desktop.os.updateFailed`) : t(`desktop.os.updateFailedVersion`, { version });
/** The version that failed its checks here and was gone back from: as the boot says it, else as a check just did. */
const failedUpdate = computed(() => {
    const failed = status.value === undefined ? undefined : failedUpdateOf(status.value);
    return failed ?? (checkSaid.value?.kind === `failed` ? { version: checkSaid.value.version } : undefined);
});

/* THE CHANNEL: the one the next boot runs, and the other at the reader's word. */
const nextChannel = computed(() => (status.value === undefined ? `` : nextChannelOf(status.value)));
const channelOptions = computed(() => CHANNELS.map((value) => ({ value, label: channelName(value) })));
const channelPending = computed(() => {
    const now = status.value?.channel;
    return now === undefined || nextChannel.value === now
        ? undefined
        : t(`desktop.os.channelNext`, { channel: channelName(nextChannel.value), current: channelName(now) });
});
const pickChannel = (value: string): void => {
    const channel = channelOf(value);
    if (channel !== undefined && channel !== nextChannel.value) {
        void switchOsChannel(channel);
    }
};

const undriven = computed(() => (status.value === undefined ? [] : undrivenOf(status.value)));
const graphics = computed(() => (status.value === undefined ? undefined : graphicsOf(status.value)));
/** The older NVIDIA card's one step. */
const stepGraphics = (): void => {
    const step = graphics.value?.step;
    if (step !== undefined) {
        void (step === `restart` ? restartOs() : useGraphicsDriver(step));
    }
};

/* A DISPLAYLINK DOCK: its screens take a program of Synaptics', which comes once its agreement was accepted here. */
const dock = computed(() => (status.value === undefined ? undefined : dockOf(status.value)));
// allow(product-polling): from the press to the picture it is a few seconds and nobody says when it is there; read only while the row says that it is on its way
let looking: ReturnType<typeof setTimeout> | undefined;
watch(
    () => (dock.value?.onItsWay === true ? status.value : undefined),
    (now) => {
        clearTimeout(looking);
        if (now !== undefined) {
            looking = setTimeout(() => void loadOs(), 2000);
        }
    },
    { immediate: true },
);
onUnmounted(() => clearTimeout(looking));
const isolation = computed(() => (status.value === undefined ? undefined : isolationOf(status.value)));

/* THE TERMINAL ON THIS COMPUTER, outside every sandbox: none until the app has said whether it is on. */
const terminal = ref<boolean>();
const readTerminal = async (): Promise<void> => {
    terminal.value = await ownTerminal();
};
const turnTerminal = async (on: boolean): Promise<void> => {
    await ownTerminalSet(on);
    await readTerminal();
};
onMounted(() => void readTerminal());
</script>

<template>
    <div v-if="status" class="flex flex-col gap-6" :aria-busy="running">
        <!-- How the last change ended. One that did what it said needs no words: the rows below show it. -->
        <Notice v-if="endSaid === `restarting` || endSaid === `shuttingDown`" tone="info" icon="refresh" class="text-xs">
            {{ endSaid === `restarting` ? t(`desktop.os.restarting`) : t(`desktop.os.running.shutdown`) }}
        </Notice>
        <Notice
            v-else-if="endSaid === `busy` || endSaid === `notOs`"
            tone="warning"
            class="text-xs"
            :dismiss-label="t(`ui.action.dismiss`)"
            @dismiss="dismissOsRun"
        >
            {{ endSaid === `busy` ? t(`desktop.os.busy`) : t(`desktop.os.notOs`) }}
        </Notice>
        <Notice v-else-if="osRunEnd && endSaid" tone="danger" class="text-xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="dismissOsRun">
            <span class="block font-medium">{{ t(`desktop.os.didntFinish.${osRunEnd.verb}`) }}</span>
            <span v-if="osRunEnd.reason" class="mt-0.5 block font-mono text-2xs break-words">{{ osRunEnd.reason }}</span>
            <span v-if="endSaid === `timedOut`" class="mt-1 block">{{ t(`desktop.os.timedOut`) }}</span>
            <button v-if="osRunEnd.log" type="button" :class="ui.textButton({ tone: `quiet` }, `mt-1`)" @click="showOsLog(osRunEnd.log)">
                {{ t(`desktop.os.showLog`) }}
            </button>
        </Notice>
        <Notice v-else-if="osRunError" tone="danger" class="text-xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="dismissOsRun">
            <span class="block font-medium">{{ t(`desktop.os.didntStart`) }}</span>
            <span class="mt-0.5 block font-mono text-2xs break-words">{{ osRunError }}</span>
        </Notice>

        <RowGroup>
            <!-- THE VERSION, and the one step there is to take with it. -->
            <Row
                :icon="running ? `spinner` : waiting === undefined ? `linux` : waiting === `rollback` ? `undo` : `arrow-circle-up`"
                :spin="running"
                :tone="running || waiting !== undefined ? `info` : undefined"
                :title="t(`desktop.os.version`, { version: status.version })"
                :description="running ? runningLabel : standing"
            >
                <template #control>
                    <StatusBadge v-if="health && healthShown" size="xs" :variant="health.tone" :label="t(`desktop.os.health.${health.verdict}`)" />
                    <template v-if="!running">
                        <Button
                            v-if="waiting !== undefined"
                            size="small"
                            tier="accent"
                            :label="t(`desktop.os.confirm.restart`)"
                            @click="() => void restartOs()"
                        />
                        <Button
                            v-else-if="checkSaid?.kind === `available`"
                            size="small"
                            tier="accent"
                            :label="t(`desktop.os.download`)"
                            @click="downloadOsUpdate"
                        />
                        <Button
                            v-else
                            size="small"
                            tier="boring"
                            :loading="osChecking"
                            :label="osChecking ? t(`desktop.os.checking`) : t(`desktop.os.checkForUpdates`)"
                            @click="checkOsUpdate"
                        />
                    </template>
                </template>
                <!-- Under way: every line ic prints, as it prints it. -->
                <template v-if="osRun && osRun.verb !== `reboot` && osRun.verb !== `recovery` && osRun.verb !== `shutdown`" #below>
                    <DeviceRunLog :lines="osRun.lines" :running="true" :note="t(`desktop.os.keepsGoing`)" />
                </template>
            </Row>
            <RowNote v-if="osCheckError" icon="exclamation-circle" tone="warning">
                <span class="block">{{ t(`desktop.os.checkFailed`) }}</span>
                <span class="block font-mono text-2xs break-words">{{ osCheckError }}</span>
            </RowNote>
            <!-- The boot's checks that failed, in ic's words: a new version whose first start fails them goes back to the one
                 before by itself. -->
            <RowNote v-if="health && health.failed.length > 0" icon="exclamation-circle" tone="danger">
                <span class="block">{{ t(`desktop.os.failedChecks`) }}</span>
                <span v-for="failed in health.failed" :key="failed" class="block text-2xs break-words">{{ failed }}</span>
            </RowNote>
            <!-- A version that failed them and was gone back from: ic never installs it again, and the next one comes as usual. -->
            <RowNote v-if="failedUpdate" icon="exclamation-circle" tone="warning">{{ failedSentence(failedUpdate.version) }}</RowNote>
        </RowGroup>

        <RowGroup v-if="graphics">
            <Row
                icon="desktop"
                :title="graphics.card || t(`desktop.os.hardware.kind.graphics`)"
                :description="t(`desktop.os.graphics.${graphics.standing}`, { size: graphics.megabytes })"
            >
                <template v-if="graphics.step" #control>
                    <Button
                        size="small"
                        tier="boring"
                        :disabled="running"
                        :label="graphics.step === `restart` ? t(`desktop.os.confirm.restart`) : t(`desktop.os.graphicsUse.${graphics.step}`)"
                        @click="stepGraphics"
                    />
                </template>
            </Row>
        </RowGroup>

        <RowGroup v-if="dock">
            <Row
                icon="desktop"
                :title="dock.dock || t(`desktop.os.docks`)"
                :description="t(`desktop.os.dock.${dock.standing}`, { size: dock.megabytes })"
            >
                <template #control>
                    <button v-if="dock.step === `accept`" type="button" :class="ui.textButton({ tone: `quiet` })" @click="openUrl(dock.terms)">
                        {{ t(`desktop.os.dockUse.terms`) }}
                    </button>
                    <Button
                        size="small"
                        :tier="dock.step === `accept` ? `accent` : `boring`"
                        :disabled="running"
                        :label="t(`desktop.os.dockUse.${dock.step}`)"
                        @click="() => void useDockScreens(dock?.step === `accept`)"
                    />
                </template>
            </Row>
        </RowGroup>

        <RowGroup v-if="undriven.length > 0" :label="t(`desktop.os.hardware.title`)">
            <Row v-for="(one, at) in undriven" :key="at" :icon="one.icon" :title="t(`desktop.os.hardware.kind.${one.kind}`)" :description="one.about">
                <template #control>
                    <StatusBadge size="xs" variant="warning" :label="one.failed ? t(`desktop.os.hardware.failed`) : t(`desktop.os.hardware.none`)" />
                </template>
            </Row>
        </RowGroup>

        <RowGroup>
            <Row :title="t(`desktop.os.channelLabel`)" :description="channelPending">
                <template #control>
                    <SegmentedControl
                        v-if="canSwitchChannel(status) && !running"
                        :options="channelOptions"
                        :model-value="nextChannel"
                        @update:model-value="pickChannel"
                    />
                    <span v-else class="text-xs text-muted">{{ channelName(nextChannel) }}</span>
                </template>
            </Row>
            <Row v-if="canRollBack(status)" :title="t(`desktop.os.previous`)" :description="status.rollback?.version ?? undefined">
                <template #control>
                    <Button size="small" tier="boring" :disabled="running" :label="t(`desktop.os.rollBack`)" @click="() => void rollBackOs()" />
                </template>
            </Row>
            <Row v-if="isolation" :title="t(`desktop.os.isolationTitle`)" :description="t(`desktop.os.isolation.${isolation.mode}`)" />
            <RowNote v-if="isolation?.vmMissing" icon="exclamation-circle" tone="warning">
                {{ isolation.mode === `vm` ? t(`desktop.os.vmMissing.vm`) : t(`desktop.os.vmMissing.auto`) }}
            </RowNote>
            <Row v-if="terminal !== undefined" :title="t(`desktop.os.settings.terminal`)" data-own-terminal>
                <template #control>
                    <Button
                        v-if="terminal"
                        size="small"
                        tier="boring"
                        :label="t(`desktop.device.open`)"
                        @click="() => void systemSettingsLeads(`terminal`)"
                    />
                    <ToggleSwitch
                        class="ui-switch-sm shrink-0"
                        :model-value="terminal"
                        :aria-label="t(`desktop.os.settings.terminal`)"
                        @update:model-value="(on: boolean) => void turnTerminal(on)"
                    />
                </template>
            </Row>
        </RowGroup>

        <SshAccess />

        <PcCheck />

        <BrowserBackup />

        <RowGroup>
            <Row
                v-if="status.keyKept !== null"
                icon="key"
                :tone="status.keyKept ? undefined : `warning`"
                :title="t(`desktop.os.recovery.key`)"
                :description="status.keyKept ? undefined : t(`desktop.os.recovery.keyNotKept`)"
            >
                <template #control>
                    <Button
                        size="small"
                        :tier="status.keyKept ? `boring` : `accent`"
                        :label="t(`desktop.os.recovery.show`)"
                        @click="() => void showRecoveryKey()"
                    />
                </template>
            </Row>
            <RowNote v-if="osKeyError" icon="exclamation-circle" tone="warning">
                <span class="block">{{ t(`desktop.os.recovery.keyFailed`) }}</span>
                <span class="block font-mono text-2xs break-words">{{ osKeyError }}</span>
            </RowNote>
            <Row icon="wrench" :title="t(`desktop.os.recovery.menu`)">
                <template #control>
                    <Button
                        size="small"
                        tier="boring"
                        :disabled="running"
                        :label="t(`desktop.os.recovery.open`)"
                        @click="() => void restartToRecovery()"
                    />
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
