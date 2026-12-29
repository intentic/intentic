<!-- THE APPS OF THE READER'S OWN REPOSITORIES, on a pane of glass at the head of the Apps view: an icon each, in the columns
     the installed programs stand in below it, told from those by the glass they lie on and are made of. What fell over is
     said in words along its top, since the number that led here is about that; then what is up, then the rest. Resting on an
     icon, or pressing it, opens its card (OwnAppCard.vue), where one press runs it on whichever computer: a press on the icon
     itself never starts one, since what these start can take an hour or write over a disk. -->
<script setup lang="ts">
import type { ViewBadge } from "@intentic/extension-api";
import { AnchoredOverlay, BottomSheet, Icon, Section, type Signal, toneFill, ui, useDevice, useHoverIntent } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, nextTick, ref, shallowRef, watch } from "vue";
import AppIcon from "../apps/AppIcon.vue";
import { placeGlyph, placeName } from "../apps/appWords";
import { ICON_GRID, ICON_SIZE } from "../apps/iconGrid";
import { APPS_STATE } from "../apps/useNativeApps";
import RunBadge from "../RunBadge.vue";
import { provenanceOf, SANDBOX } from "../runRows";
import OwnAppCard from "./OwnAppCard.vue";
import { type AppSpot, inPlace, type OwnApp, spotFailed, spotRuns } from "./ownApps";
import OwnMark from "./OwnMark.vue";

const t = useT();

const { apps, every, at, badge, showRepo, fold } = defineProps<{
    /** What the page shows of them, in order. */
    apps: readonly OwnApp[];
    /** All of them, so a card up over an app that has just left the page still says what it does. */
    every: readonly OwnApp[];
    /** The place the page is about, which an icon then need not name. */
    at: string | undefined;
    /** The number its row in the index has. */
    badge: ViewBadge | undefined;
    /** Every repository is shown: an icon at rest names its own. */
    showRepo: boolean;
    /** The page holds more than these: a long tail of what could start waits for a press. */
    fold: boolean;
}>();

const { mobile } = useDevice();
const native = inject(APPS_STATE, undefined);

/* ---- What an icon says ------------------------------------------------------------------------------------------ */

const nameOf = ({ item }: AppSpot): string => item.row?.name ?? item.run?.name ?? item.key;
const POINTS: Partial<Record<AppSpot[`item`][`state`], Signal>> = { running: `success`, unknown: `warning`, starting: `info`, failed: `danger` };

// A job at work ends by itself, as a build does: both turn, where a program that is up only is.
const onItsWay = ({ item }: AppSpot): boolean => item.state === `starting` || (item.state === `running` && item.row?.job === true);
const cornerOf = (spot: AppSpot) => {
    if (spotFailed(spot)) {
        return { icon: `exclamation-circle`, tone: `danger` } as const;
    }
    // Work has landed since its build: a Restart brings it.
    return spotRuns(spot) && provenanceOf(spot.item.run)?.stale === true ? ({ icon: `refresh`, tone: `warning` } as const) : undefined;
};
// Up somewhere, an icon says where; at rest, whose it is. On one place's page the page says where already.
const noteOf = ({ spots }: OwnApp): string | undefined => {
    const going = spots.filter((spot) => (spotRuns(spot) || spotFailed(spot)) && (at === undefined || spot.place === at));
    const [only] = going;
    if (only === undefined) {
        return showRepo ? spots[0].item.repo : undefined;
    }
    if (at !== undefined) {
        return undefined;
    }
    return going.length === 1 ? placeName(only.place) : t(`run.view.onPlaces`, { count: going.length }, going.length);
};
const saidOf = ({ item }: AppSpot): string => {
    switch (item.state) {
        case `failed`:
            return t(`run.view.failed`);
        case `starting`:
            return t(`run.view.starting`);
        case `unknown`:
            return t(`run.view.mayBeRunning`);
        case `running`:
            return item.row?.job === true ? t(`run.view.working`) : t(`run.view.running`);
        case `done`:
            return t(`run.view.done`);
        case `idle`:
            return ``;
    }
};
const labelOf = ({ spots: [lead] }: OwnApp): string => [nameOf(lead), saidOf(lead), placeName(lead.place)].filter((part) => part !== ``).join(`, `);

const icons = computed(() =>
    shown.value.map((app) => {
        const [lead] = app.spots;
        return {
            app,
            name: nameOf(lead),
            repo: lead.item.repo,
            label: labelOf(app),
            note: noteOf(app),
            point: POINTS[lead.item.state],
            ring: onItsWay(lead) ? (`turning` as const) : undefined,
            corner: cornerOf(lead),
            foot: lead.place === SANDBOX || lead.place === at ? undefined : placeGlyph(lead.place, native?.value),
        };
    }),
);

// What fell over, in its own words: a mark at an icon's corner says that, never what.
const failures = computed(() => apps.flatMap((app) => app.spots.filter(spotFailed).map((spot) => ({ app, spot, name: nameOf(spot) }))));

/* ---- The card: one, hanging off whichever icon raised it --------------------------------------------------------- */

const hover = useHoverIntent({ open: 300, close: 150, warm: 500 });
const anchor = shallowRef<HTMLElement>();
const raised = ref<string>();
// Pressed rather than rested on: it stays until it is put away, and the keyboard goes with it.
const held = ref(false);
const pressed = ref(false);
const card = ref<HTMLElement>();
const open = computed({
    get: () => hover.shown.value && anchor.value !== undefined,
    set: (up: boolean) => {
        held.value = false;
        if (!up) {
            hover.hide();
        }
    },
});
const current = computed(() => apps.find(({ key }) => key === raised.value) ?? every.find(({ key }) => key === raised.value));
const elementOf = (event: Event): HTMLElement | undefined => (event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined);
const raise = (from: HTMLElement, app: OwnApp): void => {
    anchor.value = from;
    raised.value = app.key;
};
const rest = (event: Event, app: OwnApp): void => {
    const from = elementOf(event);
    if (!mobile.value && !held.value && from !== undefined) {
        pressed.value = false;
        hover.enter(() => raise(from, app));
    }
};
const leave = (): void => {
    if (!held.value) {
        hover.leave();
    }
};
const press = async (event: Event, app: OwnApp): Promise<void> => {
    const from = elementOf(event);
    if (from === undefined) {
        return;
    }
    if (held.value && anchor.value === from) {
        open.value = false;
        return;
    }
    hover.show(() => raise(from, app));
    held.value = true;
    pressed.value = true;
    await nextTick();
    card.value?.focus({ preventScroll: true });
};

/* ---- Their order, and how many ----------------------------------------------------------------------------------- */

// An app that starts moves to the front, but never from under the hand that started it.
const within = ref(false);
const standing = shallowRef<readonly OwnApp[]>(apps);
watch([() => apps, () => within.value || open.value], ([now, still]) => (standing.value = still ? inPlace(standing.value, now) : now));

const most = computed(() => (mobile.value ? 12 : 24));
const unfolded = ref(false);
const shown = computed(() => (fold && !unfolded.value && standing.value.length > most.value + 1 ? standing.value.slice(0, most.value) : standing.value));
const hidden = computed(() => standing.value.length - shown.value.length);
</script>

<template>
    <Section :label="t(`run.view.fromRepositories`)" data-own-apps>
        <template v-if="badge !== undefined" #info><RunBadge :badge="badge" /></template>
        <div class="own-glass flex flex-col gap-2 rounded-2xl p-2.5" @pointerenter="within = true" @pointerleave="within = false">
            <button
                v-for="{ app, spot, name } in failures"
                :key="`${app.key}@${spot.place}`"
                type="button"
                class="flex w-full cursor-pointer items-baseline gap-2 rounded-xl px-3 py-2 text-left text-xs"
                :class="toneFill(`danger`)"
                aria-haspopup="dialog"
                :data-own-failure="app.key"
                @click="press($event, app)"
            >
                <Icon name="exclamation-circle" class="shrink-0 text-danger" />
                <span class="shrink-0 font-medium text-content">{{ name }}</span>
                <span class="line-clamp-2 min-w-0 flex-1 text-muted">{{ spot.item.run?.said }}</span>
                <span v-if="at === undefined" class="shrink-0 text-subtle">{{ placeName(spot.place) }}</span>
            </button>
            <div :class="ICON_GRID">
                <AppIcon
                    v-for="{ app, name, repo, label, note, point, ring, corner, foot } in icons"
                    :key="app.key"
                    :name="name"
                    :point="point"
                    :ring="ring"
                    :corner="corner"
                    :foot="foot"
                    :note="note"
                    :aria-label="label"
                    aria-haspopup="dialog"
                    :aria-expanded="open && raised === app.key"
                    :data-own-app="app.key"
                    @click="press($event, app)"
                    @pointerenter="rest($event, app)"
                    @pointerleave="leave"
                >
                    <OwnMark :name="name" :repo="repo" :size="ICON_SIZE" />
                </AppIcon>
            </div>
            <button v-if="hidden > 0" type="button" class="mb-1 self-center" :class="ui.textButton({ tone: `quiet` })" @click="unfolded = true">
                {{ t(`run.view.showMore`, { count: hidden }) }}
            </button>
        </div>

        <BottomSheet v-if="mobile" v-model="open" :header="current === undefined ? undefined : nameOf(current.spots[0])">
            <OwnAppCard v-if="open && current !== undefined" :key="current.key" :app="current" :titled="false" class="px-2 pb-2" />
        </BottomSheet>
        <AnchoredOverlay v-else v-model="open" :anchor="anchor" side="bottom" cross="start" :gap="4" :restore-focus="pressed">
            <div
                v-if="current !== undefined"
                ref="card"
                tabindex="-1"
                class="min-h-0 w-84 overflow-y-auto p-4 focus:outline-none"
                data-own-card
                @pointerenter="hover.cancel()"
                @pointerleave="leave"
            >
                <OwnAppCard :key="current.key" :app="current" titled />
            </div>
        </AnchoredOverlay>
    </Section>
</template>

<style scoped>
/* A PANE OF GLASS OVER THE PAGE: thinner at its foot than at its head, a glint along the top edge where light catches it,
   and a soft light of the look's own accent caught in it, so it is glass on a plain ground too, where there is no picture
   for it to blur. Over a wallpaper it frosts what is behind. The pane is a layer of its own under what lies on it: a tint
   drawn into the layer that blurs came out of a software renderer in stripes of its opposite colour. */
.own-glass {
    position: relative;
    isolation: isolate;
}

.own-glass::before {
    content: "";
    position: absolute;
    z-index: -1;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    background:
        radial-gradient(120% 90% at 8% -20%, color-mix(in oklab, var(--color-primary-500) 13%, transparent), transparent 60%),
        linear-gradient(180deg, color-mix(in oklab, var(--color-card) 92%, transparent), color-mix(in oklab, var(--color-card) 48%, transparent));
    -webkit-backdrop-filter: blur(24px) saturate(1.5);
    backdrop-filter: blur(24px) saturate(1.5);
    box-shadow:
        inset 0 1px 0 color-mix(in oklab, var(--color-content) 12%, transparent),
        inset 0 0 0 1px color-mix(in oklab, var(--color-content) 7%, transparent),
        var(--ui-card-shadow);
}
</style>
