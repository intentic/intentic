<script setup lang="ts">
import { endpointIdOf, isTrialProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { Button, Icon, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { z } from "zod";
import { RouterLink } from "vue-router";
import { endpointProviders, keyedBeside } from "../../../models/providers/providerCatalog";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { loadProviderModels } from "../../../models/conversations/accounts/useChat-catalog";
import HostServerRows from "./HostServerRows.vue";
import FoundKeyRows from "./keys/FoundKeyRows.vue";
import { LOCAL_TILE } from "./providerGrid";
import LocalModelLane from "./LocalModelLane.vue";
import OwnServerRow from "./windows/OwnServerRow.vue";
import { here, page } from "../../../lib/routes/links";

// LOCAL MODELS, opened from its tile in Sandbox ▸ Models' grid: the models this sandbox runs itself and the servers it is
// pointed at, in one card. What it already has first (a server, a gateway's API key, a model added from its capability card),
// then the servers already running on the computer hosting the sandbox, one press from being used (HostServerRows, where
// a GPU model comes from), then the two models sized for this machine's CPU (LocalModelLane), each an offer until taken
// and a status once it is, then the way to point at any other server. Those live here and nowhere else on the page:
// somebody running Ollama is somebody who chose to run models themselves.

const t = useT();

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
const offered = computed(() => new Set([fit?.instant?.model, fit?.best?.model].filter((model): model is string => model !== undefined)));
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
        .filter((endpoint) => !isTrialProvider(endpoint.id) && keyedBeside(endpoint.id) === undefined)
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
                manage: here(page.capabilities(endpoint.kind === `localmodel` ? `localmodel` : `endpoint`)),
            };
        }),
);

// A copy of a server's model with a larger window is a model its chats can pick: the chat's own list of that server is
// read again, so the copy is there without a reload.
const madeCopy = (provider: AgentProvider): void => {
    void loadProviderModels(provider);
};
</script>

<template>
    <RowGroup :label="t(`connect.providerGrid.local`)">
        <RowNote v-if="landed" variant="block">
            <div class="flex flex-wrap items-center gap-3">
                <Icon name="check" class="shrink-0 text-success" />
                <span class="min-w-0 flex-1 text-sm text-content">{{ landed }}</span>
                <Button tier="accent" size="small" :label="chatLabel ?? t(`connect.connect.startChatting`)" @click="emit(`chat`)" />
            </div>
        </RowNote>

        <!-- A server's own row also says which of its models are too small for a turn, and offers the way out. -->
        <OwnServerRow
            v-for="entry in held"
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

        <LocalModelLane :fit="fit" @ready="(provider) => emit(`ready`, provider)" @stop-prefetch="emit(`stopPrefetch`)" />

        <!-- The two ways past the curated pair, as one footer: the card that holds every other model, and,
             for somebody already running a server, the card that points at it. Named once, here, without a tour. -->
        <RowNote variant="block">
            <div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
                <RouterLink :to="here(page.capabilities(`localmodel`))" :class="ui.textButton()">
                    <Icon name="sliders-h" class="text-2xs" />{{ t(`connect.localModelLane.moreModels`) }}<Icon name="arrow-right" class="text-2xs" />
                </RouterLink>
                <span class="flex flex-wrap items-center gap-x-2 text-muted">
                    <Icon name="server" class="text-2xs text-subtle" />{{ t(`connect.providerGrid.ownServer`) }}
                    <RouterLink :to="here(page.capabilities(`endpoint`))" :class="ui.textButton()">
                        {{ t(`connect.providerGrid.pointAtServer`) }}<Icon name="arrow-right" class="text-2xs" />
                    </RouterLink>
                </span>
            </div>
        </RowNote>
    </RowGroup>
</template>
