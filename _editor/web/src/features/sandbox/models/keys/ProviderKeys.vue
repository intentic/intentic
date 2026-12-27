<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { Button, Notice, type NoticeModel, RowNote } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { useTier } from "../../../../client/sandbox/useTier";
import { cleanName, nameError } from "../../../../models/capabilities/form";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { refreshConnections } from "../../../../models/conversations/accounts/useChat-accounts";
import { keysBeside } from "../../../../models/providers/providerCatalog";
import ConnectionRow from "../../secrets/ConnectionRow.vue";
import { fitsLine } from "../status/accountStatus";
import ProviderSaid from "../status/ProviderSaid.vue";
import ApiKeyOption from "./ApiKeyOption.vue";
import FoundKeyRows from "./FoundKeyRows.vue";
import { isProviderTile } from "../providerGrid";
import { keyRows } from "./providerKeys";

// THE API KEYS A PROVIDER'S CARD HOLDS, as rows after its accounts (ProviderPanel.vue): a key pasted under the sign-in
// (ApiKeyOption) or copied from the owner's computer (FoundKeyRows) is one more way to pay for the same models, so it lives where they
// do rather than under Local models (the owner, 2026-11-05). Taking one off removes the endpoint it became, as the
// Connections page would; renaming one renames that endpoint, as the Connections page would too, which is how two keys
// under one sign-in ("work", "personal") are told apart. Only a reader who may change connections gets either press. The card's last quiet line offers a
// key, and once it holds one, another (a second account's, a team's), each its own row.

const t = useT();

const { provider, offer } = defineProps<{
    provider: AgentProvider;
    // Whether the card may offer a key at all: Full access, and no sign-in running in it.
    offer: boolean;
}>();
// The endpoint a key pasted here became, and its vendor's name, for the page's own "connected" answer.
const emit = defineEmits<{ added: [endpoint: AgentProvider, label: string] }>();

const { capabilities, remove, rename } = useCapabilities();
const { canShip } = useTier();
const { can } = useAccess();
const mayRemove = computed(() => canShip.value || can(`capabilities.remove`));
const mayRename = computed(() => canShip.value || can(`capabilities.rename`));

const rows = computed(() => keyRows(provider, keysBeside(provider), capabilities.value ?? []));

const removing = ref<string | undefined>(undefined);
const notice = ref<NoticeModel | undefined>(undefined);

// The picker reads endpoints off the connection list, which still names this one until it is read again.
const disconnect = async (capability: string): Promise<void> => {
    if (removing.value !== undefined) {
        return;
    }
    removing.value = capability;
    notice.value = undefined;
    try {
        await remove.mutateAsync(capability);
        await refreshConnections();
    } catch (caught) {
        notice.value = noticeFrom(caught, t(`connect.providerKeys.couldntRemove`));
    } finally {
        removing.value = undefined;
    }
};

// A key's name is its endpoint's, so it follows a connection's rules: a typed name is repaired into one ("Work key" reads
// "Work-key") rather than refused, and only one with nothing left to keep is. The picker reads the new provider id off
// the connection list, which still names the old one until it is read again.
const renameKey = (capability: string) => async (typed: string): Promise<void> => {
    const problem = nameError(typed);
    if (problem !== undefined) {
        throw new Error(problem);
    }
    const to = cleanName(typed);
    if (to === capability) {
        return;
    }
    await rename.mutateAsync({ id: capability, to });
    await refreshConnections();
};
</script>

<template>
    <RowNote v-if="notice" variant="block">
        <Notice :of="notice" size="sm" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="notice = undefined" />
    </RowNote>
    <!-- Drawn inside ProviderPanel's <RowGroup>, which this template cannot see: its tier, said here. -->
    <ConnectionRow
        v-for="row in rows"
        :key="row.provider"
        density="compact"
        :title="row.title"
        :state="row.state"
        :tone="row.state === `reauth` ? `warning` : `default`"
        :note="row.note"
        :note-busy="row.settling"
        :description="row.description"
        :rename="mayRename ? renameKey(row.capability) : undefined"
        :rename-from="row.name"
    >
        <template v-if="row.description !== undefined && !fitsLine(row.description)" #why>
            <ProviderSaid :provider="provider" :words="row.description" />
        </template>
        <template #control>
            <Button
                v-if="mayRemove"
                :label="t(`ui.action.disconnect`)"
                size="small"
                tier="quiet"
                tone="danger"
                :loading="removing === row.capability"
                :disabled="removing !== undefined && removing !== row.capability"
                @click="disconnect(row.capability)"
            />
        </template>
    </ConnectionRow>
    <!-- A key the grid's Find API keys found for this vendor, one press from being a row above. -->
    <FoundKeyRows v-if="offer && isProviderTile(provider)" :tile="provider" />
    <ApiKeyOption v-if="offer" :provider="provider" :another="rows.length > 0" @added="(endpoint, label) => emit(`added`, endpoint, label)" />
</template>
