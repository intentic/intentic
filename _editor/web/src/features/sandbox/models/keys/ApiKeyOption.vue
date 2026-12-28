<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { endpointProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import { isKeyOnlyProvider, keyBeside } from "@intentic/sandbox-contract/models/key-providers";
import { messageOr } from "@intentic/ui/async";
import { Button, Icon, LeaveAsk, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useId, useTemplateRef } from "vue";
import { refreshConnections } from "../../../../models/conversations/accounts/useChat-accounts";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";

// A pasted key creates the same endpoint as a key found on a device. Where a plan is available, keep
// the paid option folded until asked. A key-only provider opens straight onto the cost and key field.

const t = useT();

const { provider, another = false } = defineProps<{
    provider: AgentProvider;
    // The card already holds a key, so the line offers one more rather than the key "instead" of the sign-in.
    another?: boolean;
}>();
// The endpoint the key became, and the vendor's name for it, for the page's own "connected" answer.
const emit = defineEmits<{ added: [endpoint: AgentProvider, label: string] }>();

const vendor = computed(() => keyBeside(provider));
const { capabilities, add, remove, refetch } = useCapabilities();

// On a key-only card the first key is the whole setup. Further keys stay folded.
const keyOnly = computed(() => isKeyOnlyProvider(provider));
const firstKey = computed(() => keyOnly.value && !another);
const open = ref(false);
const key = ref(``);
const problem = ref<string | undefined>(undefined);
const busy = ref(false);
const fieldId = useId();
const field = useTemplateRef<HTMLInputElement>(`field`);

const show = async (): Promise<void> => {
    open.value = true;
    await nextTick();
    field.value?.focus();
};
const close = (): void => {
    open.value = false;
    key.value = ``;
    problem.value = undefined;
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
            return;
        }
        // Said before the connections are read again: that read lists the key as a row of this card, which takes this
        // line's place, and an unmounted component's word reaches nobody.
        emit(`added`, endpointProvider(id), entry.label);
        close();
        await refreshConnections();
    } catch (caught) {
        problem.value = messageOr(caught, t(`connect.apiKey.couldntAdd`, { vendor: entry.label }));
    } finally {
        busy.value = false;
    }
};
</script>

<template>
    <RowNote v-if="vendor" variant="block">
        <!-- Folded: one quiet line, so the sign-in above stays the way in. -->
        <button v-if="!open && !firstKey" type="button" :class="ui.textButton({ tone: `subtle`, size: `xs` })" @click="show">
            <Icon name="key" class="text-2xs" />{{ another ? t(`connect.apiKey.offerAnother`, { vendor: vendor.label }) : t(`connect.apiKey.offer`, { vendor: vendor.label }) }}
        </button>

        <!-- Opened: what it costs first, then the field. -->
        <div v-else class="flex flex-col gap-2.5 text-xs">
            <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p class="text-sm font-medium text-content">{{ firstKey ? t(`connect.providerKeys.title`) : t(`connect.apiKey.title`, { vendor: vendor.label }) }}</p>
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
            <p class="flex items-center gap-2 rounded-md bg-warning-tint/50 px-2.5 py-1.5 text-content">
                <Icon name="credit-card" class="shrink-0 text-sm text-warning" />
                {{ keyOnly ? t(`connect.providerKeys.billed`, { vendor: vendor.label }) : t(`connect.apiKey.cost`, { vendor: vendor.label }) }}
            </p>
            <label :for="fieldId" class="sr-only">{{ t(`connect.apiKey.field`, { vendor: vendor.label }) }}</label>
            <div class="flex gap-2">
                <LeaveAsk :when="key !== `` && !busy" @leave="close" />
                <input
                    :id="fieldId"
                    ref="field"
                    v-model="key"
                    type="password"
                    name="providerApiKey"
                    autocomplete="off"
                    :placeholder="keyOnly ? t(`connect.apiKey.field`, { vendor: vendor.label }) : t(`connect.apiKey.placeholder`, { vendor: vendor.label })"
                    :class="ui.input({ size: `sm` }, `min-w-0 flex-1 font-mono`)"
                    @keydown.enter="submit"
                />
                <Button tier="accent" size="small" :label="t(`connect.apiKey.add`)" :loading="busy" :disabled="key.trim() === ``" @click="submit" />
                <Button v-if="!firstKey" tier="quiet" size="small" :label="t(`ui.action.cancel`)" :disabled="busy" @click="close" />
            </div>
            <p v-if="problem" role="alert" class="text-danger">{{ problem }}</p>
        </div>
    </RowNote>
</template>
