<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { endpointProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import { isKeyOnlyProvider, keyBeside } from "@intentic/sandbox-contract/models/key-providers";
import { providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { messageOr } from "@intentic/ui/async";
import { Button, Icon, LeaveAsk, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, useId, useTemplateRef } from "vue";
import { track } from "../../../../app/analytics";
import { refreshConnections } from "../../../../models/conversations/accounts/useChat-accounts";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";

// A VENDOR'S API KEY, pasted: what it costs first, then the field. Opened at the top of the provider's card by the button
// that adds one (ProviderPanel.vue), and what a vendor with no sign-in opens on, since its first key is the whole setup. A
// pasted key becomes the same endpoint as one found on a device.

const t = useT();

const { provider, first = false } = defineProps<{
    provider: AgentProvider;
    // The card has nothing else to show, so there is nothing to go back to: no Cancel, and the keyboard is left alone.
    first?: boolean;
}>();
// The endpoint the key became, and the vendor's name for it, for the page's own "connected" answer.
const emit = defineEmits<{ added: [endpoint: AgentProvider, label: string]; close: [] }>();

const vendor = computed(() => keyBeside(provider));
const { capabilities, add, remove, refetch } = useCapabilities();

const key = ref(``);
const problem = ref<string | undefined>(undefined);
const busy = ref(false);
const fieldId = useId();
const field = useTemplateRef<HTMLInputElement>(`field`);

const told = () => ({ provider, way: `key` }) as const;
onMounted(() => {
    // A card that opens on this form was asked for nothing yet.
    if (!first) {
        track(`model_connect_started`, told());
        field.value?.focus();
    }
});
const close = (): void => {
    key.value = ``;
    problem.value = undefined;
    emit(`close`);
};

// Named for the vendor, numbered only when taken, as a found key's endpoint is.
const nameFor = (base: string): string => {
    const taken = new Set((capabilities.value ?? []).map((entry) => entry.id));
    let name = base;
    for (let n = 2; taken.has(name); n += 1) {
        name = `${base}-${n}`;
    }
    return name;
};

// An endpoint is stored whether or not its server answers (endpoint.handler.ts), which is right for a server still
// starting and wrong for a mistyped key: one the vendor lists no models for is taken back out, and said at the field.
const submit = async (): Promise<void> => {
    const entry = vendor.value;
    const value = key.value.trim();
    if (entry === undefined || value === `` || busy.value) {
        return;
    }
    busy.value = true;
    problem.value = undefined;
    const id = nameFor(entry.id);
    try {
        await add({ id, kind: `endpoint`, config: { baseUrl: entry.baseUrl, protocol: entry.protocol, apiKey: value } });
        const status = (await refetch()).data?.capabilities.find((held) => held.id === id)?.status;
        if (status !== undefined && status.state !== `active`) {
            await remove.mutateAsync(id);
            problem.value = t(`connect.apiKey.notAccepted`, { vendor: entry.label });
            track(`model_connect_failed`, { ...told(), reason: `refused` });
            return;
        }
        // Said before the connections are read again: that read lists the key as a row of this card, and the card closes this
        // form on this word.
        emit(`added`, endpointProvider(id), entry.label);
        track(`model_connected`, told());
        key.value = ``;
        await refreshConnections();
    } catch (caught) {
        problem.value = messageOr(caught, t(`connect.apiKey.couldntAdd`, { vendor: entry.label }));
        track(`model_connect_failed`, { ...told(), reason: `unstarted` });
    } finally {
        busy.value = false;
    }
};
</script>

<template>
    <RowNote v-if="vendor" variant="block">
        <div class="flex flex-col gap-2.5 text-xs">
            <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p class="text-sm font-medium text-content">{{ first ? t(`connect.providerKeys.title`) : t(`connect.apiKey.title`, { vendor: vendor.label }) }}</p>
                <span class="flex gap-x-4">
                    <a v-if="vendor.pricingUrl" :href="vendor.pricingUrl" target="_blank" rel="noopener noreferrer" :class="ui.textButton({ size: `xs` })">
                        {{ t(`connect.apiKey.prices`) }}<Icon name="external-link" />
                    </a>
                    <a v-if="vendor.keysUrl" :href="vendor.keysUrl" target="_blank" rel="noopener noreferrer" :class="ui.textButton({ size: `xs` })">
                        {{ t(`connect.apiKey.createKey`) }}<Icon name="external-link" />
                    </a>
                </span>
            </div>
            <!-- The cost, said once and marked as money, before the field asks for anything. -->
            <p v-if="vendor.freeTier" class="flex items-start gap-2 rounded-md bg-success-tint px-2.5 py-1.5 text-content" data-key-free>
                <span class="flex h-[1lh] shrink-0 items-center"><Icon name="gift" class="text-sm text-success" /></span>
                {{ t(`connect.apiKey.free`, { vendor: providerSpec(provider)?.vendor ?? vendor.label }) }}
            </p>
            <p v-else class="flex items-center gap-2 rounded-md bg-warning-tint/50 px-2.5 py-1.5 text-content">
                <Icon name="credit-card" class="shrink-0 text-sm text-warning" />
                {{ isKeyOnlyProvider(provider) ? t(`connect.providerKeys.billed`, { vendor: vendor.label }) : t(`connect.apiKey.cost`, { vendor: vendor.label }) }}
            </p>
            <label :for="fieldId" class="sr-only">{{ t(`connect.apiKey.field`, { vendor: vendor.label }) }}</label>
            <!-- A phone gives the field a line of its own: beside two presses it showed eleven letters of a key. -->
            <div class="flex flex-wrap gap-2">
                <LeaveAsk :when="key !== `` && !busy" @leave="close" />
                <input
                    :id="fieldId"
                    ref="field"
                    v-model="key"
                    type="password"
                    name="providerApiKey"
                    autocomplete="off"
                    :placeholder="t(`connect.apiKey.field`, { vendor: vendor.label })"
                    :class="ui.input({ size: `sm` }, `min-w-0 flex-1 basis-full font-mono @sm:basis-0`)"
                    @keydown.enter="submit"
                />
                <Button tier="accent" size="small" :label="t(`connect.apiKey.add`)" :loading="busy" :disabled="key.trim() === ``" @click="submit" />
                <Button v-if="!first" tier="quiet" size="small" :label="t(`ui.action.cancel`)" :disabled="busy" @click="close" />
            </div>
            <p v-if="problem" role="alert" class="text-danger">{{ problem }}</p>
        </div>
    </RowNote>
</template>
