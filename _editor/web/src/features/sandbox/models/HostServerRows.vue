<script setup lang="ts">
import type { HostModelServer } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { Button, CopyButton, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { useOperation } from "../../../workbench/operations/operations";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import ConnectionRow from "../secrets/ConnectionRow.vue";

// The model servers already running on the computer that hosts this sandbox (Ollama, LM Studio, llama.cpp, vLLM), each
// one press from being a model endpoint. This is where a GPU model comes from: the sandbox runs models on its CPU only,
// and a server on the host talks to the GPU itself. A server already pointed at is listed above as a connection, so it
// is not offered again. When none answers, the row a found server would be stands in its place, dimmed, with how to
// start each program so it does: a command to copy, a path through its settings. Never a paragraph.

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

// The one step each program needs before a container can reach it. Ollama listens on loopback only, which on Linux the
// container cannot reach from the Docker bridge; elsewhere starting it is enough. Commands and the program's own menu
// words are the same in every language.
const PROGRAMS = { ollama: `Ollama`, lmStudio: `LM Studio` } as const;
const OLLAMA_LISTEN = `OLLAMA_HOST=0.0.0.0 ollama serve`;
const LM_STUDIO_PATH = [`Developer`, `Serve on Local Network`] as const;
const LINUX = `Linux`;
const none = computed(() => answered.value && (query.data.value?.servers.length ?? 0) === 0);

const MODELS_SHOWN = 3;
const modelsLine = (server: HostModelServer): string => {
    if (server.models.length === 0) {
        return t(`connect.hostServers.noModels`);
    }
    const shown = server.models.slice(0, MODELS_SHOWN).join(`, `);
    const more = server.models.length - MODELS_SHOWN;
    return more > 0 ? t(`connect.hostServers.modelsAndMore`, { models: shown, count: more }) : shown;
};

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
            await query.refetch();
        },
    });
};
</script>

<template>
    <div class="divide-y divide-line-subtle">
        <!-- Drawn inside LocalModelsPanel's <RowGroup>, which this template cannot see: its tier, said here. -->
        <ConnectionRow
            v-for="server in offered"
            :key="server.baseUrl"
            density="compact"
            :title="t(`connect.hostServers.title`, { server: server.label })"
            state="missing"
            :note="t(`connect.hostServers.running`)"
            :description="failure?.server === server.baseUrl ? failure.message : modelsLine(server)"
        >
            <template #control>
                <Button
                    tier="boring"
                    size="small"
                    :label="t(`connect.hostServers.use`)"
                    :loading="busy === server.baseUrl"
                    :disabled="busy !== undefined"
                    @click="use(server)"
                />
            </template>
        </ConnectionRow>
        <!-- Nothing answering: the row a server would be, with what starts each program. -->
        <ConnectionRow
            v-if="none"
            density="compact"
            :title="t(`connect.hostServers.noneTitle`)"
            state="missing"
            :note="t(`connect.hostServers.noneNote`)"
            indent
            data-host-servers-none
        >
            <template #below>
                <!-- Starts where the row's name does, past the rename box's border and padding ConnectionRow sets it in. -->
                <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 px-[calc(0.25rem+1px)] text-2xs">
                    <span class="text-muted">{{ PROGRAMS.ollama }}</span>
                    <span class="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span class="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-overlay py-0.5 pl-2 pr-0.5">
                            <code class="truncate font-mono text-content">{{ OLLAMA_LISTEN }}</code>
                            <CopyButton :text="OLLAMA_LISTEN" />
                        </span>
                        <span class="inline-flex items-center gap-1 text-subtle"><Icon name="linux" />{{ LINUX }}</span>
                    </span>
                    <span class="text-muted">{{ PROGRAMS.lmStudio }}</span>
                    <span class="flex min-w-0 flex-wrap items-center gap-1 text-content">
                        <template v-for="(step, index) in LM_STUDIO_PATH" :key="step">
                            <Icon v-if="index > 0" name="chevron-right" class="text-subtle" />{{ step }}
                        </template>
                    </span>
                </div>
            </template>
        </ConnectionRow>
    </div>
</template>
