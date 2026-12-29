<script setup lang="ts">
import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { windowWord } from "@intentic/sandbox-contract/models/endpoints/window-rungs";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { LOCAL_MODEL_WINDOW_DEFAULT } from "@intentic/sandbox-contract/schemas/capabilities";
import { Button, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref } from "vue";
import { type RouteLocationRaw, useRouter } from "vue-router";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { refreshConnections } from "../../../../models/conversations/accounts/useChat-accounts";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import { useOperation } from "../../../../workbench/operations/operations";
import ConnectionRow from "../rows/ConnectionRow.vue";
import RowMore from "../rows/RowMore.vue";
import { type SmallWindow, smallWindows } from "./smallWindows";

// One source the Local models card already holds: a server the sandbox is pointed at, or a model it runs itself. For an
// Ollama server it also says which of its models cannot hold an agent turn, each with the larger windows a copy of it
// can be made with. Ollama fixes a model's window when it loads it (4k unless told otherwise) and takes none per
// request, so a turn on such a model is refused before it is sent; the copy is the fix that needs no change to how the
// server is started. It writes a model onto the owner's own server, so it is only ever this press.
// Simple says how many of them cannot chat and gives them the room in one press, at the window a chat is sized for;
// Advanced lists each with its window and every size a copy can be made at.

const t = useT();
const router = useRouter();
const advanced = usePageAdvanced();
// The sandbox this card stands in: its daemon is the one asked what the server lists, and the one that makes the copy.

const { provider, title, manage, ownServer } = defineProps<{
    provider: AgentProvider;
    title: string;
    state: `connected` | `unknown` | `blocked`;
    note: string;
    description?: string;
    manage: RouteLocationRaw;
    // A server of the owner's, whose models are worth asking about; false for a model this sandbox runs itself.
    ownServer: boolean;
}>();
// A copy was made on this server: whoever lists its models for a chat reads them again.
const emit = defineEmits<{ made: [provider: AgentProvider] }>();

const endpoint = computed(() => endpointIdOf(provider) ?? ``);
// Asked only of a connected server, on a sandbox that has the press to offer.
const asks = computed(() => ownServer && endpoint.value !== `` && supportsRoute(`endpoints.largerWindow`));
const { query } = useSandboxQuery({ ...rpcQuery(`endpoints.models`, () => ({ id: endpoint.value })), enabled: asks, retry: false });
const small = computed(() => (asks.value ? smallWindows(query.data.value?.models ?? []) : []));
// The ones with no copy yet: the only ones a turn has nowhere to go for.
const unsolved = computed(() => small.value.filter((model) => model.copies.length === 0).length);

// A server with a shelf of models would bury the card under them; the rest are one press away.
const SHOWN = 4;
const all = ref(false);
const shown = computed(() => (all.value ? small.value : small.value.slice(0, SHOWN)));

// Kept in the operations ledger, like the row that added this server: the reader can leave the card while the copy is
// made and has to find it under way, or why it failed, under the model it was for. One at a time, tagged by model and
// window.
const making = useOperation(`models/larger-window`);
const tagOf = (model: string, tokens: number): string => `${endpoint.value}\n${model}\n${tokens}`;
const busy = computed(() => (making.busy.value ? making.operation.value?.tag : undefined));
const failureFor = (model: SmallWindow): string | undefined => {
    const operation = making.operation.value;
    return operation?.failure !== undefined && model.rungs.some((tokens) => operation.tag === tagOf(model.id, tokens))
        ? (operation.failure.detail ?? operation.failure.title)
        : undefined;
};

const make = async (model: SmallWindow, tokens: number): Promise<void> => {
    if (busy.value !== undefined) {
        return;
    }
    await making.run({
        what: t(`connect.largerWindow.making`, { model: model.label, size: windowWord(tokens) }),
        tag: tagOf(model.id, tokens),
        quiet: true,
        failed: t(`connect.largerWindow.couldntMake`, { model: model.label, size: windowWord(tokens) }),
        task: async () => {
            const made = await sandboxRpc.endpoints.largerWindow({ id: endpoint.value, model: model.id, tokens });
            // The answer is the server's list read again, so the row redraws on the press and the copy is there to name.
            queryClient.setQueryData(rpcKey(`endpoints.models`, { id: endpoint.value }), made.catalog);
            emit(`made`, provider);
        },
    });
};

// THE ONE PRESS OF SIMPLE: a copy of each model that has none, at the window a chat is sized for, or the largest its weights
// were trained for where that is less. One after another; one that is refused stops there and says why.
const CHAT_WINDOW = Number(LOCAL_MODEL_WINDOW_DEFAULT);
const roomy = (rungs: readonly number[]): number | undefined => rungs.find((tokens) => tokens >= CHAT_WINDOW) ?? rungs.at(-1);
const giving = ref(false);
const giveRoom = async (): Promise<void> => {
    giving.value = true;
    try {
        for (const model of small.value.filter(({ copies }) => copies.length === 0)) {
            const tokens = roomy(model.rungs);
            if (tokens !== undefined) {
                await make(model, tokens);
            }
            if (making.failure.value !== undefined) {
                return;
            }
        }
    } finally {
        giving.value = false;
    }
};
const madeCopies = computed(() => small.value.flatMap(({ copies }) => copies.map(({ id }) => id)));
const simpleFailure = computed(() => small.value.map(failureFor).find((failure) => failure !== undefined));

// Taking a connection off, as every provider's row does it: behind its ⋯, asking nothing after. The server keeps running
// and its models stay where they are.
const { remove } = useCapabilities();
const leaving = useOperation<void>(`models/own-server/disconnect`);
const isLeaving = computed(() => leaving.busy.value && leaving.operation.value?.tag === endpoint.value);
const leavingFailure = computed(() =>
    leaving.operation.value?.tag === endpoint.value ? (leaving.failure.value?.detail ?? leaving.failure.value?.title) : undefined,
);
const disconnect = (): Promise<unknown> =>
    leaving.run({
        what: t(`connect.hostServers.disconnecting`, { server: title }),
        tag: endpoint.value,
        quiet: true,
        failed: t(`connect.localModelLane.couldntRemove`, { label: title }),
        task: async () => {
            await remove.mutateAsync(endpoint.value);
            // One still running on this computer is offered again, in the rows below (HostServerRows).
            await Promise.all([refreshConnections(), queryClient.invalidateQueries({ queryKey: rpcKey(`endpoints.hostServers`) })]);
        },
    });
const more = computed((): MenuItem[] => [
    { label: t(`connect.modelSources.manage`), icon: `sliders-h`, command: () => void router.push(manage) },
    { label: t(`ui.action.disconnect`), icon: `sign-out`, danger: true, disabled: leaving.busy.value, command: () => void disconnect() },
]);
</script>

<template>
    <!-- Drawn inside LocalModelsPanel's <RowGroup>, which this template cannot see: its tier, said here. -->
    <ConnectionRow density="compact" :title="title" :state="state" indent>
        <template #facts>
            {{ description ?? note }}
            <Icon v-if="state === `unknown`" name="spinner" spin />
        </template>
        <template #control><RowMore :items="more" :name="title" :busy="isLeaving" /></template>
        <template v-if="leavingFailure || small.length > 0" #below>
            <p v-if="leavingFailure" class="px-[calc(0.25rem+1px)] text-2xs text-danger">{{ leavingFailure }}</p>
            <div v-if="small.length > 0 && !advanced" class="flex flex-col items-start gap-1.5 px-[calc(0.25rem+1px)] text-2xs" data-give-room>
                <template v-if="unsolved > 0">
                    <p class="text-warning">{{ t(`connect.largerWindow.tooLittleRoom`, { count: unsolved }, unsolved) }}</p>
                    <Button tier="boring" size="small" :label="t(`connect.largerWindow.giveRoom`, unsolved)" :loading="giving" :disabled="busy !== undefined" @click="giveRoom" />
                </template>
                <p v-if="madeCopies.length > 0" class="min-w-0 break-words text-muted">
                    {{ t(`connect.largerWindow.copies`, { copies: madeCopies.join(`, `) }, madeCopies.length) }}
                </p>
                <p v-if="simpleFailure" class="text-danger">{{ simpleFailure }}</p>
            </div>
            <div v-else-if="small.length > 0" class="flex flex-col gap-1.5 px-[calc(0.25rem+1px)]" data-larger-windows>
                <!-- What is true now, only while some model has no copy to chat with instead; then the step, and what it costs. -->
                <p v-if="unsolved > 0" class="flex items-start gap-1.5 text-2xs text-warning">
                    <Icon name="exclamation-triangle" class="shrink-0 text-2xs" />
                    <span>{{ t(`connect.largerWindow.why`, { count: unsolved }, unsolved) }}</span>
                </p>
                <p class="text-2xs text-subtle">{{ t(`connect.largerWindow.copyHint`) }}</p>
                <!-- One grid for every model, so names, windows and rungs each stand in a column of their own. -->
                <div class="grid grid-cols-[minmax(0,auto)_auto_1fr] items-center gap-x-3 gap-y-1">
                    <template v-for="model in shown" :key="model.id">
                        <span class="min-w-0 truncate text-xs text-content" v-tooltip.overflow="model.label">{{ model.label }}</span>
                        <span class="text-2xs text-subtle">{{ t(`connect.largerWindow.window`, { size: windowWord(model.window) }) }}</span>
                        <span class="flex items-center justify-end gap-1">
                            <template v-if="model.rungs.length > 0">
                                <span class="text-2xs text-subtle">{{ t(`connect.largerWindow.copyWith`) }}</span>
                                <Button
                                    v-for="tokens in model.rungs"
                                    :key="tokens"
                                    tier="quiet"
                                    size="small"
                                    :label="windowWord(tokens)"
                                    :aria-label="t(`connect.largerWindow.make`, { model: model.label, size: windowWord(tokens) })"
                                    :loading="busy === tagOf(model.id, tokens)"
                                    :disabled="busy !== undefined"
                                    :data-larger-window="`${model.id}@${tokens}`"
                                    @click="make(model, tokens)"
                                />
                            </template>
                        </span>
                        <p v-if="model.copies.length > 0" class="col-span-3 -mt-1 text-2xs text-subtle">
                            {{ t(`connect.largerWindow.copies`, { copies: model.copies.map((copy) => copy.id).join(`, `) }, model.copies.length) }}
                        </p>
                        <p v-if="failureFor(model)" class="col-span-3 -mt-1 text-2xs text-danger">{{ failureFor(model) }}</p>
                    </template>
                </div>
                <button v-if="small.length > SHOWN && !all" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` })" @click="all = true">
                    {{ t(`connect.largerWindow.showAll`, { count: small.length }) }}
                </button>
            </div>
        </template>
    </ConnectionRow>
</template>
