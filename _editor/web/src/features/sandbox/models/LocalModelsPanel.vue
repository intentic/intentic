<script setup lang="ts">
import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { Button, Icon, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { z } from "zod";
import { RouterLink } from "vue-router";
import FactsHint from "../../../components/FactsHint.vue";
import { endpointProviders, keyedBeside } from "../../../models/providers/providerCatalog";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { loadProviderModels } from "../../../models/conversations/accounts/useChat-catalog";
import HostServerRows from "./HostServerRows.vue";
import FoundKeyRows from "./keys/FoundKeyRows.vue";
import { LOCAL_TILE } from "./providerGrid";
import LocalModelLane from "./LocalModelLane.vue";
import LocalModelsExplainer from "./LocalModelsExplainer.vue";
import SpeechModelRows from "./speech/SpeechModelRows.vue";
import OwnServerRow from "./windows/OwnServerRow.vue";
import { here, page } from "../../../lib/routes/links";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

// LOCAL MODELS, opened from its tile in Sandbox ▸ Models' grid: the models that run on hardware the reader owns, sorted by
// WHERE they run, since that is what decides everything else about them (speed, size, what it takes to set up):
//
// - In this sandbox: on its own CPU. The machine's memory as a meter, the two models sized for it (LocalModelLane), then
//   any other model the sandbox runs itself (added from its capability card). How the window decides what a model can
//   do is drawn in the group's (i) (LocalModelsExplainer).
// - On a server: a GPU's way in. Servers already pointed at, a gateway's key the grid's Find API keys found, and the
//   servers already running on the computer hosting the sandbox, one press from being used (HostServerRows), or how to
//   start one when none answers.
// - Voice: what this sandbox hears and speaks with, fetched by whatever first needs it (SpeechModelRows).
//
// Each group adds from its own top right, as every list in the app does: another local model, another server. Those live
// here and nowhere else on the page: somebody running Ollama is somebody who chose to run models themselves.

const t = useT();
// Adding a model or a server by hand (a custom file, an address) is the Models page's Advanced side: Simple is the lane
// sized for this machine and what already runs, with the servers the computer hosting the sandbox already serves.
const advanced = usePageAdvanced();

const { fit, landed, chatLabel } = defineProps<{
    fit: LocalModelFitResponse | undefined;
    // What just started serving here, in a sentence naming the sandbox it went to.
    landed?: string;
    // The words on the press beside it, which go to a chat: where that chat is depends on where this page is shown.
    chatLabel?: string;
}>();
const emit = defineEmits<{ ready: [provider: string]; stopPrefetch: []; chat: [] }>();

const { capabilities } = useCapabilities();

// The models the lane below offers, which it also reports on once taken; listed above as well, they would be said twice.
const offered = computed(
    () => new Set([fit?.instant?.model, fit?.best?.model, ...(fit?.decisions ?? []).map((option) => option.model)].filter((model): model is string => model !== undefined)),
);
// A capability's config is open-ended; the model it serves is read through a schema, not assumed.
const ModelConfigSchema = z.object({ model: z.string() });
const entryOf = (provider: string) => {
    const id = endpointIdOf(provider);
    return id === undefined ? undefined : (capabilities.value ?? []).find((entry) => entry.id === id);
};

// Everything else this sandbox runs a model on outside a provider's account: servers and keys, and local models the lane
// does not offer. The trial is the platform's, not the reader's, and is not managed here; nor is a vendor's own key, which
// is a row of the card of the sign-in it is the alternative to (keys/ProviderKeys.vue).
const held = computed(() =>
    endpointProviders.value
        .filter((endpoint) => keyedBeside(endpoint.id) === undefined)
        .filter((endpoint) => {
            const config = ModelConfigSchema.safeParse(entryOf(endpoint.id)?.config);
            return endpoint.kind !== `localmodel` || !config.success || !offered.value.has(config.data.model);
        })
        .map((endpoint) => {
            const status = entryOf(endpoint.id)?.status;
            return {
                id: endpoint.id,
                label: endpoint.label,
                note: endpoint.kind === `localmodel` ? t(`connect.modelSources.local`) : t(`connect.modelSources.endpoint`),
                state:
                    status === undefined || status.state === `active`
                        ? (`connected` as const)
                        : status.state === `pending`
                          ? (`unknown` as const)
                          : (`blocked` as const),
                description: status !== undefined && status.state !== `active` ? status.detail : undefined,
                // Only a server that answers is asked what it serves.
                ownServer: endpoint.kind !== `localmodel` && (status === undefined || status.state === `active`),
                local: endpoint.kind === `localmodel`,
                manage: here(page.capabilities(endpoint.kind === `localmodel` ? `localmodel` : `endpoint`)),
            };
        }),
);

// Each held source in the group of where it runs.
const heldHere = computed(() => held.value.filter((entry) => entry.local));
const heldServers = computed(() => held.value.filter((entry) => !entry.local));

// The server group's (i): how a GPU is reached, as a picture of the hop and two facts. Program names, in no language.
const SERVER_PROGRAMS = `Ollama / LM Studio`;
const serverSteps = computed(() => [
    { icon: `box` as const, label: t(`connect.localModels.sandbox`) },
    { icon: `server` as const, label: SERVER_PROGRAMS },
    { icon: `cpu` as const, label: t(`connect.localModels.gpu`), good: true },
]);
const serverFacts = computed(() => [
    { icon: `search` as const, text: t(`connect.localModels.foundHere`) },
    { icon: `globe` as const, text: t(`connect.localModels.anyAddress`) },
]);

// A copy of a server's model with a larger window is a model its chats can pick: the chat's own list of that server is
// read again, so the copy is there without a reload.
const madeCopy = (provider: AgentProvider): void => {
    void loadProviderModels(provider);
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- Models this sandbox runs on its own CPU. -->
        <RowGroup :label="t(`connect.localModels.here`)" data-local-group="here">
            <template #info>
                <LocalModelsExplainer :label="t(`sandbox.dataProtection.about`, { name: t(`connect.localModels.here`) })" />
            </template>
            <template v-if="advanced" #actions>
                <Button :as="RouterLink" :to="here(page.capabilities(`localmodel`))" tier="boring" size="small" :label="t(`connect.localModels.addModel`)">
                    <template #icon><Icon name="plus" /></template>
                </Button>
            </template>

            <RowNote v-if="landed" variant="block">
                <div class="flex flex-wrap items-center gap-3">
                    <Icon name="check" class="shrink-0 text-success" />
                    <span class="min-w-0 flex-1 text-sm text-content">{{ landed }}</span>
                    <Button tier="accent" size="small" :label="chatLabel ?? t(`connect.connect.startChatting`)" @click="emit(`chat`)" />
                </div>
            </RowNote>

            <LocalModelLane :fit="fit" @ready="(provider) => emit(`ready`, provider)" @stop-prefetch="emit(`stopPrefetch`)" />

            <!-- Any other model it runs, added from the capability card (a custom GGUF, another window). -->
            <OwnServerRow
                v-for="entry in heldHere"
                :key="entry.id"
                :provider="entry.id"
                :title="entry.label"
                :state="entry.state"
                :note="entry.note"
                :description="entry.description"
                :manage="entry.manage"
                :own-server="entry.ownServer"
                @made="madeCopy"
            />
        </RowGroup>

        <!-- Models a server runs, a GPU's way in: on the computer hosting the sandbox, or any address. -->
        <RowGroup :label="t(`connect.localModels.onServer`)" data-local-group="server">
            <template #info>
                <FactsHint
                    :label="t(`sandbox.dataProtection.about`, { name: t(`connect.localModels.onServer`) })"
                    :title="t(`connect.localModels.serverTitle`)"
                    :steps="serverSteps"
                    :facts="serverFacts"
                />
            </template>
            <template v-if="advanced" #actions>
                <Button :as="RouterLink" :to="here(page.capabilities(`endpoint`))" tier="boring" size="small" :label="t(`connect.localModels.addServer`)">
                    <template #icon><Icon name="plus" /></template>
                </Button>
            </template>

            <!-- A server's own row also says which of its models are too small for a turn, and offers the way out. -->
            <OwnServerRow
                v-for="entry in heldServers"
                :key="entry.id"
                :provider="entry.id"
                :title="entry.label"
                :state="entry.state"
                :note="entry.note"
                :description="entry.description"
                :manage="entry.manage"
                :own-server="entry.ownServer"
                @made="madeCopy"
            />

            <!-- A gateway's key the grid's Find API keys found (OpenRouter, DeepSeek): a vendor's own sits in its sign-in's card. -->
            <FoundKeyRows :tile="LOCAL_TILE" />

            <HostServerRows />
        </RowGroup>

        <SpeechModelRows />
    </div>
</template>
