<!-- One environment of a computer, as remote access sees it (remoteOffers.ts): its screen and a terminal there, each a
     press away or, when not, the one sentence saying why, and the shells already running there, to open or close. -->
<script setup lang="ts">
import { BrandMark, Button, ConfirmDialog, Icon, Row, ui, useDevice } from "@intentic/ui";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { DeviceRow } from "../../../../models/sandbox/devices/deviceRows";
import type { RemoteTerminalInfo } from "../../../../models/sandbox/devices/remote/remoteApi";
import { environmentName } from "../../../../models/sandbox/devices/remote/remoteOffers";
import { FACT_LABEL, FACT_ROW } from "../map/panel";
import { useRemoteSide } from "./useRemoteSide";

const {
    row,
    machineKey,
    machineName,
    underSide = false,
} = defineProps<{
    row: DeviceRow;
    machineKey: string;
    machineName: string;
    /** Drawn in the side's own panel (a computer's page, its side open): one of its facts, not a row naming the side again. */
    underSide?: boolean;
}>();

const t = useT();
const { mobile } = useDevice();
const { side, mark, title, note, failure, opening, openTerminal, openScreen, attach, close: closeTerminal } = useRemoteSide(
    () => row,
    () => ({ key: machineKey, name: machineName }),
);

// Closing a shell ends whatever runs in it, over there: asked first.
const closing = ref<RemoteTerminalInfo | undefined>();
const close = async (): Promise<void> => {
    const terminal = closing.value;
    closing.value = undefined;
    if (terminal !== undefined) {
        await closeTerminal(terminal);
    }
};
// Where it runs only when that is not this side itself, which the row above already names.
const terminalLine = (terminal: RemoteTerminalInfo): string =>
    [
        ...(terminal.environment === side.value?.environment ? [] : [environmentName(terminal.environment, title.value)]),
        t(`sandbox.deviceRemote.started`, { when: timeAgo(terminal.createdAt) }),
        ...(terminal.viewers > 0 ? [t(`sandbox.deviceRemote.viewers`, { count: terminal.viewers }, terminal.viewers)] : []),
    ].join(` · `);
// The two presses, which a phone's row draws as glyphs so they stand beside the side's name.
const presses = computed(() => [
    ...(side.value?.screen === undefined
        ? []
        : [{ key: `screen`, icon: `screen` as const, label: t(`sandbox.deviceRemote.screen`), ready: side.value.screen.ready, busy: false, run: openScreen }]),
    { key: `terminal`, icon: `terminal` as const, label: t(`sandbox.deviceRemote.terminal`), ready: side.value?.terminal.ready === true, busy: opening.value, run: openTerminal },
]);
</script>

<template>
    <template v-if="side">
        <!-- In the side's own panel it is one of that panel's facts: a label, the two presses, and the shells under them. -->
        <div v-if="underSide" :class="FACT_ROW">
            <span :class="FACT_LABEL">{{ t(`sandbox.machineMap.remote`) }}</span>
            <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                <div class="flex flex-wrap items-center gap-1">
                    <Button v-if="side.screen" size="small" tier="boring" :label="t(`sandbox.deviceRemote.screen`)" :disabled="!side.screen.ready" @click="openScreen">
                        <template #icon><Icon name="screen" /></template>
                    </Button>
                    <Button
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.deviceRemote.terminal`)"
                        :disabled="!side.terminal.ready"
                        :loading="opening"
                        @click="openTerminal"
                    >
                        <template #icon><Icon name="terminal" /></template>
                    </Button>
                </div>
                <p v-if="note" class="text-2xs text-muted">{{ note }}</p>
                <p v-if="failure" class="text-xs text-danger">{{ failure }}</p>
                <div v-for="terminal in side.terminals" :key="terminal.session" class="flex min-w-0 items-center gap-2">
                    <span class="shrink-0 font-mono text-2xs text-content">{{ terminal.title }}</span>
                    <span class="min-w-0 flex-1 truncate text-2xs text-muted">{{ terminalLine(terminal) }}</span>
                    <Button size="small" tier="quiet" :label="t(`sandbox.deviceRemote.attach`)" @click="attach(terminal)" />
                    <Button size="small" tier="quiet" tone="danger" :label="t(`sandbox.deviceRemote.close`)" @click="closing = terminal" />
                </div>
            </div>
        </div>
        <Row v-else :description="note" indent>
            <template #lead="{ mark: size }">
                <BrandMark :size="size" :name="title" :icon="mark.icon" :tint="mark.tint" :plain="true" :idle="side.blocked !== undefined" />
            </template>
            <template #title>{{ title }}</template>
            <template #control>
                <div class="flex shrink-0 items-center" :class="mobile ? `gap-2` : `gap-1`">
                    <template v-for="press in presses" :key="press.key">
                        <button
                            v-if="mobile"
                            type="button"
                            :class="ui.iconButton({ size: `xl` })"
                            :aria-label="`${press.label} · ${title}`"
                            :disabled="!press.ready || press.busy"
                            @click="press.run()"
                        >
                            <Icon :name="press.busy ? `spinner` : press.icon" :spin="press.busy" class="text-lg" />
                        </button>
                        <Button v-else size="small" tier="boring" :label="press.label" :disabled="!press.ready" :loading="press.busy" @click="press.run()">
                            <template #icon><Icon :name="press.icon" /></template>
                        </Button>
                    </template>
                </div>
            </template>
            <!-- Under the name it belongs to: why a terminal did not open, and the shells already running here, from this
                 browser or any other, each a press from a tab. -->
            <template v-if="failure || side.terminals.length > 0" #below>
                <p v-if="failure" class="text-xs text-danger">{{ failure }}</p>
                <div v-for="terminal in side.terminals" :key="terminal.session" class="flex min-w-0 items-center gap-2">
                    <!-- On a phone the line itself opens the shell, with its Close at the end. -->
                    <template v-if="mobile">
                        <button type="button" class="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left" @click="attach(terminal)">
                            <span class="min-w-0 truncate font-mono text-xs text-content">{{ terminal.title }}</span>
                            <span class="shrink-0 text-2xs text-subtle">{{ timeAgo(terminal.createdAt) }}</span>
                        </button>
                        <button
                            type="button"
                            :class="ui.iconButton({ size: `xl` })"
                            :aria-label="`${t(`sandbox.deviceRemote.close`)} · ${terminal.title}`"
                            @click="closing = terminal"
                        >
                            <Icon name="times" class="text-sm" />
                        </button>
                    </template>
                    <template v-else>
                        <span class="shrink-0 font-mono text-xs text-content">{{ terminal.title }}</span>
                        <span class="min-w-0 flex-1 truncate text-xs text-muted">{{ terminalLine(terminal) }}</span>
                        <Button size="small" tier="quiet" :label="t(`sandbox.deviceRemote.attach`)" @click="attach(terminal)" />
                        <Button size="small" tier="quiet" tone="danger" :label="t(`sandbox.deviceRemote.close`)" @click="closing = terminal" />
                    </template>
                </div>
            </template>
        </Row>
        <ConfirmDialog
            :open="closing !== undefined"
            :header="t(`sandbox.deviceRemote.closeHeader`)"
            :description="t(`sandbox.deviceRemote.closeBody`, { name: machineName })"
            :confirm-label="t(`sandbox.deviceRemote.closeConfirm`)"
            @cancel="closing = undefined"
            @confirm="void close()"
        />
    </template>
</template>
