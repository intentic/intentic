<!-- WHETHER THIS SITE'S ADS AND TRACKERS ARE KEPT OUT, in the address bar beside the other things said of a site: a shield,
     and a card that says what was kept out of the page, whether the site was told no to its cookies, and lets the site have
     it all when it needs it. Letting it loads the page again, so the shield itself changes nothing when pressed. Where
     nothing is kept out anywhere it is not there, and the browser's menu opens the card (the app's browser/blocker.rs). -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Icon, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import type { LocalBrowserBlocker, LocalBrowserHost } from "../../app/environments/localHost";
import { siteName } from "../../features/browsers/siteInfo/permissionWords";

const { host, url, state, stopped, refused, menu } = defineProps<{
    host: Pick<LocalBrowserHost, `blocker` | `blockerSite`>;
    // The page in front, when it is a web page.
    url: string | undefined;
    state: LocalBrowserBlocker;
    // What was kept out of the page in front.
    stopped: number;
    // The site in front asked about cookies and was told no.
    refused: boolean;
    // What the card opens from where the shield is not.
    menu: HTMLElement | undefined;
}>();

const t = useT();
const button = useTemplateRef<HTMLElement>(`button`);
const shown = ref(false);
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
const open = (): void => {
    failed.value = undefined;
    shown.value = true;
};
defineExpose({ open });
</script>

<template>
    <button
        v-if="site && (state.on || state.here)"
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
    <AnchoredOverlay v-model="shown" :anchor="button ?? menu" side="bottom" cross="end">
        <div class="flex w-72 flex-col gap-3 p-3" role="dialog" :aria-label="t(`local.browser.blocker.title`)">
            <label v-if="site" class="flex cursor-pointer items-center gap-3">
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
            <div class="flex flex-col gap-2.5" :class="site ? 'border-t border-line pt-3' : ''">
                <span v-if="!site" class="text-xs font-medium text-content">{{ t(`local.browser.blocker.title`) }}</span>
                <label class="flex cursor-pointer items-center gap-3">
                    <span class="min-w-0 flex-1 text-xs text-content">{{
                        site ? t(`local.browser.blocker.everywhere`) : t(`local.browser.blocker.all`)
                    }}</span>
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
