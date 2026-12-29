<!-- A PAGE THE READER CANNOT READ, PUT INTO THEIR LANGUAGE on this computer (the app's browser/translate.rs), from the end of the
     address bar as the page's colours are. The sign is there for a page in a language they do not read, and for one that is
     translated: one press puts it into theirs, the next shows it as it was made. The first ever only opens the card, which
     says what has to be fetched, from whom, and how much that is. What they said of a language is found again there, from
     any page, by the browser's menu.
     What translates is this page's to run (translator.ts), so without it none of this is drawn. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Button, Icon, Picker, SegmentedControl, ToggleSwitch, ui } from "@intentic/ui";
import { activeLocale, useT } from "@intentic/ui/i18n";
import { formatBytes } from "@intentic/ui/format";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import type { LocalBrowserHost, LocalBrowserTranslate, LocalBrowserTranslating, LocalBrowserTranslation } from "../../../app/environments/localHost";
import { languageName } from "../../../models/messages/directory";
import { translatePages } from "./translator";

const { host, tab, state, menu } = defineProps<{
    host: Pick<LocalBrowserHost, `translation` | `translate` | `onTranslate` | `translated` | `translationPart`>;
    // The tab in front.
    tab: number | undefined;
    state: LocalBrowserTranslation;
    // What the card opens from where the page has no sign of it.
    menu: HTMLElement | undefined;
}>();

const t = useT();
const button = useTemplateRef<HTMLElement>(`button`);
const shown = ref(false);
const failed = ref<string>();
const page = computed(() => (tab === undefined ? undefined : (state.page ?? undefined)));
const from = computed(() => page.value?.from ?? undefined);
const isOn = computed(() => page.value?.on === true);
const isSigned = computed(() => page.value !== undefined && (page.value.on || page.value.offered || page.value.failed !== null));
const label = computed(() => {
    if (isOn.value) {
        return t(`local.browser.translate.original`);
    }
    return from.value === undefined ? t(`local.browser.translate.title`) : t(`local.browser.translate.into`, { language: languageName(state.to) });
});

const FAILED: Readonly<Record<NonNullable<NonNullable<LocalBrowserTranslation[`page`]>[`failed`]>, () => string>> = {
    network: () => t(`local.browser.translate.failed.network`),
    engine: () => t(`local.browser.translate.failed.engine`),
    long: () => t(`local.browser.translate.failed.long`),
};
const note = computed(() => {
    const now = page.value;
    if (now === undefined || now.from === null) {
        return t(`local.browser.translate.unknown`);
    }
    if (now.came !== null) {
        return t(`local.browser.translate.comes`, { came: formatBytes(now.came), size: formatBytes(now.fetch) });
    }
    if (!now.can) {
        return now.from === state.to ? t(`local.browser.translate.same`) : t(`local.browser.translate.none`);
    }
    if (now.fetch > 0) {
        return t(`local.browser.translate.fetches`, { size: formatBytes(now.fetch) });
    }
    return t(`local.browser.translate.here`);
});
const trouble = computed(() => failed.value ?? (page.value?.failed ? FAILED[page.value.failed]() : undefined));
// A page too long to do at one press is no fault: what was done of it stands, and the rest is a press away.
const isLong = computed(() => failed.value === undefined && page.value?.failed === `long`);

const languages = shallowRef<Awaited<ReturnType<LocalBrowserHost[`translation`]>>>();
const named = (tags: readonly string[]) =>
    tags.map((value) => ({ value, label: languageName(value) })).toSorted((one, other) => one.label.localeCompare(other.label, activeLocale.value));
const froms = computed(() => named(languages.value?.from ?? []));
const tos = computed(() => named((languages.value?.to ?? []).filter((one) => one !== from.value || one === state.to)));

const CHOICES = [`offer`, `always`, `never`] as const;
const choices = computed(() => CHOICES.map((value) => ({ value, label: t(`local.browser.translate.choice.${value}`) })));
// The page's own first, unless it is one they read, then every other they said something of.
const rows = computed(() => {
    const own = from.value === undefined || page.value?.read !== false ? [] : [from.value];
    return [...new Set([...own, ...named(Object.keys(state.choices)).map(({ value }) => value)])];
});
const isListed = computed(() => page.value !== undefined || rows.value.length > 0 || state.kept > 0);

const does = async (act: LocalBrowserTranslate): Promise<void> => {
    failed.value = undefined;
    try {
        await host.translate(act);
    } catch (error) {
        failed.value = errorMessage(error);
    }
};
const turn = (on: boolean): Promise<void> | undefined => (tab === undefined ? undefined : does({ does: on ? `on` : `off`, id: tab }));
const press = (): void => {
    shown.value = true;
    // What has to be fetched first is said before it is.
    if (isOn.value || page.value?.fetch === 0) {
        void turn(!isOn.value);
    }
};
const change = (which: `from` | `to`, language: string | undefined): void => {
    if (tab !== undefined && language !== undefined) {
        void does({ does: which, id: tab, language });
    }
};
const open = (): void => {
    failed.value = undefined;
    shown.value = true;
};
defineExpose({ open, isListed });

let stop: (() => void) | undefined;
onMounted(() => (stop = translatePages(host)));
onBeforeUnmount(() => stop?.());
// What pages are put into is the reader's own language until they say another.
watch(
    activeLocale,
    async (locale) => {
        languages.value = await host.translation(locale).catch((error: unknown) => {
            console.warn(`browser: the languages it translates are not known`, error);
            return undefined;
        });
    },
    { immediate: true },
);
</script>

<template>
    <button
        v-if="isSigned"
        ref="button"
        type="button"
        :class="ui.iconButton({ round: true, on: shown }, `shrink-0`)"
        :aria-pressed="isOn"
        :aria-label="label"
        v-tooltip.bottom="shown ? undefined : label"
        @click="press"
    >
        <Icon name="translate" class="text-2xs" :class="[isOn ? 'text-link' : '', page?.came === null ? '' : 'animate-pulse']" />
    </button>
    <AnchoredOverlay v-model="shown" :anchor="button ?? menu" side="bottom" cross="end">
        <div class="flex w-80 flex-col gap-3 p-3" role="dialog" :aria-label="t(`local.browser.translate.title`)">
            <template v-if="page">
                <label class="flex items-center gap-3" :class="page.can ? 'cursor-pointer' : ''">
                    <span class="min-w-0 flex-1">
                        <span class="block text-xs font-medium text-content">{{ t(`local.browser.translate.title`) }}</span>
                        <span class="block text-2xs text-muted">{{ note }}</span>
                    </span>
                    <ToggleSwitch
                        :model-value="isOn"
                        :disabled="!page.can"
                        :aria-label="t(`local.browser.translate.title`)"
                        @update:model-value="turn"
                    />
                </label>
                <div v-if="page.came !== null" class="h-1 overflow-hidden rounded-full bg-overlay" role="progressbar" :aria-label="note">
                    <div class="h-full bg-link transition-[width]" :style="{ width: `${(100 * page.came) / Math.max(page.fetch, 1)}%` }" />
                </div>
                <div class="flex items-center gap-2">
                    <Picker
                        :model-value="from"
                        :options="froms"
                        :placeholder="t(`local.browser.translate.from`)"
                        :aria-label="t(`local.browser.translate.from`)"
                        class="min-w-0 flex-1"
                        @update:model-value="(language) => change(`from`, language)"
                    />
                    <Icon name="arrow-right" class="shrink-0 text-2xs text-muted" />
                    <Picker
                        :model-value="state.to"
                        :options="tos"
                        :aria-label="t(`local.browser.translate.to`)"
                        class="min-w-0 flex-1"
                        @update:model-value="(language) => change(`to`, language)"
                    />
                </div>
            </template>
            <p v-if="trouble" class="text-2xs" :class="isLong ? 'text-muted' : 'text-danger'" :role="isLong ? 'status' : 'alert'">{{ trouble }}</p>
            <Button v-if="isLong" size="small" tier="accent" :label="t(`local.browser.translate.rest`)" @click="turn(true)" />
            <div v-if="rows.length > 0" class="flex flex-col gap-3" :class="page ? 'border-t border-line pt-3' : ''">
                <div v-for="language in rows" :key="language" class="flex flex-col gap-1.5">
                    <span class="text-2xs text-muted">{{ t(`local.browser.translate.pagesIn`, { language: languageName(language) }) }}</span>
                    <SegmentedControl
                        :model-value="state.choices[language] ?? `offer`"
                        :options="choices"
                        size="xs"
                        stretch
                        :aria-label="t(`local.browser.translate.pagesIn`, { language: languageName(language) })"
                        @update:model-value="(choice: LocalBrowserTranslating) => does({ does: `choose`, language, choice })"
                    />
                </div>
            </div>
            <div v-if="state.kept > 0" class="flex items-center gap-3 border-t border-line pt-3 text-2xs text-muted">
                <span class="min-w-0 flex-1">{{ t(`local.browser.translate.kept`, { size: formatBytes(state.kept) }) }}</span>
                <button type="button" class="cursor-pointer text-link hover:underline" @click="does({ does: `forget` })">
                    {{ t(`ui.action.remove`) }}
                </button>
            </div>
        </div>
    </AnchoredOverlay>
</template>
