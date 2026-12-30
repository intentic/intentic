<!-- WHAT THE + OPENS (2026-12-27): everything a new tab has, listed over the page that is there, which stays as it was. A press
     on a thing opens it in a tab. The end of the same row, Shift, or a drag onto the page puts it beside what is in front
     instead, so where a thing goes is said by the press that picks it and never asked on its own. The field has the keyboard:
     an address typed and Enter is a new tab, as in every browser.
     A second button beside the + was the other way to have this. It would ask where before what, stand next to one that looks
     like it, and be of no use half the time: in a narrow window, and with three side by side. -->
<script setup lang="ts">
import { OWN_BROWSING_PROFILE } from "@intentic/sandbox-contract/schemas/browsing";
import { AnchoredOverlay, Button, ContextMenu, foldRows, Icon, menuGroups, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { composingKey, primaryHeld } from "@intentic/ui/keys";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, ref, shallowRef, useId, useTemplateRef, watch } from "vue";
import type { LocalBrowserBeside, LocalBrowserHost, LocalBrowserRoster, LocalBrowserState } from "../../../app/environments/localHost";
import { hasSystemSettings, openSystemSettings } from "../../../app/environments/osScreen";
import SandboxPresenceDot from "../../../components/rail/SandboxPresenceDot.vue";
import type { PageMarks } from "../../../features/browsers/bookmarks/bookmarkTree";
import OmniboxRowFace from "../../../features/browsers/omnibox/OmniboxRowFace.vue";
import { useSearchEngineChoice } from "../../../features/browsers/omnibox/searchEngineChoice";
import { useBrowsingHistory } from "../../../features/browsers/omnibox/useBrowsingHistory";
import { useOmniboxField } from "../../../features/browsers/omnibox/useOmniboxField";
import { useSiteIcon } from "../../../features/browsers/siteInfo/siteIcons";
import type { StripCarrier } from "../../../features/browsers/strip/stripCarry";
import { ADD_SANDBOX_PATH } from "../../../models/sandbox/addSandbox";
import ViewBadgeChip from "../../../workbench/views/ViewBadgeChip.vue";
import type { BrowserCommand } from "../browserCommands";
import { frequentSites } from "../localTabs";
import { appBands, likeOf, ownOf } from "../newTab/tabApps";
import ThisPc from "../newTab/ThisPc.vue";
import { appPath, copyPath, getAppsPath, SIGN_IN_PATH } from "../sandboxPaths";
import { joinBar } from "../strip/barPanels";
import { useSwitchable } from "../useSwitchable";
import OpenLegend from "./OpenLegend.vue";
import OpenMark from "./OpenMark.vue";
import OpenRow from "./OpenRow.vue";
import { folderThings, namedThings, type OpenSection, openSections, type OpenThing, placeThings, siteThing, stepOver, thingOfRow } from "./openThings";
import { useOpener } from "./useOpener";
import { useThingCarry } from "./useThingCarry";

const { host, state, roster, marks, commands, anchor, bar, carrier } = defineProps<{
    host: LocalBrowserHost;
    state: LocalBrowserState | undefined;
    /** None beside a rail that holds the sandboxes itself, and until it is known. */
    roster: LocalBrowserRoster | undefined;
    marks: PageMarks;
    commands: readonly BrowserCommand[];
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
    /** Show the desktop (empty tab, reused on Intentic OS). */
    desktop: [];
    /** Open an empty new tab. */
    newTab: [];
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

const go = (path: string): void => {
    isOpen.value = false;
    emit(`go`, path);
};

const toSettings = (): void => {
    isOpen.value = false;
    openSystemSettings();
};

const toPasswords = (): void => {
    isOpen.value = false;
    void host.openPasswords(`kept`);
};

const toMain = (): void => {
    isOpen.value = false;
    if (state?.screen === true) {
        emit(`desktop`);
    } else {
        emit(`newTab`);
    }
};

/* WHAT THERE IS. */
const { history, refresh } = useBrowsingHistory(ref(OWN_BROWSING_PROFILE));
const iconOf = useSiteIcon();
const boxes = computed(() => roster?.sandboxes ?? []);
const bands = computed(() => appBands(boxes.value));
const own = computed(() => ownOf(boxes.value));
const ownThere = computed(() => (own.value?.making === undefined ? own.value : undefined));
const ownHasApps = computed(() => bands.value.some((band) => band.box === own.value));
// Until it has an app its places are what is drawn of this PC, as large as on a new tab (ThisPc.vue); from then on they are
// rows over the apps. They were gone from here with the first app until 2026-12-29, and the way to a folder with them.
const places = computed(() =>
    ownThere.value !== undefined && ownHasApps.value
        ? placeThings(ownThere.value, roster?.downloads, { files: t(`shared.files`), downloads: t(`browsers.tools.downloads`) })
        : [],
);
const sections = computed(() => openSections(bands.value, boxes.value, frequentSites(history.value.entries), iconOf, places.value));
const things = computed(() => sections.value.flatMap((section) => section.things));
const firstOf = computed(() => sections.value.map((_, nth) => sections.value.slice(0, nth).reduce((sum, section) => sum + section.things.length, 0)));

/* WHAT IS FOUND, as the address bar finds it, by name first. */
const named = computed(() => namedThings(sections.value, ownThere.value === undefined ? [] : folderThings(ownThere.value, t(`shared.files`))));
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
    commands: computed(() => commands),
    marks: computed(() => marks),
    offering: ref(false),
    opening: true,
    returning: true,
    input,
    submit: toSite,
    switchTab: () => {},
    run: ({ id }) => {
        isOpen.value = false;
        commands.find((one) => one.id === id)?.run();
    },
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
        const row = typed.value ? rows.value[field.highlight.value] : undefined;
        if (row !== undefined && row.thing === undefined) {
            field.choose(row.row);
        } else {
            choose(picked.value, event.shiftKey);
        }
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

/* WHERE IT CAN GO. */
const { kept, besideFront, besideOf, choose, isShift, isOnEnd, aimed } = useOpener({
    state: () => state,
    bar: () => bar,
    isOpen,
    picked: () => picked.value,
    open: (thing, beside) => emit(`open`, thing, beside),
    aim: (thing) => emit(`aim`, thing),
});

const press = useThingCarry({
    bar: () => bar,
    carrier,
    setsOut: () => (isOpen.value = false),
    onBar: (thing) => emit(`open`, thing, undefined),
});

watch(isOpen, async (now) => {
    if (!now) {
        field.onBlur();
        if (isLeft) {
            void host.focusPage();
        }
        return;
    }
    [at.value, isLeft] = [-1, false];
    void refresh();
    void look();
    await nextTick();
    input.value?.focus();
});
// The keyboard went elsewhere: it was asked for there.
const onFocusOut = ({ relatedTarget }: FocusEvent): void => {
    if (relatedTarget instanceof Element && panel.value?.contains(relatedTarget) !== true && relatedTarget.closest(MENU) === null) {
        isOpen.value = false;
    }
};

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
        more.push({ label, icon: `pin`, command: () => emit(`pin`, box.id, box.pinned !== true) });
    }
    if (box !== undefined && app !== undefined) {
        const to = ownThere.value;
        if (to !== undefined && box !== to) {
            const path = copyPath(to.id, { from: box.id, pick: [`app:${app.app.name}`] });
            more.push({ label: t(`local.browser.newTab.copyHere`, { app: app.app.name }), icon: `copy`, command: () => go(path) });
        }
        more.push(
            ...foldRows(
                { label: t(`browsers.browsers.openIn`), icon: `box` },
                app.elsewhere.map((other) => ({
                    label: app.elsewhere.length > 1 ? other.box.name : t(`local.browser.newTab.openThere`, { app: app.app.name, name: other.box.name }),
                    icon: `box`,
                    command: () => go(appPath(other.box.id, other.app)),
                })),
            ),
        );
    }
    return menuGroups(
        [
            { label: t(`local.browser.opener.open`), icon: `arrow-up-right`, command: () => choose(thing, false) },
            ...(besideOf(thing) === undefined ? [] : [{ label: t(`local.browser.tabPlace.beside`), icon: `split-columns`, command: () => choose(thing, true) }]),
        ],
        more,
    );
});
const openMenu = (event: MouseEvent, thing: OpenThing): void => {
    asked.value = thing;
    menu.value?.show(event);
};

const hint = computed(() => {
    if (roster === undefined) {
        return t(`browsers.browsers.addressPlaceholder`);
    }
    return ownThere.value === undefined ? t(`local.browser.opener.find`) : t(`local.browser.opener.findOnPc`);
});

const nameOf = ({ kind, box }: OpenSection): string | undefined => {
    switch (kind) {
        case `places`:
            return t(`local.browser.opener.places`);
        case `sandboxes`:
            return t(`shared.sandboxes`);
        case `sites`:
            return t(`local.browser.newTab.sites`);
        case `apps`:
            return box?.own === true ? t(`local.browser.newTab.onThisPc`) : box?.name;
    }
};

const waits = ({ box, app }: OpenThing): number => (app === undefined ? (box?.needsYou ?? 0) : 0);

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
                    :aria-label="hint"
                    :placeholder="hint"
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
                        <OpenRow
                            v-else
                            :id="idOf(index)"
                            :name="row.fill"
                            :picked="isPicked(index)"
                            :beside="undefined"
                            :wanted="false"
                            @hover="field.hover(index)"
                            @open="field.choose(row)"
                        >
                            <OmniboxRowFace :row="row" />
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
                                <span class="truncate">{{ nameOf(section) }}</span>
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
                            <template v-else-if="section.box?.own">
                                <Button v-if="hasSystemSettings()" size="small" tier="boring" :label="t(`shared.settings`)" @click="toSettings">
                                    <template #icon><Icon name="cog" /></template>
                                </Button>
                                <Button size="small" tier="boring" :label="t(`run.apps.getApps`)" @click="go(getAppsPath(section.box.id))">
                                    <template #icon><Icon name="plus" /></template>
                                </Button>
                            </template>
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
                                <span v-if="thing.within" class="min-w-0 truncate text-muted">{{ thing.within }}</span>
                                <span v-if="thing.running" :class="ui.dot({ tone: `success` })" data-running></span>
                                <ViewBadgeChip v-else-if="waits(thing) > 0" :badge="{ count: waits(thing) }" class="shrink-0" />
                                <SandboxPresenceDot v-else-if="thing.box && !thing.app" :presence="thing.box.presence" class="opener-dot shrink-0" />
                            </OpenRow>
                        </div>
                    </section>
                </template>
            </div>

            <footer class="flex min-h-9 shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-t border-line py-1 pl-4 pr-2 text-2xs text-muted" @mousedown.prevent>
                <OpenLegend :kept="kept" :beside="besideFront" :lit="aimed !== undefined || (isShift && picked !== undefined)" />
                <Button
                    v-if="!kept && state?.private !== true"
                    class="ml-auto"
                    size="small"
                    tier="quiet"
                    :label="t(state?.screen === true ? `shared.desktop` : `local.browser.opener.emptyTab`)"
                    @click="toMain"
                >
                    <template #icon><Icon :name="state?.screen === true ? `screen` : `plus`" /></template>
                </Button>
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
