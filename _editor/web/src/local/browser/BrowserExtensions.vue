<!-- THE BROWSER'S EXTENSIONS (the app's browser/extensions.rs): the button beside the address bar, and the list behind it,
     where each is opened, turned off, set up and taken away. Intentic's own is part of the app, on every computer: it opens
     as the card of what agents may do here, and stays. Those of a store, and the way to one, are there where the engine runs
     them. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, AppBrand, Button, Icon, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef, watch } from "vue";
import type { LocalBrowserExtension, LocalBrowserHost } from "../../app/environments/localHost";
import { STORE_URL, type StoreExtension } from "./extensionStores";
import { placeOf } from "./usePageStage";

const { host, list, own, here } = defineProps<{
    host: LocalBrowserHost;
    // Those of a store; none at all where the engine runs none.
    list: readonly LocalBrowserExtension[] | undefined;
    // Whether Intentic's own is on: whether agents may work here at all.
    own: boolean;
    // What is in front is a website, which is all they work on: its button is there.
    here: boolean;
}>();
const emit = defineEmits<{ go: [url: string]; review: [extension: StoreExtension]; own: []; turnOwn: [on: boolean] }>();

const t = useT();
const button = useTemplateRef<HTMLElement>(`button`);
const shown = ref(false);
// Its button goes with the website in front, and the card with that: it is not to be back by itself at the next one.
watch(button, (is) => (shown.value &&= is !== null));
const failed = ref<string>();
const open = (): void => {
    failed.value = undefined;
    shown.value = true;
};

const run = async (made: Promise<void>, done = false): Promise<void> => {
    failed.value = undefined;
    try {
        await made;
        shown.value = !done;
    } catch (error) {
        failed.value = errorMessage(error);
    }
};
const press = (extension: LocalBrowserExtension): void => {
    const under = button.value;
    void run(host.openExtension(extension.id, extension.popup && under !== null ? placeOf(under) : `settings`), true);
};
const leave = (then: () => void): void => {
    shown.value = false;
    then();
};
const stores = computed(() =>
    list === undefined
        ? []
        : [
              { label: `Chrome Web Store`, url: STORE_URL.chrome },
              { label: `Edge Add-ons`, url: STORE_URL.edge },
          ],
);
</script>

<template>
    <button
        v-if="here"
        ref="button"
        type="button"
        :class="ui.iconButton({ size: `md`, round: true, on: shown })"
        aria-haspopup="dialog"
        :aria-expanded="shown"
        :aria-label="t(`local.browser.extensions`)"
        v-tooltip.bottom="shown ? undefined : t(`local.browser.extensions`)"
        @click="shown ? (shown = false) : open()"
    >
        <Icon name="extensions" class="text-xs" />
    </button>
    <AnchoredOverlay v-model="shown" :anchor="button" side="bottom" cross="end">
        <div class="flex w-80 flex-col gap-1 p-2" role="dialog" :aria-label="t(`local.browser.extensions`)">
            <div class="flex max-h-96 flex-col overflow-y-auto">
                <div class="flex items-center gap-1 rounded-md px-1.5 py-1" data-extension>
                    <button
                        type="button"
                        class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-xs text-content"
                        :class="own ? `` : `opacity-60`"
                        @click="leave(() => emit(`own`))"
                    >
                        <span class="flex w-4 shrink-0 justify-center"><AppBrand shape="mark" /></span>
                        <span class="min-w-0 truncate">Intentic</span>
                        <span class="shrink-0 text-2xs text-muted">{{ t(`local.browser.extensionBuiltIn`) }}</span>
                    </button>
                    <ToggleSwitch :model-value="own" aria-label="Intentic" @update:model-value="(on: boolean) => emit(`turnOwn`, on)" />
                </div>
                <div v-for="extension in list" :key="extension.id" class="group/row flex items-center gap-1 rounded-md px-1.5 py-1" data-extension>
                    <button
                        type="button"
                        class="flex min-w-0 flex-1 items-center gap-2 text-left text-xs text-content enabled:cursor-pointer"
                        :class="extension.on ? `` : `opacity-60`"
                        :disabled="!extension.on || !(extension.popup || extension.options)"
                        @click="press(extension)"
                    >
                        <img v-if="extension.icon" :src="extension.icon" alt="" class="size-4 shrink-0 object-contain" />
                        <Icon v-else name="extensions" class="shrink-0 text-muted" />
                        <span class="min-w-0 truncate" :title="extension.name">{{ extension.name }}</span>
                    </button>
                    <Button
                        v-if="extension.waiting"
                        size="small"
                        tier="quiet"
                        :label="t(`local.browser.extensionUpdate`)"
                        @click="leave(() => emit(`review`, { store: extension.store, id: extension.id }))"
                    />
                    <button
                        v-if="extension.on && extension.options"
                        type="button"
                        :class="ui.iconButton({ size: `sm`, round: true }, `opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100`)"
                        :aria-label="t(`local.browser.extensionSettings`, { name: extension.name })"
                        v-tooltip.bottom="t(`local.browser.extensionSettings`, { name: extension.name })"
                        @click="run(host.openExtension(extension.id, `settings`), true)"
                    >
                        <Icon name="cog" class="text-2xs" />
                    </button>
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `sm`, round: true }, `opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100`)"
                        :aria-label="t(`local.browser.extensionRemove`, { name: extension.name })"
                        v-tooltip.bottom="t(`local.browser.extensionRemove`, { name: extension.name })"
                        @click="run(host.removeExtension(extension.id))"
                    >
                        <Icon name="trash" class="text-2xs" />
                    </button>
                    <ToggleSwitch
                        :model-value="extension.on"
                        :aria-label="extension.name"
                        @update:model-value="(on: boolean) => run(host.turnExtension(extension.id, on))"
                    />
                </div>
            </div>
            <p v-if="failed" class="px-1.5 text-2xs text-danger" role="alert">{{ failed }}</p>
            <button
                v-for="store in stores"
                :key="store.url"
                type="button"
                class="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs text-content transition-colors hover:bg-content/5"
                @click="leave(() => emit(`go`, store.url))"
            >
                <Icon name="plus" class="shrink-0 text-2xs text-muted" />
                {{ store.label }}
            </button>
        </div>
    </AnchoredOverlay>
</template>
