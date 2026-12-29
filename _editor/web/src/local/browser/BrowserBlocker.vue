<!-- WHETHER THIS SITE'S ADS AND TRACKERS ARE KEPT OUT, in the address bar beside the other things said of a site: a shield,
     and a card that says what was kept out of the page, whether the site was told no to its cookies, and lets the site have
     it all when it needs it. Letting it loads the page again, so the shield itself changes nothing when pressed. It is on
     every site and the one way to all of this, so it stays, struck through, where nothing is kept out anywhere (the app's
     browser/blocker.rs). What no list knows the person takes out themselves, from the same card (PageHiding.vue). -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Button, Icon, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef, watch } from "vue";
import type { LocalBrowserBlocker, LocalBrowserHides, LocalBrowserHost } from "../../app/environments/localHost";
import { siteName } from "../../features/browsers/siteInfo/permissionWords";

const { host, url, state, hides, stopped, refused } = defineProps<{
    host: Pick<LocalBrowserHost, `blocker` | `blockerSite`>;
    // The page in front, when it is a web page.
    url: string | undefined;
    state: LocalBrowserBlocker;
    // What the person took out of the site in front themselves.
    hides?: LocalBrowserHides | undefined;
    // What was kept out of the page in front.
    stopped: number;
    // The site in front asked about cookies and was told no.
    refused: boolean;
}>();
const emit = defineEmits<{ hide: [how: `on` | `all`] }>();

const t = useT();
const button = useTemplateRef<HTMLElement>(`button`);
const shown = ref(false);
// Its button goes with the website in front, and the card with that: it is not to be back by itself at the next one.
watch(button, (is) => (shown.value &&= is !== null));
const failed = ref<string>();
const site = computed(() => (url === undefined || !/^https?:/.test(url) ? undefined : siteName(new URL(url).origin)));
const note = computed(() => {
    if (!state.here) {
        return t(`local.browser.blocker.let`);
    }
    if (!state.counts) {
        return t(`local.browser.blocker.out`);
    }
    return stopped === 0 ? t(`local.browser.blocker.none`) : t(`local.browser.blocker.stopped`, { count: stopped }, stopped);
});

const change = async (made: Promise<void>): Promise<void> => {
    failed.value = undefined;
    try {
        await made;
    } catch (error) {
        failed.value = errorMessage(error);
    }
};
const point = (): void => {
    shown.value = false;
    emit(`hide`, `on`);
};
const open = (): void => {
    failed.value = undefined;
    shown.value = true;
};
</script>

<template>
    <button
        v-if="site"
        ref="button"
        type="button"
        :class="ui.iconButton({ round: true, on: shown }, `shrink-0`)"
        :aria-label="t(`local.browser.blocker.label`)"
        :aria-expanded="shown"
        v-tooltip.bottom="shown ? undefined : note"
        @click="shown ? (shown = false) : open()"
    >
        <Icon :name="state.here ? `shield` : `shield-off`" class="text-2xs" />
    </button>
    <AnchoredOverlay v-model="shown" :anchor="button" side="bottom" cross="end">
        <div class="flex w-72 flex-col gap-3 p-3" role="dialog" :aria-label="t(`local.browser.blocker.title`)">
            <label class="flex cursor-pointer items-center gap-3">
                <span class="min-w-0 flex-1">
                    <span class="block truncate text-xs font-medium text-content">{{ site }}</span>
                    <span class="block text-2xs text-muted">{{ note }}</span>
                    <span v-if="refused && state.here" class="block text-2xs text-muted">{{ t(`local.browser.blocker.refused`) }}</span>
                </span>
                <ToggleSwitch
                    :model-value="state.here"
                    :aria-label="t(`local.browser.blocker.here`)"
                    @update:model-value="(on: boolean) => change(host.blockerSite(on))"
                />
            </label>
            <div v-if="hides" class="flex flex-col gap-2">
                <Button size="small" tier="boring" :label="t(`local.browser.hiding.hide`)" @click="point">
                    <template #icon><Icon name="eraser" /></template>
                </Button>
                <div v-if="hides.count > 0" class="flex items-center gap-3">
                    <span class="min-w-0 flex-1 text-2xs text-muted">{{ t(`local.browser.hiding.byYou`, { count: hides.count }, hides.count) }}</span>
                    <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true })" @click="emit(`hide`, `all`)">
                        {{ t(`local.browser.hiding.all`) }}
                    </button>
                </div>
            </div>
            <div class="flex flex-col gap-2.5 border-t border-line pt-3">
                <label class="flex cursor-pointer items-center gap-3">
                    <span class="min-w-0 flex-1 text-xs text-content">{{ t(`local.browser.blocker.everywhere`) }}</span>
                    <ToggleSwitch
                        :model-value="state.on"
                        @update:model-value="(on: boolean) => change(host.blocker(on, state.notices, state.strict))"
                    />
                </label>
                <label class="flex cursor-pointer items-center gap-3">
                    <span class="min-w-0 flex-1 text-xs text-content">{{
                        state.refuses ? t(`local.browser.blocker.refuse`) : t(`local.browser.blocker.notices`)
                    }}</span>
                    <ToggleSwitch
                        :model-value="state.notices"
                        @update:model-value="(on: boolean) => change(host.blocker(state.on, on, state.strict))"
                    />
                </label>
                <label v-if="state.strict !== undefined" class="flex cursor-pointer items-center gap-3">
                    <span class="min-w-0 flex-1 text-xs text-content">{{ t(`local.browser.blocker.strict`) }}</span>
                    <ToggleSwitch
                        :model-value="state.strict"
                        @update:model-value="(on: boolean) => change(host.blocker(state.on, state.notices, on))"
                    />
                </label>
            </div>
            <p v-if="failed" class="text-2xs text-danger" role="alert">{{ failed }}</p>
        </div>
    </AnchoredOverlay>
</template>
