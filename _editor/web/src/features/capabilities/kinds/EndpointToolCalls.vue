<!-- Whether each model an endpoint or local model card serves can call tools, as the daemon's smoke test found
     (endpoints/endpoint-tool-calls.ts): one request offering one trivial tool, run in the background once per model. A
     model that failed runs its chats Lean; the row says what it did instead. Each model has its own press to test it
     (again), which the daemon queues ahead of the background, one test per server at a time. Drawn in the open card under
     its fields (kindSlots.ts `formTail`); nothing on a daemon older than the test. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, Icon, type Tone, toneDot, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import FieldHint from "../../../parts/capabilities/FieldHint.vue";
import ToolCallsExplainer from "./ToolCallsExplainer.vue";
import { testsUnderWay, type ToolCallRow, type ToolCallState, toolCallRows } from "./endpointToolCalls";
import { floorUnlessPushed } from "../../../client/sandbox/daemon/runtimePushes";

const t = useT();

const { endpoint } = defineProps<{
    /** The card's id: the endpoint the models are listed and tested under. */
    endpoint: string;
}>();

// While a test is under way the checks are read again on each start and verdict (the daemon's `endpoints` push), or this
// often from a daemon that does not push it; a local server may take minutes over one.
const POLL_MS = 2_000;
// A server with dozens of models (a vendor key) shows this many until asked for the rest.
const ROWS_SHOWN = 5;

const supported = computed(() => supportsRoute(`endpoints.toolCalls`));
const input = () => ({ id: endpoint });

const { query: modelsQuery } = useSandboxQuery({ ...rpcQuery(`endpoints.models`, input), enabled: supported });
const { query: checksQuery } = useSandboxQuery({
    ...rpcQuery(`endpoints.toolCalls`, input),
    enabled: supported,
    // allow(product-polling): only for a daemon that does not push `endpoints` (floorUnlessPushed), and only while a test runs
    refetchInterval: ({ state }) => (testsUnderWay(state.data?.checks) ? floorUnlessPushed(`endpoints`, POLL_MS) : false),
});

const rows = computed(() => toolCallRows(modelsQuery.data.value?.models ?? [], checksQuery.data.value?.checks ?? []));
const showAll = ref(false);
const shown = computed(() => (showAll.value ? rows.value : rows.value.slice(0, ROWS_SHOWN)));

// A verdict that just landed is on the catalog's rows too, which the picker and a turn read: they are read again.
watch(
    () => testsUnderWay(checksQuery.data.value?.checks),
    (underWay, before) => {
        if (before === true && !underWay) {
            void queryClient.invalidateQueries({ queryKey: rpcKey(`endpoints.models`, input()) });
        }
    },
);

// The press answers at once with the checks, this model's marked as testing, which starts the reads above.
const pressing = ref<string>();
const refused = ref<{ readonly model: string; readonly message: string }>();
const test = async (row: ToolCallRow): Promise<void> => {
    pressing.value = row.id;
    refused.value = undefined;
    try {
        queryClient.setQueryData(rpcKey(`endpoints.toolCalls`, input()), await sandboxRpc.endpoints.testToolCalls({ id: endpoint, model: row.id }));
    } catch (error) {
        refused.value = { model: row.id, message: errorMessage(error) };
    } finally {
        pressing.value = undefined;
    }
};

const TONES = {
    verified: `success`,
    failed: `danger`,
    testing: `info`,
    queued: `neutral`,
    untested: `neutral`,
    helper: `neutral`,
} satisfies Readonly<Record<ToolCallState, Tone>>;
const stateWords = (state: ToolCallState): string =>
    ({
        verified: t(`capabilities.endpointToolCalls.verified`),
        failed: t(`capabilities.endpointToolCalls.failed`),
        testing: t(`capabilities.endpointToolCalls.testing`),
        queued: t(`capabilities.endpointToolCalls.queued`),
        untested: t(`capabilities.endpointToolCalls.untested`),
        helper: t(`capabilities.endpointToolCalls.helper`),
    })[state];
const testable = (row: ToolCallRow): boolean => row.state !== `helper` && row.state !== `testing` && row.state !== `queued`;
</script>

<template>
    <div v-if="supported && rows.length > 0" class="flex flex-col gap-2" data-endpoint-tool-calls>
        <span class="ui-field-label">
            {{ t(`capabilities.endpointToolCalls.title`)
            }}<FieldHint :label="t(`capabilities.endpointToolCalls.title`)"><ToolCallsExplainer /></FieldHint>
        </span>
        <ul class="flex flex-col">
            <li v-for="row in shown" :key="row.id" class="flex items-start gap-2 py-1.5" :data-tool-calls="row.state">
                <span :class="toneDot(TONES[row.state], `mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full`)" aria-hidden="true" />
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div class="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <span class="min-w-0 truncate text-sm text-content" v-tooltip.top.overflow="row.label">{{ row.label }}</span>
                        <span class="flex items-center gap-1 text-xs" :class="row.state === `failed` ? `text-danger` : `text-muted`">
                            <Icon v-if="row.state === `testing`" name="spinner" spin class="text-2xs" />{{ stateWords(row.state) }}
                        </span>
                    </div>
                    <!-- What the model did instead, or why the last try reached nothing: the daemon's own words, kept whole. -->
                    <span v-if="row.reason" class="text-2xs break-words text-subtle">
                        {{ row.state === `failed` ? row.reason : t(`capabilities.endpointToolCalls.unreachable`, { reason: row.reason }) }}
                    </span>
                    <span v-if="refused?.model === row.id" class="text-2xs text-danger">{{ refused.message }}</span>
                </div>
                <Button
                    v-if="testable(row)"
                    size="small"
                    tier="quiet"
                    :label="row.tested ? t(`capabilities.endpointToolCalls.testAgain`) : t(`capabilities.endpointToolCalls.test`)"
                    :loading="pressing === row.id"
                    @click="test(row)"
                />
            </li>
        </ul>
        <button
            v-if="!showAll && rows.length > ROWS_SHOWN"
            type="button"
            :class="ui.textButton({ size: `xs` }, `self-start`)"
            @click="showAll = true"
        >
            {{ t(`capabilities.endpointToolCalls.showAll`, { count: rows.length }) }}
        </button>
    </div>
</template>
