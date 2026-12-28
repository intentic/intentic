<!-- WHAT THE + OPENS (2026-12-27): everything a new tab has, listed over the page that is there, which stays as it was. A press
     on a thing opens it in a tab. The end of the same row, Shift, or a drag onto the page puts it beside what is in front
     instead, so where a thing goes is said by the press that picks it and never asked on its own. The field has the keyboard:
     an address typed and Enter is a new tab, as in every browser.
     A second button beside the + was the other way to have this. It would ask where before what, stand next to one that looks
     like it, and be of no use half the time: in a narrow window, and with three side by side. -->
<script setup lang="ts">
import { OWN_BROWSING_PROFILE } from "@intentic/sandbox-contract/schemas/browsing";
import { AnchoredOverlay, Button, ContextMenu, Icon, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { composingKey, isApplePlatform, primaryHeld } from "@intentic/ui/keys";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, useTemplateRef, watch } from "vue";
import type { LocalBrowserBeside, LocalBrowserHost, LocalBrowserRoster, LocalBrowserState } from "../../../app/environments/localHost";
import SandboxPresenceDot from "../../../components/rail/SandboxPresenceDot.vue";
import type { PageMarks } from "../../../features/browsers/bookmarks/bookmarkTree";
import OmniboxRowFace from "../../../features/browsers/omnibox/OmniboxRowFace.vue";
import { useSearchEngineChoice } from "../../../features/browsers/omnibox/searchEngineChoice";
import { useBrowsingHistory } from "../../../features/browsers/omnibox/useBrowsingHistory";
import { useOmniboxField } from "../../../features/browsers/omnibox/useOmniboxField";
import { useSiteIcon } from "../../../features/browsers/siteInfo/siteIcons";
import type { StripCarrier } from "../../../features/browsers/strip/stripCarry";
import { ADD_SANDBOX_PATH } from "../../../models/sandbox/addSandbox";
import { formatChord } from "../../../workbench/commands/keybindings";
import ViewBadgeChip from "../../../workbench/views/ViewBadgeChip.vue";
import { frequentSites } from "../localTabs";
import { appBands, likeOf, ownOf } from "../newTab/tabApps";
import ThisPc from "../newTab/ThisPc.vue";
import { appPath, copyPath, SIGN_IN_PATH } from "../sandboxPaths";
import { hasRoomFor, inFront } from "../split/splitLayout";
import { joinBar } from "../strip/barPanels";
import { useSwitchable } from "../useSwitchable";
import OpenMark from "./OpenMark.vue";
import OpenRow from "./OpenRow.vue";
import { isInFront, isKept, namedThings, openSections, type OpenThing, siteThing, stepOver, thingOfRow } from "./openThings";
import PlaceGlyph from "./PlaceGlyph.vue";
import { useThingCarry } from "./useThingCarry";

const { host, state, roster, marks, anchor, bar, carrier } = defineProps<{
    host: LocalBrowserHost;
    state: LocalBrowserState | undefined;
    /** None beside a rail that holds the sandboxes itself, and until it is known. */
    roster: LocalBrowserRoster | undefined;
    marks: PageMarks;
    /** The +. */
    anchor: HTMLElement | null | undefined;
    /** The strip it is on, as wide as what is under it. */
    bar: HTMLElement | null | undefined;
    /** What has a thing dragged out of here. */
    carrier: StripCarrier<OpenThing>;
}>();
const emit = defineEmits<{
    open: [thing: OpenThing, beside: LocalBrowserBeside | undefined];
    /** A page of the editor's, in a tab. */
    go: [path: string];
    pin: [sandbox: string, on: boolean];
    /** The thing that would come beside what is in front if it were pressed now. */
    aim: [thing: OpenThing | undefined];
}>();

const t = useT();
const isOpen = ref(false);
// What can be done with a thing beyond opening it is in a menu of its own, off this one.
const MENU = `[data-area="menu"]`;
const panel = useTemplateRef<HTMLElement>(`panel`);
const input = ref<HTMLInputElement>();
joinBar(`open`, {
    up: () => isOpen.value,
    // The pointer passing over the bar's signs moves it nowhere: somebody writes in it.
    pressed: () => false,
    show: () => (isOpen.value = true),
    hide: () => (isOpen.value = false),
    surface: () => panel.value,
});

/* WHERE IT CAN GO. */
const width = ref(0);
const front = computed(() => state?.tabs.find((tab) => tab.id === state.active));
const shown = computed(() => inFront(state?.tabs ?? [], state?.active));
const kept = computed(() => isKept(front.value));
const room = computed(() => front.value !== undefined && !kept.value && hasRoomFor(shown.value.length + 1, width.value));
const besideFront = computed(() => {
    const at = shown.value.findIndex((tab) => tab.id === state?.active);
    return room.value ? { columns: shown.value.length + 1, at: at + 1 } : undefined;
});
const besideOf = (thing: OpenThing | undefined): { readonly columns: number; readonly at: number } | undefined => {
    const { opens } = thing ?? {};
    // A tab of another window is gone to where it is.
    const isHere = opens?.kind !== `tab` || state?.tabs.some((tab) => tab.id === opens.id) === true;
    return opens === undefined || !isHere || isInFront(opens, shown.value) ? undefined : besideFront.value;
};
const choose = (thing: OpenThing | undefined, wanted: boolean): void => {
    if (thing === undefined) {
        return;
    }
    const by = front.value?.id;
    isOpen.value = false;
    emit(`open`, thing, wanted && by !== undefined && besideOf(thing) !== undefined ? { by, side: `right` } : undefined);
};
const go = (path: string): void => {
    isOpen.value = false;
    emit(`go`, path);
};

const toPasswords = (): void => {
    isOpen.value = false;
    void host.openPasswords(`kept`);
};

/* WHAT THERE IS. */
const { history, refresh } = useBrowsingHistory(ref(OWN_BROWSING_PROFILE));
const iconOf = useSiteIcon();
const boxes = computed(() => roster?.sandboxes ?? []);
const bands = computed(() => appBands(boxes.value));
const own = computed(() => ownOf(boxes.value));
const ownThere = computed(() => (own.value?.making === undefined ? own.value : undefined));
const ownHasApps = computed(() => bands.value.some((band) => band.box === own.value));
const sections = computed(() => openSections(bands.value, boxes.value, frequentSites(history.value.entries), iconOf));
const things = computed(() => sections.value.flatMap((section) => section.things));
const firstOf = computed(() => sections.value.map((_, nth) => sections.value.slice(0, nth).reduce((sum, section) => sum + section.things.length, 0)));

/* WHAT IS FOUND, as the address bar finds it, by name first. */
const named = computed(() => namedThings(sections.value));
const byName = computed(() => new Map(named.value.map(({ id, thing }) => [id, thing])));
const { switchable, look } = useSwitchable(host, () => state);
const choice = useSearchEngineChoice();
const toSite = (url: string): void => choose(siteThing(url, url, undefined), false);
const field = useOmniboxField({
    value: ref(``),
    editable: ref(true),
    profile: ref(OWN_BROWSING_PROFILE),
    engine: choice.engine,
    tabs: switchable,
    places: named,
    marks: computed(() => marks),
    offering: ref(false),
    opening: true,
    input,
    submit: toSite,
    switchTab: () => {},
    cancel: () => {},
});
const typed = computed(() => field.shown.value.trim() !== ``);
const rows = computed(() => (typed.value ? field.rows.value.map((row) => ({ row, thing: thingOfRow(row, byName.value) })) : []));

/* THE ONE THAT IS PICKED, by the pointer or the arrows. */
const at = ref(-1);
const isPicked = (index: number): boolean => index === (typed.value ? field.highlight.value : at.value);
const picked = computed(() => (typed.value ? rows.value[field.highlight.value]?.thing : things.value[at.value]));
const listId = useId();
const idOf = (index: number): string => `${listId}-${index}`;
const pickedId = computed(() => (picked.value === undefined ? undefined : idOf(typed.value ? field.highlight.value : at.value)));
const list = useTemplateRef<HTMLElement>(`list`);
const reveal = async (): Promise<void> => {
    await nextTick();
    document.getElementById(pickedId.value ?? ``)?.scrollIntoView({ block: `nearest` });
};
// As many to a line as are drawn.
const columnsNow = (): number => {
    const lines = list.value?.querySelector(`[data-things]`);
    return lines === null || lines === undefined ? 1 : Math.max(1, getComputedStyle(lines).gridTemplateColumns.split(` `).length);
};

// Put away with nothing chosen, by the keys that opened it or Escape: the page then has the keyboard back.
let isLeft = false;
const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Escape`) {
        // The overlay's own, which puts this away.
        isLeft = true;
    } else if (event.key === `Enter` && !primaryHeld(event) && !composingKey(event)) {
        event.preventDefault();
        choose(picked.value, event.shiftKey);
    } else if (typed.value) {
        field.onKeydown(event);
        void reveal();
    } else if (event.key.startsWith(`Arrow`)) {
        event.preventDefault();
        at.value = stepOver(
            sections.value.map((section) => section.things.length),
            columnsNow(),
            at.value,
            event.key,
        );
        void reveal();
    }
};
// Shift says so before the press does. Asked of the window: the key may go down while nothing here is pressed.
const isShift = ref(false);
const onShift = (event: KeyboardEvent): void => {
    if (event.key === `Shift`) {
        isShift.value = event.type === `keydown`;
    }
};
let quiet = (): void => {};
const listen = (): void => {
    const heard = new AbortController();
    quiet = () => heard.abort();
    window.addEventListener(`keydown`, onShift, { capture: true, signal: heard.signal });
    window.addEventListener(`keyup`, onShift, { capture: true, signal: heard.signal });
};

/* WHERE IT WOULD STAND, shown on the page itself: asked for by resting on a row's end, or holding Shift. A pointer on its way
   past asks nothing, and one going down the ends of the rows has it stay. */
const COMES_MS = 140;
const GOES_MS = 90;
const isOnEnd = ref(false);
const meant = computed(() => (isOpen.value && (isOnEnd.value || isShift.value) && besideOf(picked.value) !== undefined ? picked.value : undefined));
const aimed = shallowRef<OpenThing>();
let resting: ReturnType<typeof setTimeout> | undefined;
watch(meant, (now) => {
    clearTimeout(resting);
    if (now !== undefined && aimed.value !== undefined) {
        aimed.value = now;
    } else {
        resting = setTimeout(() => (aimed.value = now), now === undefined ? GOES_MS : COMES_MS);
    }
});
watch(aimed, (thing) => emit(`aim`, thing));

const press = useThingCarry({
    bar: () => bar,
    carrier,
    setsOut: () => (isOpen.value = false),
    onBar: (thing) => emit(`open`, thing, undefined),
});

watch(isOpen, async (now) => {
    quiet();
    if (!now) {
        [isShift.value, isOnEnd.value] = [false, false];
        clearTimeout(resting);
        aimed.value = undefined;
        field.onBlur();
        if (isLeft) {
            void host.focusPage();
        }
        return;
    }
    [at.value, isLeft, width.value] = [-1, false, bar?.clientWidth ?? 0];
    listen();
    void refresh();
    void look();
    await nextTick();
    input.value?.focus();
});
// What it hangs over is another now, or the keyboard went elsewhere: it was asked for there.
watch(
    () => state?.active,
    () => (isOpen.value = false),
);
const onFocusOut = ({ relatedTarget }: FocusEvent): void => {
    if (relatedTarget instanceof Element && panel.value?.contains(relatedTarget) !== true && relatedTarget.closest(MENU) === null) {
        isOpen.value = false;
    }
};
onBeforeUnmount(() => {
    quiet();
    clearTimeout(resting);
});

/* WHAT ELSE CAN BE DONE WITH ONE. */
const menu = useTemplateRef<{ show: (event: Event) => void }>(`menu`);
const asked = shallowRef<OpenThing>();
const items = computed((): MenuItem[] => {
    const thing = asked.value;
    if (thing === undefined) {
        return [];
    }
    const { box, app } = thing;
    const more: MenuItem[] = [];
    if (box !== undefined && app === undefined && box.own !== true) {
        const label = box.pinned === true ? t(`local.browser.newTab.unpin`, { name: box.name }) : t(`local.browser.newTab.pin`, { name: box.name });
        more.push({ label, command: () => emit(`pin`, box.id, box.pinned !== true) });
    }
    if (box !== undefined && app !== undefined) {
        const to = ownThere.value;
        if (to !== undefined && box !== to) {
            const path = copyPath(to.id, { from: box.id, pick: [`app:${app.app.name}`] });
            more.push({ label: t(`local.browser.newTab.copyHere`, { app: app.app.name }), command: () => go(path) });
        }
        more.push(
            ...app.elsewhere.map((other) => ({
                label: t(`local.browser.newTab.openThere`, { app: app.app.name, name: other.box.name }),
                command: () => go(appPath(other.box.id, other.app)),
            })),
        );
    }
    return [
        { label: t(`local.browser.opener.open`), command: () => choose(thing, false) },
        ...(besideOf(thing) === undefined ? [] : [{ label: t(`local.browser.tabPlace.beside`), command: () => choose(thing, true) }]),
        ...(more.length === 0 ? [] : [{ separator: true }, ...more]),
    ];
});
const openMenu = (event: MouseEvent, thing: OpenThing): void => {
    asked.value = thing;
    menu.value?.show(event);
};

const waits = ({ box, app }: OpenThing): number => (app === undefined ? (box?.needsYou ?? 0) : 0);
const isMac = isApplePlatform();

defineExpose({
    isOpen,
    /** Opened, or put away again. */
    toggle: () => {
        isLeft = isOpen.value;
        isOpen.value = !isOpen.value;
    },
});
</script>

<template>
    <AnchoredOverlay v-model="isOpen" :anchor="anchor" side="bottom" cross="start" :restore-focus="false" :beside="MENU">
        <div
            ref="panel"
            role="dialog"
            :aria-label="t(`browsers.browsers.newTab`)"
            class="flex w-[min(33rem,calc(100vw-1rem))] flex-col"
            data-opener
            @contextmenu.prevent
            @focusout="onFocusOut"
        >
            <label class="ui-search-band flex h-11 shrink-0 items-center gap-2.5 px-4">
                <Icon name="search" class="ui-search-icon text-xs" />
                <input
                    ref="input"
                    type="text"
                    role="combobox"
                    spellcheck="false"
                    autocomplete="off"
                    autocapitalize="off"
                    enterkeyhint="go"
                    aria-autocomplete="both"
                    aria-expanded="true"
                    :aria-controls="listId"
                    :aria-activedescendant="pickedId"
                    :aria-label="roster ? t(`local.browser.opener.find`) : t(`browsers.browsers.addressPlaceholder`)"
                    :placeholder="roster ? t(`local.browser.opener.find`) : t(`browsers.browsers.addressPlaceholder`)"
                    class="field-bare min-w-0 flex-1 truncate text-sm"
                    @focus="field.onFocus"
                    @blur="field.onBlur"
                    @input="field.onInput"
                    @keydown="onKey"
                />
            </label>

            <!-- A press in the list leaves the keyboard in the field. -->
            <div
                :id="listId"
                ref="list"
                role="listbox"
                :aria-label="t(`browsers.browsers.newTab`)"
                class="@container flex max-h-[min(31rem,64vh)] flex-col gap-3 overflow-y-auto p-2"
                @mousedown.prevent
            >
                <div v-if="typed" class="flex flex-col gap-px">
                    <template v-for="({ row, thing }, index) in rows" :key="row.id">
                        <OpenRow
                            v-if="thing"
                            :id="idOf(index)"
                            :name="thing.face.label"
                            :picked="isPicked(index)"
                            :beside="besideOf(thing)"
                            :wanted="isShift"
                            @hover="field.hover(index)"
                            @open="(beside) => choose(thing, beside)"
                            @aim="(on) => (isOnEnd = on)"
                            @pointerdown="(event: PointerEvent) => press(event, thing)"
                            @contextmenu.prevent="(event: MouseEvent) => openMenu(event, thing)"
                        >
                            <OmniboxRowFace :row="row">
                                <template v-if="row.kind === `place`" #mark><OpenMark :face="thing.face" class="scale-[0.8]" /></template>
                            </OmniboxRowFace>
                        </OpenRow>
                    </template>
                </div>
                <template v-else>
                    <ThisPc
                        v-if="own && !ownHasApps"
                        class="py-3"
                        :box="own"
                        :band="undefined"
                        :like="likeOf(boxes)"
                        :others="boxes.length > 1"
                        :downloads="roster?.downloads"
                        @go="go"
                        @open="(url) => choose(siteThing(url, url, undefined), false)"
                        @passwords="toPasswords"
                    />
                    <!-- Where the sandboxes would be. -->
                    <div v-if="roster && boxes.length === 0" class="flex flex-col items-center gap-3 py-6">
                        <p class="text-sm font-medium text-content">
                            {{ roster.signedIn ? t(`local.browser.newTab.none`) : t(`local.browser.newTab.signedOut`) }}
                        </p>
                        <Button
                            size="small"
                            tier="accent"
                            :label="roster.signedIn ? t(`sandbox.words.addSandbox`) : t(`local.browser.you.signIn`)"
                            @click="go(roster.signedIn ? ADD_SANDBOX_PATH : SIGN_IN_PATH)"
                        />
                    </div>
                    <section
                        v-for="(section, nth) in sections"
                        :key="section.id"
                        class="flex flex-col gap-0.5"
                        role="group"
                        :aria-labelledby="`${listId}-of-${section.id}`"
                    >
                        <header class="flex min-h-7 items-center gap-1.5 px-2.5 text-2xs text-muted">
                            <span :id="`${listId}-of-${section.id}`" class="flex min-w-0 flex-1 items-center gap-1.5">
                                <SandboxLogo
                                    v-if="section.box"
                                    :image="section.box.image ?? null"
                                    :name="section.box.name"
                                    :size="14"
                                    class="shrink-0"
                                />
                                <span class="truncate">{{
                                    section.kind === `sandboxes`
                                        ? t(`shared.sandboxes`)
                                        : section.kind === `sites`
                                          ? t(`local.browser.newTab.sites`)
                                          : section.box?.own
                                            ? t(`local.browser.newTab.onThisPc`)
                                            : section.box?.name
                                }}</span>
                            </span>
                            <Button
                                v-if="section.kind === `sandboxes`"
                                size="small"
                                tier="boring"
                                :label="t(`sandbox.words.addSandbox`)"
                                @click="go(ADD_SANDBOX_PATH)"
                            >
                                <template #icon><Icon name="plus" /></template>
                            </Button>
                        </header>
                        <div class="grid grid-cols-1 gap-x-1 gap-y-px @md:grid-cols-2" data-things>
                            <OpenRow
                                v-for="(thing, index) in section.things"
                                :id="idOf((firstOf[nth] ?? 0) + index)"
                                :key="thing.id"
                                :name="thing.face.label"
                                :picked="isPicked((firstOf[nth] ?? 0) + index)"
                                :beside="besideOf(thing)"
                                :wanted="isShift"
                                @hover="at = (firstOf[nth] ?? 0) + index"
                                @open="(beside) => choose(thing, beside)"
                                @aim="(on) => (isOnEnd = on)"
                                @pointerdown="(event: PointerEvent) => press(event, thing)"
                                @contextmenu.prevent="(event: MouseEvent) => openMenu(event, thing)"
                            >
                                <OpenMark :face="thing.face" />
                                <span class="min-w-0 truncate">{{ thing.face.label }}</span>
                                <span v-if="thing.running" class="size-1.5 shrink-0 rounded-full bg-success" data-running></span>
                                <ViewBadgeChip v-else-if="waits(thing) > 0" :badge="{ count: waits(thing) }" class="shrink-0" />
                                <SandboxPresenceDot v-else-if="thing.box && !thing.app" :presence="thing.box.presence" class="opener-dot shrink-0" />
                            </OpenRow>
                        </div>
                    </section>
                </template>
            </div>

            <!-- The two places, each by the picture the rows have at their end. -->
            <footer class="flex h-9 shrink-0 items-center gap-5 border-t border-line px-4 text-2xs text-muted" @mousedown.prevent>
                <span class="flex items-center gap-1.5">
                    <PlaceGlyph class="text-xs" />
                    {{ kept ? t(`local.browser.opener.here`) : t(`browsers.browsers.newTab`) }}
                    <kbd class="ui-keycap pointer-coarse:hidden">{{ formatChord(`enter`, isMac) }}</kbd>
                </span>
                <span
                    v-if="besideFront"
                    class="flex items-center gap-1.5 transition-colors"
                    :class="aimed || (isShift && picked) ? `text-link` : ``"
                    data-beside
                >
                    <PlaceGlyph class="text-xs" :columns="besideFront.columns" :at="besideFront.at" />
                    {{ t(`local.browser.opener.beside`) }}
                    <kbd class="ui-keycap pointer-coarse:hidden">{{ formatChord(`shift+enter`, isMac) }}</kbd>
                </span>
                <span v-else-if="!kept" class="text-subtle">{{ t(`local.browser.opener.noRoom`) }}</span>
            </footer>
        </div>
    </AnchoredOverlay>
    <ContextMenu ref="menu" :model="items" :min-width="12" @hide="input?.focus()" />
</template>

<style scoped>
/* The dot stands after a name here, not on a logo's corner. */
.opener-dot {
    position: static;
    --icon-rail-mark-size: calc(0.375rem / var(--ui-text-scale));
}
</style>
