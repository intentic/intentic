<!-- The sources this sandbox reads: the ones that can't be read first, each with why, what to do and its fixes (the Feed's
     warning lands here); then add one by kind and address, read one or all now, switch one off, remove it, take the
     starter sources back once none is left; and the Nostr relays every Nostr source is read from. -->
<script setup lang="ts">
import { Button, formatWhen, Icon, Row, RowGroup, RowNote, SegmentedControl, StatusBadge, timeAgo, ToggleSwitch, ui, useNow } from "@intentic/extension-ui";
import { computed, ref, watch } from "vue";
import { diagnose, failingSources, retries } from "./diagnosis";
import { host } from "./host";
import { t } from "./i18n.js";
import type { Source } from "./wire";

const { sources, relays, canWrite, busy, reading } = defineProps<{
    sources: readonly Source[];
    relays: string;
    canWrite: boolean;
    busy: boolean;
    reading: boolean;
}>();
const emit = defineEmits<{
    add: [kind: Source[`kind`], address: string, label: string];
    refresh: [id: string | undefined];
    toggle: [id: string, enabled: boolean];
    remove: [id: string];
    starter: [];
    saved: [];
}>();
const now = useNow();

const kind = ref<Source[`kind`]>(`rss`);
const address = ref(``);
const label = ref(``);
const kinds = computed(() =>
    ([`rss`, `bluesky`, `nostr`, `atlas`] as const).map((value) => ({ value, label: t(`sources.kind.${value}`) })),
);
const placeholder = computed(() => t(`sources.placeholder.${kind.value}`));

const submit = (): void => {
    if (address.value.trim() === ``) {
        return;
    }
    emit(`add`, kind.value, address.value.trim(), label.value.trim());
    address.value = ``;
    label.value = ``;
};

// The relays, saved on their own: they are an extension setting, not a source.
const relayText = ref(relays);
watch(
    () => relays,
    (next) => {
        relayText.value = next;
    },
);
const savingRelays = ref(false);
const saveRelays = async (): Promise<void> => {
    savingRelays.value = true;
    try {
        await host().settings.set(`nostrRelays`, relayText.value);
        emit(`saved`);
    } finally {
        savingRelays.value = false;
    }
};

// Each failing source with why, in words, and what to do. Waiting is the fix only for what the site or the network caused,
// so only then is "Try again" the step the group asks for; otherwise the step is in the sentence (an address, a relay).
const failing = computed(() =>
    failingSources(sources).map((source) => {
        const reason = diagnose(source.lastError ?? ``);
        return { source, reason, retries: retries(reason) };
    }),
);
// The read's own error, how long it has failed, and when the poller tries again on its own.
const factsOf = (source: Source): string =>
    [
        source.lastError,
        t(`sources.attempts`, { count: source.failures }, source.failures),
        source.nextPollAt > now.value ? t(`sources.nextTry`, { when: formatWhen(source.nextPollAt, now.value) }) : undefined,
    ]
        .filter((part) => part !== undefined && part !== null)
        .join(` · `);

const stateOf = (source: Source): string => {
    if (source.lastError !== null) {
        return source.enabled ? t(`sources.cantRead`) : t(`sources.failing`, { count: source.failures, error: source.lastError });
    }
    return source.lastPollAt === null ? t(`sources.notRead`) : t(`sources.read`, { when: timeAgo(source.lastPollAt, { now: now.value }) });
};
</script>

<template>
    <div class="flex flex-col gap-4">
        <RowGroup v-if="failing.length > 0" :label="t(`sources.unreadable`)">
            <Row v-for="entry in failing" :key="entry.source.id" indent icon="exclamation" tone="warning" :title="entry.source.label" :description="t(`diagnosis.${entry.reason}.reason`)">
                <template v-if="canWrite" #control>
                    <Button :label="t(`sources.tryAgain`)" size="small" :tier="entry.retries ? `accent` : `boring`" :loading="reading" :disabled="busy" @click="emit(`refresh`, entry.source.id)" />
                    <Button :label="t(`sources.turnOff`)" size="small" tier="quiet" :disabled="busy" @click="emit(`toggle`, entry.source.id, false)" />
                    <Button :aria-label="t(`sources.remove`)" size="small" tier="quiet" tone="danger" :disabled="busy" @click="emit(`remove`, entry.source.id)">
                        <template #icon><Icon name="trash" class="text-2xs" /></template>
                    </Button>
                </template>
                <template #below>
                    <div class="flex flex-col gap-1 pb-1">
                        <p class="text-xs">{{ t(`diagnosis.${entry.reason}.step`) }}</p>
                        <p class="break-all text-2xs text-subtle">{{ t(`sources.kind.${entry.source.kind}`) }} · {{ entry.source.address }}</p>
                        <p class="text-2xs text-subtle">{{ factsOf(entry.source) }}</p>
                    </div>
                </template>
            </Row>
        </RowGroup>

        <RowGroup v-if="canWrite" :label="t(`sources.add`)">
            <RowNote variant="block"><div class="flex flex-col gap-2">
                <SegmentedControl v-model="kind" :options="kinds" size="xs" :aria-label="t(`sources.kindLabel`)" />
                <div class="flex flex-wrap gap-2">
                    <input v-model="address" :class="ui.input({ size: `sm` }, `min-w-64 flex-1`)" :placeholder="placeholder" spellcheck="false" @keydown.enter="submit" />
                    <input v-model="label" :class="ui.input({ size: `sm` }, `w-48`)" :placeholder="t(`sources.labelPlaceholder`)" @keydown.enter="submit" />
                    <Button :label="t(`sources.addButton`)" size="small" tier="accent" :loading="busy" :disabled="address.trim() === ``" @click="submit" />
                </div>
                <p class="text-2xs text-subtle">{{ t(`sources.trust.${kind}`) }}</p>
            </div></RowNote>
        </RowGroup>

        <RowGroup :label="t(`sources.title`)">
            <template v-if="canWrite && sources.length > 0" #actions>
                <Button :label="t(`view.refresh`)" size="small" tier="quiet" :loading="reading" :disabled="busy" @click="emit(`refresh`, undefined)">
                    <template #icon><Icon name="refresh" class="text-2xs" /></template>
                </Button>
            </template>
            <Row v-for="source in sources" :key="source.id" :title="source.label" :description="`${t(`sources.kind.${source.kind}`)} · ${source.address} · ${stateOf(source)}`" :tone="source.lastError === null ? undefined : `warning`">
                <template #meta>
                    <StatusBadge v-if="!source.enabled" variant="neutral" :label="t(`sources.off`)" size="sm" />
                </template>
                <template v-if="canWrite" #control>
                    <Button :aria-label="t(`sources.readNow`)" size="small" tier="quiet" :disabled="busy" @click="emit(`refresh`, source.id)">
                        <template #icon><Icon name="refresh" class="text-2xs" /></template>
                    </Button>
                    <ToggleSwitch :model-value="source.enabled" :aria-label="t(`sources.enabled`)" @update:model-value="(next: boolean) => emit(`toggle`, source.id, next)" />
                    <Button :aria-label="t(`sources.remove`)" size="small" tier="quiet" :disabled="busy" @click="emit(`remove`, source.id)">
                        <template #icon><Icon name="trash" class="text-2xs" /></template>
                    </Button>
                </template>
            </Row>
            <RowNote v-if="sources.length === 0" variant="empty" class="flex flex-col items-center gap-2">
                <span class="text-sm">{{ t(`sources.empty`) }}</span>
                <template v-if="canWrite">
                    <span class="text-2xs text-subtle">{{ t(`sources.starterHint`) }}</span>
                    <Button :label="t(`sources.starter`)" size="small" tier="accent" :loading="busy" @click="emit(`starter`)" />
                </template>
            </RowNote>
        </RowGroup>

        <RowGroup :label="t(`sources.relays`)">
            <RowNote variant="block"><div class="flex flex-col gap-2">
                <textarea v-model="relayText" :class="ui.input({}, `min-h-16 font-mono`)" :disabled="!canWrite" maxlength="2000" spellcheck="false" :aria-label="t(`sources.relays`)" />
                <span class="text-2xs text-subtle">{{ t(`sources.relaysHint`) }}</span>
                <div v-if="canWrite"><Button :label="t(`save`)" size="small" tier="boring" :loading="savingRelays" :disabled="relayText === relays" @click="saveRelays" /></div>
            </div></RowNote>
        </RowGroup>
    </div>
</template>
