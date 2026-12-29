<script setup lang="ts">
import type { HostModelServer } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { basePx, Button, CopyButton, DisclosureRow, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { useOperation } from "../../../workbench/operations/operations";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { refreshConnections } from "../../../models/conversations/accounts/useChat-accounts";
import ConnectionRow from "./rows/ConnectionRow.vue";

// The model servers already running on the computer that hosts this sandbox (Ollama, LM Studio, llama.cpp, vLLM), each
// one press from being a model endpoint. This is where a graphics card comes in: the sandbox runs models on its CPU only,
// and a server on the host talks to the card itself. A server already pointed at is listed above as a connection, so it
// is not offered again. When none answers and none is connected, one closed row says what a graphics card needs; opened, it
// is the three steps to it, the last of them this same look.
// 2026-12-29: the steps stood open, a shell command in the middle of a page most readers have no graphics card to use on.

const { connected } = defineProps<{
    // A server of the reader's own is connected: the way to one is not explained to somebody who has found it.
    connected: boolean;
}>();

const t = useT();

const { query } = useSandboxQuery(rpcQuery(`endpoints.hostServers`));
const { capabilities, add } = useCapabilities();

const offered = computed(() => (query.data.value?.servers ?? []).filter((server) => server.capability === undefined));
const answered = computed(() => query.data.value !== undefined);

// Kept in the operations ledger rather than here: this list sits in a panel the reader can leave while the endpoint is
// written and checked, and coming back has to show it under way, or why it failed, under the server it was for. One at a
// time, tagged with the server's address.
const using = useOperation(`models/host-server/use`);
const busy = computed(() => (using.busy.value ? using.operation.value?.tag : undefined));
const failure = computed(() => {
    const operation = using.operation.value;
    return operation?.failure === undefined || operation.tag === undefined
        ? undefined
        : { server: operation.tag, message: operation.failure.detail ?? operation.failure.title };
});

// The connection's name: the program's, numbered only when taken (a second Ollama elsewhere, say).
const nameFor = (server: HostModelServer): string => {
    const taken = new Set(capabilities.value.map((entry) => entry.id));
    let name: string = server.kind;
    for (let n = 2; taken.has(name); n += 1) {
        name = `${server.kind}-${n}`;
    }
    return name;
};

// Where each program is had, and the one step it needs before a container can reach it. Ollama listens on loopback only,
// which on Linux the container cannot reach from the Docker bridge; elsewhere starting it is enough. Commands and the
// program's own menu words are the same in every language.
const OLLAMA = { name: `Ollama`, site: `https://ollama.com/download`, listen: `OLLAMA_HOST=0.0.0.0 ollama serve` } as const;
const LM_STUDIO = { name: `LM Studio`, site: `https://lmstudio.ai/download`, path: [`Developer`, `Serve on Local Network`] } as const;
const none = computed(() => answered.value && (query.data.value?.servers.length ?? 0) === 0);
const steps = ref(false);

// The last step is a look the reader asks for once theirs is on; one that finds it draws its row in this one's place.
const looked = ref(false);
const looking = ref(false);
const look = async (): Promise<void> => {
    looking.value = true;
    await query.refetch();
    looking.value = false;
    looked.value = true;
};

const foundLine = (server: HostModelServer): string =>
    server.models.length === 0
        ? t(`connect.hostServers.foundEmpty`)
        : t(`connect.hostServers.found`, { count: server.models.length }, server.models.length);

// The row leaves the list once added (it is listed above as a connection), so the end shows itself: no receipt.
const use = async (server: HostModelServer): Promise<void> => {
    if (busy.value !== undefined) {
        return;
    }
    await using.run({
        what: t(`connect.hostServers.adding`, { server: server.label }),
        tag: server.baseUrl,
        quiet: true,
        failed: t(`connect.hostServers.couldntAdd`, { server: server.label }),
        task: async () => {
            await add({ id: nameFor(server), kind: `endpoint`, config: { baseUrl: server.baseUrl, protocol: `openai` } });
            // Its row above is drawn from the list of what a chat can run on, read again with the scan that drops this one.
            await Promise.all([refreshConnections(), query.refetch()]);
        },
    });
};
</script>

<template>
    <div class="divide-y divide-line-subtle">
        <!-- Drawn inside LocalModelsPanel's <RowGroup>, which this template cannot see: its tier, said here. -->
        <ConnectionRow v-for="server in offered" :key="server.baseUrl" density="compact" :title="server.label" state="missing" indent>
            <template #facts>{{ foundLine(server) }}</template>
            <template #control>
                <Button
                    tier="boring"
                    size="small"
                    :label="t(`ui.action.connect`)"
                    :aria-label="`${t(`ui.action.connect`)}: ${server.label}`"
                    :loading="busy === server.baseUrl"
                    :disabled="busy !== undefined"
                    @click="use(server)"
                />
            </template>
            <template v-if="failure?.server === server.baseUrl" #below>
                <p class="px-[calc(0.25rem+1px)] text-2xs text-danger">{{ failure.message }}</p>
            </template>
        </ConnectionRow>

        <DisclosureRow v-if="none && !connected" v-model:open="steps" density="compact" :title="t(`connect.hostServers.graphicsCard`)" one-line data-host-servers-none>
            <!-- The mark and the name in the columns of the rows above (ConnectionRow.vue). -->
            <template #lead="{ mark }">
                <span class="flex shrink-0 items-center justify-center text-subtle" :style="{ width: basePx(mark) }"><Icon name="bolt" class="text-sm" /></span>
            </template>
            <template #title>
                <span class="block truncate border border-transparent px-1">{{ t(`connect.hostServers.graphicsCard`) }}</span>
            </template>
            <template #meta>
                <span class="hidden text-muted sm:inline">{{ OLLAMA.name }} / {{ LM_STUDIO.name }}</span>
            </template>
            <template #below>
                <ol class="m-0 flex list-none flex-col gap-3 p-0 px-[calc(0.25rem+1px)] text-xs text-muted">
                    <li class="flex min-w-0 flex-col gap-1">
                        <span class="font-medium text-content">{{ t(`connect.hostServers.stepInstall`) }}</span>
                        <span class="flex flex-wrap items-center gap-x-4 gap-y-1">
                            <a v-for="program in [OLLAMA, LM_STUDIO]" :key="program.name" :href="program.site" target="_blank" rel="noopener" :class="ui.textButton({ size: `xs` })"
                                >{{ program.name }}<Icon name="external-link" class="text-2xs"
                            /></a>
                        </span>
                    </li>
                    <li class="flex min-w-0 flex-col gap-1.5">
                        <span class="font-medium text-content">{{ t(`connect.hostServers.stepTurnOn`) }}</span>
                        <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <span>{{ t(`connect.hostServers.onLinux`, { program: OLLAMA.name }) }}</span>
                            <span class="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-overlay py-0.5 pl-2 pr-0.5">
                                <code class="truncate font-mono text-2xs text-content">{{ OLLAMA.listen }}</code>
                                <CopyButton :text="OLLAMA.listen" />
                            </span>
                        </span>
                        <span class="flex min-w-0 flex-wrap items-center gap-1">
                            <span class="me-1">{{ LM_STUDIO.name }}</span>
                            <template v-for="(step, index) in LM_STUDIO.path" :key="step">
                                <Icon v-if="index > 0" name="chevron-right" class="text-2xs text-subtle" /><span class="text-content">{{ step }}</span>
                            </template>
                        </span>
                    </li>
                    <li class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                        <Button tier="boring" size="small" :label="t(`connect.hostServers.look`)" :loading="looking" @click="look">
                            <template #icon><Icon name="search" /></template>
                        </Button>
                        <span v-if="looked && !looking" role="status" class="text-2xs">{{ t(`connect.hostServers.lookedNone`) }}</span>
                    </li>
                </ol>
            </template>
        </DisclosureRow>
    </div>
</template>
