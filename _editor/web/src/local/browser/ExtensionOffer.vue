<!-- ADDING A STORE'S EXTENSION, in the row between the address bar and the page: what it reaches, and the press that adds it.
     Asked for by the button on its store's page, or by the row's own where that page has none that works here. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, watch } from "vue";
import type { LocalBrowserExtension, LocalBrowserHost } from "../../app/environments/localHost";
import { reachWords, type StoreExtension } from "./extensionStores";

const { host, extension, asked } = defineProps<{
    host: Pick<LocalBrowserHost, `offerExtension` | `addExtension`>;
    extension: StoreExtension;
    // Read out at once: the reader pressed the store's own button, or came to agree to an update.
    asked: boolean;
}>();
const emit = defineEmits<{ done: [] }>();

const t = useT();
const offer = shallowRef<LocalBrowserExtension>();
const working = ref(false);
const failed = ref<string>();
const reach = computed(() => (offer.value === undefined ? [] : reachWords(offer.value.reach)));

const run = async (work: () => Promise<void>): Promise<void> => {
    working.value = true;
    failed.value = undefined;
    try {
        await work();
    } catch (error) {
        failed.value = errorMessage(error);
    } finally {
        working.value = false;
    }
};
const read = (): Promise<void> =>
    run(async () => {
        const { store, id } = extension;
        const sent = await host.offerExtension(store, id);
        // The page may be another extension's by the time the store has sent this one.
        if (id === extension.id) {
            offer.value = sent;
        }
    });
const add = (): Promise<void> =>
    run(async () => {
        if (offer.value !== undefined) {
            await host.addExtension(extension.store, extension.id, offer.value.version);
            emit(`done`);
        }
    });
// Pressed again at the store, one that could not be read is read again.
watch(
    () => [extension.id, asked ? extension : undefined] as const,
    ([id], before) => {
        const other = id !== before?.[0];
        if (other) {
            offer.value = undefined;
            failed.value = undefined;
        }
        if (asked && (other || (offer.value === undefined && !working.value))) {
            void read();
        }
    },
    { immediate: true },
);
</script>

<template>
    <div
        class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line bg-card px-3 py-1.5 text-xs text-content"
        data-extension-offer
    >
        <template v-if="offer">
            <img v-if="offer.icon" :src="offer.icon" alt="" class="size-4 shrink-0 object-contain" />
            <Icon v-else name="extensions" class="shrink-0 text-muted" />
            <span class="font-medium">{{ offer.name }}</span>
            <span v-for="line in reach" :key="line" class="text-muted">{{ line }}</span>
        </template>
        <template v-else>
            <Icon name="extensions" class="shrink-0 text-muted" />
            <span>{{ t(`local.browser.extensionHere`) }}</span>
        </template>
        <span v-if="failed" class="text-2xs text-danger" role="alert">{{ failed }}</span>
        <span class="ml-auto flex items-center gap-1.5">
            <Button
                v-if="offer || asked"
                size="small"
                tier="quiet"
                :disabled="working && offer !== undefined"
                :label="t(`ui.action.cancel`)"
                @click="((offer = undefined), emit(`done`))"
            />
            <Button v-if="offer" size="small" tier="accent" :loading="working" :label="t(`local.browser.extensionAdd`)" @click="add" />
            <Button v-else size="small" tier="accent" :loading="working" :label="t(`local.browser.extensionAdd`)" @click="read" />
        </span>
    </div>
</template>
