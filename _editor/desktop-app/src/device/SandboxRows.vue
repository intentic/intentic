<script setup lang="ts">
import { Button, DeviceDetail, DeviceRunLog, type DeviceSandboxGroup, Notice, SandboxResourcesDialog, SandboxVerbs } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { openable, openSandbox, workedOnIds } from "./face";
import { useDevice } from "./useDevice";

// THE SANDBOXES ON THIS COMPUTER, as the workspace's page lists them: one card per sandbox with its folder, ports, image and
// version, and one quiet ⋯ holding its verbs, done here through this computer's own ic. On This device (DeviceView.vue), and
// on Intentic OS in System settings (../systemSettings/SandboxesPane.vue).

const emit = defineEmits<{ opened: [] }>();
const t = useT();
const {
    status,
    sandboxRows,
    groups,
    busy,
    act,
    busyVerb,
    logOpen,
    paneLines,
    rowFailure,
    resizing,
    applyResources,
    saveResources,
    cancelResources,
    engine,
    running,
    activeRun,
    pending,
} = useDevice();

// The rows a verb, or the page's setup card, is working on: their status glyphs spin (face.ts `workedOnIds`).
const busyIds = computed(() => workedOnIds(groups.value, busy.value?.slug, activeRun.value === `setup` ? pending.value : undefined));

const open = async (group: DeviceSandboxGroup): Promise<void> => {
    await openSandbox(group);
    emit(`opened`);
};
</script>

<template>
    <DeviceDetail :pairings="status?.sync.pairings" :ports="status?.sync.ports" :sandboxes="sandboxRows" :busy="busyIds">
        <!-- No `busy`: the row's status glyph already spins (DeviceDetail `busy`). -->
        <template #actions="{ group }">
            <Button v-if="openable(group)" size="small" tier="boring" :label="t(`desktop.device.open`)" @click="void open(group)" />
            <SandboxVerbs
                v-if="group.sandbox"
                :compact="group.sandbox.running"
                :running="group.sandbox.running"
                :disabled="running || busy !== undefined"
                :logs-open="logOpen(group)"
                @act="(verb) => act(group, verb)"
            />
        </template>
        <!-- The machine's own output, while a row works and for as long as its log tail stays open. -->
        <template #footer="{ group }">
            <DeviceRunLog
                v-if="busyVerb(group) || logOpen(group)"
                :lines="paneLines(group)"
                :running="busyVerb(group) !== undefined"
                :empty="t(`desktop.app.startingOnDevice`)"
                :note="t(`desktop.app.runningOnDeviceKeeps`)"
            />
            <Notice v-if="rowFailure && rowFailure.slug === group.sandbox?.slug" tone="danger" class="text-2xs">
                {{ rowFailure.message }}
            </Notice>
        </template>
    </DeviceDetail>
    <!-- The sandbox's shape as ic reports it (running and saved for the next restart) and this engine's size for the form's rails. -->
    <SandboxResourcesDialog
        :open="resizing !== undefined"
        :name="resizing?.title ?? ``"
        :current="resizing?.sandbox?.resources"
        :engine="engine"
        can-save
        @cancel="cancelResources"
        @apply="applyResources"
        @save="saveResources"
    />
</template>
