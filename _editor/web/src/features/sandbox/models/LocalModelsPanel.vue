<script setup lang="ts">
import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { Button, Icon, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { z } from "zod";
import { RouterLink } from "vue-router";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { endpointProviders, keyPanelFor } from "../../../models/providers/providerCatalog";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { loadProviderModels } from "../../../models/conversations/accounts/useChat-catalog";
import ConnectLanded from "./ConnectLanded.vue";
import HostServerRows from "./HostServerRows.vue";
import FoundKeyRows from "./keys/FoundKeyRows.vue";
import { type LandedCard, LOCAL_TILE } from "./providerGrid";
import LocalStorage from "./local/LocalStorage.vue";
import LocalModelLane from "./LocalModelLane.vue";
import LocalModelsExplainer from "./LocalModelsExplainer.vue";
import OwnServerRow from "./windows/OwnServerRow.vue";
import { here, page } from "../../../lib/routes/links";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

// LOCAL MODELS, opened from its tile in Sandbox ▸ Models' grid: the models that run on hardware the reader owns. ONE CARD OF
// ROWS, as every other tile opens (ProviderPanel.vue), in the order a reader comes to them:
//
// - what this machine can do for free, a row a job (LocalModelLane), then any other model the sandbox runs itself;
// - the servers it is pointed at, a gateway's key the grid's Find API keys found, and those already running on the computer
//   hosting the sandbox, one press from being used, or how to have a graphics card do the work (HostServerRows).
//
// Advanced adds the ways in by hand, in the header, and what it all takes: the machine's memory and the files on its disk,
// voice models among them (local/LocalStorage.vue).
//
// 2026-12-29: three groups, by where a model runs (in this sandbox, on a server, voice), a shell command standing open in the
// second and six files listed before a reader had pressed anything. The owner: "too technical, heavy for end-users and bloated".

const t = useT();
const advanced = usePageAdvanced();

const { fit, landed, chatLabel } = defineProps<{
    fit: LocalModelFitResponse | undefined;
    // What just started serving here, or was connected.
    landed?: LandedCard;
    // The words on the press beside it, which go to a chat: where that chat is depends on where this page is shown.
    chatLabel?: string;
}>();
const emit = defineEmits<{ ready: [provider: string, label: string]; chat: [provider?: string] }>();

const { capabilities } = useCapabilities();

// The models the lane reports on once taken (localRungs' laneRungs); listed below it as well, they would be said twice.
const offered = computed(
    () => new Set([...(fit?.options ?? []).filter((option) => option.tier === `work`), ...(fit?.decisions ?? [])].map((option) => option.model)),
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
// One on the computer hosting the sandbox goes by its program's name; any other by the name it was given.
const { query: hostServers } = useSandboxQuery(rpcQuery(`endpoints.hostServers`));
const programOf = (provider: string): string | undefined =>
    hostServers.data.value?.servers.find((server) => server.capability !== undefined && server.capability === endpointIdOf(provider))?.label;
const held = computed(() =>
    endpointProviders.value
        .filter((endpoint) => keyPanelFor(endpoint.id) === undefined)
        .filter((endpoint) => {
            const config = ModelConfigSchema.safeParse(entryOf(endpoint.id)?.config);
            return endpoint.kind !== `localmodel` || !config.success || !offered.value.has(config.data.model);
        })
        .map((endpoint) => {
            const status = entryOf(endpoint.id)?.status;
            return {
                id: endpoint.id,
                label: programOf(endpoint.id) ?? endpoint.label,
                note:
                    endpoint.kind === `localmodel`
                        ? t(`connect.modelSources.local`)
                        : programOf(endpoint.id) === undefined
                          ? t(`connect.modelSources.endpoint`)
                          : t(`connect.hostServers.onThisComputer`),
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

// A copy of a server's model with a larger window is a model its chats can pick: the chat's own list of that server is
// read again, so the copy is there without a reload.
const madeCopy = (provider: AgentProvider): void => {
    void loadProviderModels(provider);
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowGroup :label="t(`connect.providerGrid.local`)" data-local-group="models">
            <template #info>
                <LocalModelsExplainer :label="t(`sandbox.dataProtection.about`, { name: t(`connect.providerGrid.local`) })" />
            </template>
            <template v-if="advanced" #actions>
                <Button :as="RouterLink" :to="here(page.capabilities(`localmodel`))" tier="boring" size="small" :label="t(`connect.localModels.addModel`)">
                    <template #icon><Icon name="plus" /></template>
                </Button>
                <Button :as="RouterLink" :to="here(page.capabilities(`endpoint`))" tier="boring" size="small" :label="t(`connect.localModels.addServer`)">
                    <template #icon><Icon name="plus" /></template>
                </Button>
            </template>

            <ConnectLanded v-if="landed" :key="landed.label" :landing="landed" :chat-label="chatLabel" @chat="emit(`chat`)" />

            <LocalModelLane :fit="fit" @ready="(provider, label) => emit(`ready`, provider, label)" @chat="(provider) => emit(`chat`, provider)" />

            <!-- Any other model it runs, added from the capability card (a custom GGUF, another window), then the servers. A server's
                 row also says which of its models are too small for a turn, and offers the way out. -->
            <OwnServerRow
                v-for="entry in [...heldHere, ...heldServers]"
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

            <HostServerRows :connected="heldServers.length > 0" />
        </RowGroup>

        <LocalStorage v-if="advanced && fit" :fit="fit" />
    </div>
</template>
