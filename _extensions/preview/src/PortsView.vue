<script setup lang="ts">
import { dataOf } from "@intentic/extension-api";
import { Await, Icon, Notice, noticeOf, openForwardedPort, RowGroup, RowNote, SkeletonRows, useDevice } from "@intentic/extension-ui";
import { computed, onUnmounted, ref, watch } from "vue";
import { host } from "./host";
import PortRow from "./PortRow.vue";
import PortSheetRow from "./PortSheetRow.vue";
import { usePorts } from "./usePorts";
import { t } from "./i18n.js";

// Ports view: every listening TCP port inside the sandbox, named/attributed by the daemon and grouped by owner (your
// work above, sandbox internals muted below). Preview forwards a port to its public port-<slot> hostname, the only
// public-exposure gesture. Renders a BODY only; the hub owns the Page and header.

const { loaded, forward, listed, unforward } = usePorts();
const ports = computed(() => dataOf(loaded.value) ?? []);
const workspacePorts = computed(() => ports.value.filter((entry) => entry.kind === `workspace`));
const systemPorts = computed(() => ports.value.filter((entry) => entry.kind === `system`));

// A phone has no width for a row's verbs beside its words: there each row keeps one press and a sheet holds the rest.
const { mobile } = useDevice();
const row = computed(() => (mobile.value ? PortSheetRow : PortRow));

// A `localhost` link pressed in the phone app's conversation lands here (`?port=5173&path=/cart`), its port open and its
// page the one Preview goes to. Forwarding publishes a port, so a link only points at it, and the press is the reader's.
const named = host().route.query();
const asked = /^\d+$/.test(named[`port`] ?? ``) ? { port: Number(named[`port`]), path: named[`path`]?.startsWith(`/`) === true ? named[`path`] : `` } : undefined;
const silent = computed(() => (asked !== undefined && loaded.value.state === `ready` && !ports.value.some((entry) => entry.port === asked.port) ? asked.port : undefined));
// Taken off the address once its row has opened, so coming back to the page does not open it again.
watch(
    () => asked !== undefined && loaded.value.state === `ready` && silent.value === undefined,
    (found) => {
        if (found) {
            host().route.setQuery({ port: undefined, path: undefined });
        }
    },
    { immediate: true, flush: `post` },
);

const busy = ref<number>();
const actionError = ref<string>();
// A scan that never answered says so in its own place; up here, only one whose last answer still stands.
const notice = computed(() => actionError.value ?? (loaded.value.state === `ready` ? loaded.value.refreshError : undefined));

// Opens a tab synchronously on click, narrates the wait, navigates once the address answers. No `busy` here: the wait
// happens in the other tab, so this view's buttons stay live during DNS propagation. The phone's app holds no tab, so
// there the row whose press it was says the wait, and leaving the page ends it.
const opening = ref<number>();
let here = true;
onUnmounted(() => {
    here = false;
});
const openPreview = async (port: number): Promise<void> => {
    actionError.value = undefined;
    opening.value = port;
    await openForwardedPort({
        port,
        ...(asked?.port === port ? { path: asked.path } : {}),
        stillWanted: () => here && opening.value === port,
        forward,
        listed,
        onError: (message) => {
            actionError.value = message;
        },
    });
    if (opening.value === port) {
        opening.value = undefined;
    }
};

const stop = async (port: number): Promise<void> => {
    actionError.value = undefined;
    busy.value = port;
    try {
        await unforward(port);
    } catch (err) {
        actionError.value = err instanceof Error ? err.message : t(`common.actionFailed`);
    } finally {
        busy.value = undefined;
    }
};

const openTerminal = (session: string): void => host().terminal.open(session);
</script>

<template>
    <div class="flex flex-col gap-4">
        <Notice v-if="notice" :of="noticeOf(notice)" />
        <Notice v-else-if="silent !== undefined" tone="info">{{ t(`portsView.nothingOnPort`, { port: silent }) }}</Notice>

        <!-- An empty scan result would read as 'nothing found' with less confidence; skeleton rows stand in while loading. -->
        <Await :of="loaded" imprint="preview.ports" :label="t(`portsView.scanningListeningPorts`)">
            <template #fallback>
                <!-- The status is the group itself: a wrapper inside it stood between the rows and lost their dividers. -->
                <RowGroup :label="t(`portsView.services`)" role="status" aria-busy="true" :aria-label="t(`portsView.scanningListeningPorts`)">
                    <SkeletonRows :rows="3" description control />
                </RowGroup>
            </template>
            <!-- Spaced as the column it sits in. -->
            <div class="flex flex-col gap-4">
                <RowGroup :label="t(`portsView.services`)">
                    <RowNote v-if="workspacePorts.length === 0" variant="empty" class="flex flex-col items-center gap-2">
                        <Icon name="ports" class="text-2xl text-subtle" />
                        <span class="text-sm">{{ t(`portsView.nothingYoursListeningYet`) }}</span>
                        <span class="text-2xs text-subtle">{{ t(`portsView.startDevServerIn`) }}</span>
                    </RowNote>

                    <component
                        :is="row"
                        v-for="entry in workspacePorts"
                        :key="entry.port"
                        :entry="entry"
                        :asked="entry.port === asked?.port"
                        :opening="mobile ? opening === entry.port : undefined"
                        :busy="busy !== undefined"
                        @preview="openPreview(entry.port)"
                        @stop="stop(entry.port)"
                        @terminal="openTerminal"
                    />
                </RowGroup>

                <!-- Listed for transparency, muted since nobody previews these; forwarding stays possible, just de-emphasized. -->
                <RowGroup v-if="systemPorts.length > 0" :label="t(`portsView.sandboxInternals`)" class="opacity-70">
                    <component
                        :is="row"
                        v-for="entry in systemPorts"
                        :key="entry.port"
                        :entry="entry"
                        :asked="entry.port === asked?.port"
                        :opening="mobile ? opening === entry.port : undefined"
                        :busy="busy !== undefined"
                        @preview="openPreview(entry.port)"
                        @stop="stop(entry.port)"
                        @terminal="openTerminal"
                    />
                </RowGroup>
            </div>
        </Await>
    </div>
</template>
