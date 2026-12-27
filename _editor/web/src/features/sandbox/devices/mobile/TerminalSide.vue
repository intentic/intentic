<!-- One side of a computer in the terminal sheet: the shells already running there, each a press away, then a new one. A side
     that cannot open one says why in the sandbox's own sentence. -->
<script setup lang="ts">
import { BrandMark, formatAge, Icon, Row } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { DeviceRow } from "../../../../models/sandbox/devices/deviceRows";
import { useRemoteSide } from "../remote/useRemoteSide";

const { row, machineKey, machineName } = defineProps<{ row: DeviceRow; machineKey: string; machineName: string }>();

const t = useT();
const { side, mark, title, note, failure, opening, openTerminal, attach } = useRemoteSide(
    () => row,
    () => ({ key: machineKey, name: machineName }),
);
</script>

<template>
    <template v-if="side">
        <button v-for="terminal in side.terminals" :key="terminal.session" type="button" class="block w-full text-left" @click="attach(terminal)">
            <Row interactive>
                <template #lead="{ mark: size }"><BrandMark :size="size" :name="title" :icon="mark.icon" :tint="mark.tint" plain /></template>
                <template #title><span class="block truncate font-mono">{{ terminal.title }}</span></template>
                <template #meta>{{ formatAge(terminal.createdAt) }}</template>
            </Row>
        </button>
        <button type="button" class="block w-full text-left" :disabled="!side.terminal.ready || opening" @click="openTerminal">
            <Row :interactive="side.terminal.ready" :description="failure ?? (side.terminal.ready ? undefined : note)">
                <template #lead="{ mark: size }">
                    <BrandMark :size="size" :name="title" :icon="mark.icon" :tint="mark.tint" plain :idle="!side.terminal.ready" />
                </template>
                <template #title><span :class="side.terminal.ready ? `` : `text-muted`">{{ t(`sandbox.mobileComputer.newTerminal`, { name: title }) }}</span></template>
                <template #meta><Icon :name="opening ? `spinner` : `plus`" :spin="opening" class="text-sm" aria-hidden="true" /></template>
            </Row>
        </button>
    </template>
</template>
