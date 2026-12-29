<!-- WHERE THE PERSON WAS (2026-12-28), over the page they are on, which stays as it was: found by a word or two, or by the day,
     and gone to with a press. It used to be a page of its own in the tab's place, so to look back was to leave, and the way
     back was one more thing to find.
     It answers as the + does (opener/OpenPanel.vue): the field has the keyboard, Enter opens, a row's end, Shift or a drag
     puts it beside, and a page that is in a tab already is gone to there.
     OPEN AT ONCE, HOWEVER LONG IT IS: the days are made of the copy the address bar holds already, only what is in sight is
     drawn, and what changed since comes a moment later. -->
<script setup lang="ts">
import { OWN_BROWSING_PROFILE } from "@intentic/sandbox-contract/schemas/browsing";
import { AnchoredOverlay, Button, ContextMenu, EmptyState, Icon, menuGroups, useDevice, useRowWindow } from "@intentic/ui";
import { formatClock, formatDayHeading } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { composingKey, primaryHeld } from "@intentic/ui/keys";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, ref, shallowRef, useId, useTemplateRef, watch } from "vue";
import type { LocalBrowserBeside, LocalBrowserHost, LocalBrowserState } from "../../../app/environments/localHost";
import { siteOf } from "../../../features/browsers/bookmarks/bookmarkTree";
import { CLEAR_SPANS, type ClearSpan } from "../../../features/browsers/history/historyDays";
import { shownAddress } from "../../../features/browsers/omnibox/rank";
import { useBrowsingHistory } from "../../../features/browsers/omnibox/useBrowsingHistory";
import { useSiteIcon } from "../../../features/browsers/siteInfo/siteIcons";
import type { StripCarrier } from "../../../features/browsers/strip/stripCarry";
import OpenLegend from "../opener/OpenLegend.vue";
import OpenRow from "../opener/OpenRow.vue";
import { type OpenThing, siteThing } from "../opener/openThings";
import { useOpener } from "../opener/useOpener";
import { useThingCarry } from "../opener/useThingCarry";
import { useSwitchable } from "../useSwitchable";
import HistoryEntry from "./HistoryEntry.vue";
import { historyDays, historyFound, type HistoryRow, layoutOf, urlsOf, wordsOf } from "./historyRows";

const { host, state, anchor, bar, carrier } = defineProps<{
    host: LocalBrowserHost;
    state: LocalBrowserState | undefined;
    /** The browser's menu. */
    anchor: HTMLElement | null | undefined;
    /** The strip, as wide as what is under it. */
    bar: HTMLElement | null | undefined;
    /** What has a page dragged out of here. */
    carrier: StripCarrier<OpenThing>;
}>();
const emit = defineEmits<{
    open: [thing: OpenThing, beside: LocalBrowserBeside | undefined];
    /** The page that would come beside what is in front if it were pressed now. */
    aim: [thing: OpenThing | undefined];
}>();

const t = useT();
const isOpen = ref(false);
const panel = useTemplateRef<HTMLElement>(`panel`);
const input = useTemplateRef<HTMLInputElement>(`input`);

/* WHAT IS LISTED. */
const { history, refresh, forget } = useBrowsingHistory(ref(OWN_BROWSING_PROFILE));
const { switchable, look } = useSwitchable(host, () => state);
const iconOf = useSiteIcon();
const search = ref(``);
const words = computed(() => wordsOf(search.value));
// The same one until a page of it changes: asked for anew each time it opens, it is mostly as it was.
const pages = computed(() => history.value.prepared);
const all = computed(() => historyDays(pages.value));
const days = computed(() => (words.value.length === 0 ? all.value : historyFound(pages.value, words.value)));
const now = ref(Date.now());
// As wide as a time is in the reader's own way to write one: 22:44, or 10:44 PM.
const clock = computed(() => `${formatClock(new Date(2000, 0, 1, 22, 44).getTime()).length}ch`);

/* WHERE EACH STANDS: a day's name over its first page. */
const HEAD_REM = 2;
const ROW_REM = 2.25;
const TOUCHED_ROW_REM = 2.75;
const { coarse } = useDevice();
const rem = ref(16);
const head = computed(() => HEAD_REM * rem.value);
const line = computed(() => (coarse.value ? TOUCHED_ROW_REM : ROW_REM) * rem.value);
const layout = computed(() => layoutOf(days.value, head.value, line.value));
const count = computed(() => layout.value.count);
const scroller = ref<HTMLElement>();
const { first, last, total, onScroll, toTop } = useRowWindow(scroller, () => layout.value);
// The days in sight, each with those of its rows that are.
const painted = computed(() =>
    layout.value.days
        .filter(({ from, to }) => from < last.value && to > first.value)
        .map((day) => {
            const start = Math.max(day.from, first.value);
            return {
                ...day,
                height: head.value + day.count * line.value,
                shown: day
                    .rows()
                    .slice(start - day.from, last.value - day.from)
                    .map((row, nth) => ({
                        row,
                        index: start + nth,
                        top: head.value + (start + nth - day.from) * line.value,
                    })),
            };
        }),
);
// As tall as all of it asks for, up to a point, and no less while it is searched.
const LEAST_REM = 9;
const tall = computed(() => Math.max(LEAST_REM * rem.value, layoutOf(all.value, head.value, line.value).total));

/* THE ONE THAT IS PICKED, by the pointer or the arrows. */
const at = ref(-1);
const listId = useId();
const idOf = (index: number): string => `${listId}-${index}`;
const tabOf = computed(() => {
    const front = state?.tabs.find((tab) => tab.id === state.active);
    return new Map([
        ...switchable.value.map(({ url, pageId }) => [url, Number(pageId)] as const),
        ...(front === undefined ? [] : [[front.url, front.id] as const]),
    ]);
});
const isBehind = ({ latest: { url } }: HistoryRow): boolean => tabOf.value.has(url) && tabOf.value.get(url) !== state?.active;
const thingOf = ({ latest: { url, title } }: HistoryRow): OpenThing => {
    const thing = siteThing(url, title ?? shownAddress(url), iconOf(url));
    const id = tabOf.value.get(url);
    return id === undefined ? thing : { ...thing, opens: { kind: `tab`, id } };
};
const picked = computed(() => layout.value.rowAt(at.value));
const { kept, besideFront, besideOf, choose, isShift, isOnEnd, aimed } = useOpener({
    state: () => state,
    bar: () => bar,
    isOpen,
    picked: () => (picked.value === undefined ? undefined : thingOf(picked.value)),
    open: (thing, beside) => emit(`open`, thing, beside),
    aim: (thing) => emit(`aim`, thing),
});
const press = useThingCarry({
    bar: () => bar,
    carrier,
    setsOut: () => (isOpen.value = false),
    onBar: (thing) => emit(`open`, thing, undefined),
});
const bottomOf = (index: number): number => {
    const top = layout.value.offsetOf(index);
    // A day's first has the day's name over it.
    return top + line.value + (layout.value.days.some(({ from }) => from === index) ? head.value : 0);
};
// Clear of the day's name, which stays at the top while its pages go by.
const pick = async (index: number): Promise<void> => {
    at.value = Math.min(Math.max(index, 0), count.value - 1);
    const view = scroller.value;
    if (view === undefined || at.value < 0) {
        return;
    }
    const foot = bottomOf(at.value);
    const top = foot - line.value - head.value;
    if (view.scrollTop > top || view.scrollTop < foot - view.clientHeight) {
        view.scrollTop = view.scrollTop > top ? top : foot - view.clientHeight;
        onScroll();
    }
    await nextTick();
};
watch(words, (searched) => {
    at.value = searched.length === 0 ? -1 : 0;
    // The row it was the end of may be gone from under the pointer, which leaves nothing then.
    isOnEnd.value = false;
    toTop();
});

/* WHAT IS FORGOTTEN. */
const remove = (row: HistoryRow | undefined): void => {
    if (row !== undefined) {
        void forget({ kind: `urls`, urls: [...urlsOf(row)] });
        at.value = Math.min(at.value, count.value - 1);
    }
};
const clearing = ref<`asked` | `sure`>();
const foot = useTemplateRef<HTMLElement>(`foot`);
// The keyboard goes on where it was: in the field, or on what takes the pressed button's place.
const ask = async (what: typeof clearing.value): Promise<void> => {
    const isInField = document.activeElement === input.value;
    clearing.value = what;
    await nextTick();
    (what === undefined || isInField ? input.value : foot.value?.querySelector(`button`))?.focus();
};
const clear = (span: ClearSpan): void => {
    const to = Date.now() + 1;
    void forget(span === `all` ? { kind: `all` } : { kind: `range`, from: to - CLEAR_SPANS[span], to });
    void ask(undefined);
};
const SPANS = computed(() => [
    { label: t(`browsers.history.clearHour`), clear: () => clear(`hour`) },
    { label: t(`browsers.history.clearDay`), clear: () => clear(`day`) },
    { label: t(`browsers.history.clearWeek`), clear: () => clear(`week`) },
    { label: t(`browsers.history.clearAll`), clear: () => void ask(`sure`) },
]);

/* THE KEYBOARD. */
// Put away with nothing chosen, by the keys that opened it or Escape: the page then has the keyboard back.
let isLeft = false;
const page = (): number => Math.max(1, Math.floor((scroller.value?.clientHeight ?? 0) / line.value) - 1);
const onKey = (event: KeyboardEvent): void => {
    if (composingKey(event) || primaryHeld(event)) {
        return;
    }
    const goes = { ArrowDown: 1, ArrowUp: -1, PageDown: page(), PageUp: -page() }[event.key];
    if (goes !== undefined) {
        event.preventDefault();
        void pick(at.value + goes);
    } else if (event.key === `Enter`) {
        event.preventDefault();
        choose(picked.value === undefined ? undefined : thingOf(picked.value), event.shiftKey);
    } else if (event.key === `Delete` && event.shiftKey && picked.value !== undefined) {
        event.preventDefault();
        remove(picked.value);
    }
};
const onEscape = (event: KeyboardEvent): void => {
    if (clearing.value === undefined) {
        // The overlay's own, which puts this away.
        isLeft = true;
        return;
    }
    event.stopPropagation();
    void ask(undefined);
};

watch(isOpen, async (isUp) => {
    if (!isUp) {
        if (isLeft) {
            void host.focusPage();
        }
        return;
    }
    [search.value, at.value, clearing.value, isLeft, now.value] = [``, -1, undefined, false, Date.now()];
    rem.value = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    void refresh();
    void look();
    await nextTick();
    input.value?.focus();
});
// The keyboard went elsewhere, and not to a menu of this: it was asked for there.
const MENU = `[data-area="menu"]`;
const onFocusOut = ({ relatedTarget }: FocusEvent): void => {
    if (relatedTarget instanceof Element && panel.value?.contains(relatedTarget) !== true && relatedTarget.closest(MENU) === null) {
        isOpen.value = false;
    }
};

/* WHAT ELSE CAN BE DONE WITH ONE. */
const menu = useTemplateRef<{ show: (event: Event) => void }>(`menu`);
const asked = shallowRef<HistoryRow>();
const items = computed((): MenuItem[] => {
    const row = asked.value;
    if (row === undefined) {
        return [];
    }
    const thing = thingOf(row);
    const site = siteOf(row.latest.url);
    const ofSite = (): string[] => history.value.entries.filter(({ url }) => siteOf(url) === site).map(({ url }) => url);
    return menuGroups(
        [
            { label: t(`local.browser.opener.open`), icon: `arrow-up-right`, command: () => choose(thing, false) },
            ...(besideOf(thing) === undefined ? [] : [{ label: t(`local.browser.tabPlace.beside`), icon: `split-columns`, command: () => choose(thing, true) }]),
            { label: t(`local.browser.history.moreFrom`, { site }), icon: `search`, command: () => (search.value = site) },
        ],
        [
            { label: t(`browsers.omnibox.remove`), icon: `times`, command: () => remove(row) },
            { label: t(`local.browser.history.removeSite`, { site }), icon: `trash`, danger: true, command: () => void forget({ kind: `urls`, urls: ofSite() }) },
        ],
    );
});
const openMenu = (event: MouseEvent, row: HistoryRow): void => {
    asked.value = row;
    menu.value?.show(event);
};

defineExpose({
    /** Opened, or put away again. */
    toggle: () => {
        isLeft = isOpen.value;
        isOpen.value = !isOpen.value;
    },
});
</script>

<template>
    <AnchoredOverlay v-model="isOpen" :anchor="anchor" side="bottom" cross="end" :restore-focus="false" :beside="MENU">
        <div
            ref="panel"
            role="dialog"
            :aria-label="t(`browsers.history.title`)"
            class="flex w-[min(36rem,calc(100vw-1rem))] flex-col"
            data-opener
            @contextmenu.prevent
            @focusout="onFocusOut"
            @keydown.esc="onEscape"
        >
            <label class="ui-search-band flex h-11 shrink-0 items-center gap-2.5 px-4">
                <Icon name="search" class="ui-search-icon text-xs" />
                <input
                    ref="input"
                    v-model="search"
                    type="text"
                    role="combobox"
                    spellcheck="false"
                    autocomplete="off"
                    autocapitalize="off"
                    enterkeyhint="go"
                    aria-expanded="true"
                    :aria-controls="listId"
                    :aria-activedescendant="picked ? idOf(at) : undefined"
                    :aria-label="t(`browsers.history.search`)"
                    :placeholder="t(`browsers.history.search`)"
                    class="field-bare min-w-0 flex-1 truncate text-sm"
                    @keydown="onKey"
                />
            </label>

            <!-- A press in the list leaves the keyboard in the field. -->
            <div
                :id="listId"
                ref="scroller"
                role="listbox"
                data-keeps-size
                :aria-label="t(`browsers.history.title`)"
                class="@container scrollbar-stable overflow-y-auto overscroll-contain bg-(--ui-anchored-fill,var(--color-card)) px-2 contain-strict"
                :style="{ height: `min(${tall}px, 38rem, 100vh - 13rem)`, '--clock': clock }"
                @scroll.passive="onScroll"
                @mousedown.prevent
            >
                <div v-if="count > 0" class="relative" :style="{ height: `${total}px` }">
                    <section
                        v-for="day in painted"
                        :key="day.day"
                        class="absolute inset-x-0"
                        role="group"
                        :aria-labelledby="`${listId}-of-${day.day}`"
                        :style="{ top: `${day.top}px`, height: `${day.height}px` }"
                    >
                        <h3
                            :id="`${listId}-of-${day.day}`"
                            class="sticky top-0 z-1 flex items-center bg-(--ui-anchored-fill,var(--color-card)) px-2.5 text-2xs font-normal text-muted"
                            :style="{ height: `${head}px` }"
                        >
                            {{ formatDayHeading(day.day, now) }}
                        </h3>
                        <OpenRow
                            v-for="{ row, index, top } in day.shown"
                            :id="idOf(index)"
                            :key="row.latest.url"
                            :name="row.latest.title ?? row.latest.url"
                            :picked="index === at"
                            :beside="besideOf(thingOf(row))"
                            :wanted="isShift"
                            class="absolute inset-x-0"
                            :style="{ top: `${top}px`, height: `${line}px` }"
                            @hover="at = index"
                            @open="(beside) => choose(thingOf(row), beside)"
                            @aim="(on) => (isOnEnd = on)"
                            @pointerdown="(event: PointerEvent) => press(event, thingOf(row))"
                            @contextmenu.prevent="(event: MouseEvent) => openMenu(event, row)"
                        >
                            <HistoryEntry :row="row" :icon="iconOf(row.latest.url)" :words="words" :open="isBehind(row)" @remove="remove(row)" />
                        </OpenRow>
                    </section>
                </div>
                <EmptyState
                    v-else-if="history.loaded"
                    class="h-full"
                    icon="history"
                    :title="words.length === 0 ? t(`browsers.history.empty`) : t(`browsers.history.noMatch`, { query: search.trim() })"
                />
            </div>

            <footer
                v-if="all.length > 0"
                ref="foot"
                class="flex min-h-10 shrink-0 flex-wrap items-center gap-y-1 border-t border-line py-1.5 pr-2 pl-4 text-2xs text-muted"
                :class="clearing === undefined ? `gap-x-5` : `gap-x-1`"
                @mousedown.prevent
            >
                <template v-if="clearing === undefined">
                    <OpenLegend :kept="kept" :beside="besideFront" :lit="aimed !== undefined || (isShift && picked !== undefined)" />
                    <Button class="ml-auto" size="small" tier="quiet" :label="t(`browsers.history.clear`)" @click="ask(`asked`)" />
                </template>
                <template v-else>
                    <span class="mr-auto text-content">{{
                        clearing === `sure` ? t(`browsers.history.confirmAll`) : t(`browsers.history.clear`)
                    }}</span>
                    <span class="flex items-center gap-1" :class="clearing === `asked` ? `max-sm:order-last max-sm:basis-full` : ``">
                        <template v-if="clearing === `asked`">
                            <Button v-for="span in SPANS" :key="span.label" size="small" tier="boring" :label="span.label" @click="span.clear" />
                        </template>
                        <Button v-else size="small" tier="accent" tone="danger" :label="t(`browsers.history.clear`)" @click="clear(`all`)" />
                    </span>
                    <Button size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="ask(undefined)" />
                </template>
            </footer>
        </div>
    </AnchoredOverlay>
    <ContextMenu ref="menu" :model="items" :min-width="12" @hide="input?.focus()" />
</template>
