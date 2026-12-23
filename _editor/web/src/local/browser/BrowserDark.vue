<!-- WHETHER THIS SITE IS SHOWN IN THE DARK, at the end of the address bar as the star is and pressed as it is: one press turns
     the page there and then (the app's browser/looks.rs), and the card that comes with it is where the rest is chosen, what
     every other light site does. A site with a dark look of its own says so, and turned off shows its light one. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Icon, SegmentedControl, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import type { LocalBrowserDark, LocalBrowserHost, LocalBrowserLook } from "../../app/environments/localHost";
import { siteName } from "../../features/browsers/siteInfo/permissionWords";

const { host, url, look, when, menu } = defineProps<{
    host: Pick<LocalBrowserHost, `dark` | `darkSite`>;
    // The page in front, when it is a web page.
    url: string | undefined;
    // How it looks now; not known until it has come.
    look: LocalBrowserLook | undefined;
    when: LocalBrowserDark;
    // What the card opens from where there is no page to turn.
    menu: HTMLElement | undefined;
}>();

const t = useT();
const button = useTemplateRef<HTMLElement>(`button`);
const shown = ref(false);
const failed = ref<string>();
const site = computed(() => (url === undefined || !/^https?:/.test(url) ? undefined : siteName(new URL(url).origin)));
const isDark = computed(() => look !== undefined && look !== `off`);
const label = computed(() => (isDark.value ? t(`local.browser.dark.turnOff`) : t(`local.browser.dark.turnOn`)));
const note = computed(() => (look === `own` ? t(`local.browser.dark.own`) : look === `ours` ? t(`local.browser.dark.ours`) : t(`local.browser.dark.asMade`)));
const choices = computed(() => [
    { value: `never` as const, label: t(`local.browser.dark.never`) },
    { value: `app` as const, label: t(`local.browser.dark.app`) },
    { value: `always` as const, label: t(`local.browser.dark.always`) },
]);

const change = async (made: Promise<void>): Promise<void> => {
    failed.value = undefined;
    try {
        await made;
    } catch (error) {
        failed.value = errorMessage(error);
    }
};
const turn = (on: boolean): Promise<void> => change(host.darkSite(on));
const press = (): void => {
    shown.value = true;
    void turn(!isDark.value);
};
const open = (): void => {
    failed.value = undefined;
    shown.value = true;
};
defineExpose({ open });
</script>

<template>
    <button
        v-if="site"
        ref="button"
        type="button"
        :class="ui.iconButton({ round: true, on: shown }, `shrink-0`)"
        :aria-pressed="isDark"
        :aria-label="label"
        v-tooltip.bottom="shown ? undefined : label"
        @click="press"
    >
        <Icon :name="isDark ? `moon-fill` : `moon`" class="text-2xs" :class="isDark ? 'text-link' : ''" />
    </button>
    <AnchoredOverlay v-model="shown" :anchor="button ?? menu" side="bottom" cross="end">
        <div class="flex w-72 flex-col gap-3 p-3" role="dialog" :aria-label="t(`local.browser.dark.title`)">
            <label v-if="site" class="flex cursor-pointer items-center gap-3">
                <span class="min-w-0 flex-1">
                    <span class="block truncate text-xs font-medium text-content">{{ site }}</span>
                    <span class="block text-2xs text-muted">{{ note }}</span>
                </span>
                <ToggleSwitch :model-value="isDark" :aria-label="t(`local.browser.dark.turnOn`)" @update:model-value="turn" />
            </label>
            <div class="flex flex-col gap-1.5" :class="site ? 'border-t border-line pt-3' : ''">
                <span class="text-2xs text-muted">{{ site ? t(`local.browser.dark.others`) : t(`local.browser.dark.all`) }}</span>
                <SegmentedControl
                    :model-value="when"
                    :options="choices"
                    size="xs"
                    stretch
                    :aria-label="t(`local.browser.dark.all`)"
                    @update:model-value="(chosen: LocalBrowserDark) => change(host.dark(chosen))"
                />
            </div>
            <p v-if="failed" class="text-2xs text-danger" role="alert">{{ failed }}</p>
        </div>
    </AnchoredOverlay>
</template>
