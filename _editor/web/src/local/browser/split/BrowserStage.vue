<!-- WHERE WHAT IS IN FRONT IS SHOWN, under the browser's bars: one tab, or two or three side by side (splitLayout.ts), each in
     a place of its own (BrowserPane.vue) with their pages laid over it by the app (usePageStage.ts). Between two of them is
     what they are drawn wider and narrower by, and let go by (SplitDivider.vue). A line over the one the address bar is about says which that is; it is drawn on
     the foot of the bar above, so nothing here has another size for being one of a few.
     A tab dragged here from the strip is shown the half of a place it would stand in, and so is one held over another's there,
     and what the + (opener/) is about to open beside the one in front. -->
<script setup lang="ts">
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComponentPublicInstance, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import type {
    LocalBrowserAct,
    LocalBrowserHost,
    LocalBrowserRoster,
    LocalBrowserSide,
    LocalBrowserState,
    LocalBrowserTab,
} from "../../../app/environments/localHost";
import type { HistoryOverlay } from "../../../features/browsers/history/historyOverlay";
import CardAhead from "../CardAhead.vue";
import { isKept, type OpenFace } from "../opener/openThings";
import { faceOf } from "../paneFace";
import { type StagePane, usePageStage } from "../usePageStage";
import BrowserPane from "./BrowserPane.vue";
import LandingPreview from "./LandingPreview.vue";
import SplitDivider from "./SplitDivider.vue";
import { besideOf, comingOf, inFront, type Landing, landingOf, paneBoxes, paneStyles, sharesOnceAt, SPLIT_GAP } from "./splitLayout";
import { useShares } from "./useShares";
import type { Carried, Joining } from "./useTabCarry";

const { host, state, library, roster, act, carried, joining, aimed } = defineProps<{
    host: LocalBrowserHost;
    state: LocalBrowserState | undefined;
    library: HistoryOverlay;
    roster: LocalBrowserRoster | undefined;
    /** Answers once the app has done it, or would not. */
    act: (asked: LocalBrowserAct) => Promise<void>;
    /** A tab off the strip under the pointer, or something out of the +, which is at this place of the page. */
    carried: Carried | undefined;
    /** One held over another on the strip, to come side by side with it. */
    joining: Joining | undefined;
    /** What a press would open beside the one in front. */
    aimed: OpenFace | undefined;
}>();
const emit = defineEmits<{
    go: [url: string, newTab: boolean];
    /** What tab `id` shows is there where it was not. */
    laid: [id: number];
}>();

const t = useT();
const stage = useTemplateRef<HTMLElement>(`stage`);

const tabs = computed(() => inFront(state?.tabs ?? [], state?.active));
const isPrivate = computed(() => state?.private === true);
const hasLibrary = (tab: LocalBrowserTab): boolean => library.shown.value && tab.id === state?.active;
const isLaid = (id: number): boolean => state?.laid.includes(id) === true;

// The same ones as long as nothing about where they are laid is another: the app says how its tabs are at every turn.
const stagePanes = computed<readonly StagePane[]>((was) => {
    const now = tabs.value.map((tab) => ({
        id: tab.id,
        drawn: faceOf(tab, { library: hasLibrary(tab), isPrivate: isPrivate.value }) !== undefined,
        program: tab.program !== undefined,
        row: tab.find?.open === true,
    }));
    return was !== undefined && JSON.stringify(was) === JSON.stringify(now) ? was : now;
});
const drawnBy = new Map<number, InstanceType<typeof BrowserPane>>();
const holdPane = (at: number, pane: Element | ComponentPublicInstance | null): void => {
    if (pane === null) {
        drawnBy.delete(at);
    } else {
        // SAFETY: bound on the panes alone.
        drawnBy.set(at, pane as InstanceType<typeof BrowserPane>);
    }
};
const paneOf = (id: number): InstanceType<typeof BrowserPane> | undefined => drawnBy.get(tabs.value.findIndex((tab) => tab.id === id));
usePageStage(
    host,
    stage,
    stagePanes,
    (id) => paneOf(id)?.still,
    (id) => paneOf(id)?.rowHeight() ?? 0,
    (id) => emit(`laid`, id),
);

const isCovered = computed(() => tabs.value.length > 0 && tabs.value.every((tab) => isLaid(tab.id)));
// Pages are under this one while a menu hangs over them, and seen through the places left for them.
const isSeenThrough = (pane: StagePane | undefined): boolean =>
    host.seesThrough === true && pane?.drawn === false && !pane.program && (state?.laid.length ?? 0) > 0;

/* THE WIDTHS. */
const { shares, share } = useShares(tabs, (asked) => act(asked));
const styles = computed(() => paneStyles(shares.value));
// In pixels only for what a divider says it is at.
const width = ref(0);
const sizes = new ResizeObserver(() => (width.value = stage.value?.clientWidth ?? 0));
onMounted(() => stage.value !== null && sizes.observe(stage.value));
onBeforeUnmount(() => sizes.disconnect());
const boxes = computed(() => paneBoxes(width.value, shares.value));
const dividers = computed(() =>
    boxes.value.slice(0, -1).map((box, at) => ({ size: box.width, between: box.width + (boxes.value[at + 1]?.width ?? 0) })),
);
const activeAt = computed(() => tabs.value.findIndex((tab) => tab.id === state?.active));
// Which pane a divider is about to put away.
const leavingAt = shallowRef<number>();
const paneBy = (divider: number, side: LocalBrowserSide): number => (side === `left` ? divider : divider + 1);
const putAway = (at: number): void => {
    const tab = tabs.value[at];
    if (tab !== undefined) {
        void act({ do: `part`, id: tab.id, behind: true });
    }
};
const separate = (divider: number): void => {
    const tab = tabs.value[divider + 1];
    if (tab !== undefined) {
        void act({ do: `separate`, id: tab.id, seam: true });
    }
};
// The one with the address bar is the one that goes over, so that it stays that.
const swap = (divider: number): void => {
    const [left, right] = [tabs.value[divider], tabs.value[divider + 1]];
    if (left !== undefined && right !== undefined) {
        void act(
            right.id === state?.active
                ? { do: `beside`, id: right.id, by: left.id, side: `left` }
                : { do: `beside`, id: left.id, by: right.id, side: `right` },
        );
    }
};

/* WHAT IS LET GO OVER THEM, or is about to come beside the one in front. */
// It stands free of the edges of its place, as a window does. As far as `inset-y-2`.
const LANDING_INSET = 8;
// Nothing no tab goes by.
const NOT_OPEN = -1;
const landing = computed<Landing | undefined>(() => {
    const at = stage.value?.getBoundingClientRect();
    if (carried === undefined || at === undefined || carried.y < at.top || carried.y > at.bottom) {
        return undefined;
    }
    const x = carried.x - at.left;
    const kept = tabs.value.find((tab) => tab.id === state?.active);
    // Over a new tab it takes that one's place, all of it.
    const over = carried.id === undefined && isKept(kept) ? boxes.value[activeAt.value] : undefined;
    return over !== undefined && kept !== undefined && x >= over.left && x <= over.left + over.width
        ? { by: kept.id, side: `right`, box: over }
        : landingOf(carried.id ?? NOT_OPEN, x, at.width, tabs.value);
});
const coming = computed(() => (state?.active === undefined || state.active === null ? undefined : besideOf(state.active, width.value, tabs.value)));
const marked = computed(() => {
    const met = joining === undefined ? undefined : comingOf(joining, boxes.value, tabs.value);
    if (joining !== undefined) {
        return met === undefined ? undefined : { face: met.comes === `id` ? joining.face : joining.byFace, box: met.box, low: false };
    }
    const [face, at] = carried === undefined ? [aimed, coming.value] : [carried.face, landing.value];
    // What the + lists hangs over the middle, and over the foot of the page never.
    return face === undefined || at === undefined ? undefined : { face, box: at.box, low: carried === undefined };
});
/** The keyboard to the field that looks for words in tab `id`. */
const focusFind = (id: number): void => paneOf(id)?.focusFind();
defineExpose({ landing, focusFind });
</script>

<template>
    <div v-if="tabs.length > 1" class="pointer-events-none relative z-10 h-0" aria-hidden="true">
        <span class="split-front absolute bottom-0 h-0.5 bg-primary-500" :style="styles[activeAt]"></span>
    </div>
    <div ref="stage" class="relative min-h-0 flex-1 overflow-hidden" :class="tabs.length === 0 ? `bg-canvas` : ``">
        <BrowserPane
            v-for="(tab, at) in tabs"
            :key="at"
            :ref="(pane) => holdPane(at, pane)"
            :style="styles[at]"
            :host="host"
            :tab="tab"
            :active="at === activeAt"
            :laid="isLaid(tab.id)"
            :seen="isSeenThrough(stagePanes[at])"
            :ground="tab.id === state?.active ? (state?.ground ?? undefined) : undefined"
            :library="library"
            :has-library="hasLibrary(tab)"
            :is-private="isPrivate"
            :roster="roster"
            @act="act"
            @go="(url, newTab) => emit(`go`, url, newTab)"
        />
        <SplitDivider
            v-for="(divider, at) in dividers"
            :key="at"
            :size="divider.size"
            :between="divider.between"
            :style="{ left: `calc(${styles[at + 1]?.left} - ${SPLIT_GAP}px)`, width: `${SPLIT_GAP}px` }"
            @size="(size) => share(sharesOnceAt(boxes, shares, at, size))"
            @leaving="(side) => (leavingAt = side === undefined ? undefined : paneBy(at, side))"
            @put-away="(side) => putAway(paneBy(at, side))"
            @separate="separate(at)"
            @swap="swap(at)"
        />
        <div
            v-if="leavingAt !== undefined"
            data-over-page
            class="pointer-events-none absolute inset-y-0 flex flex-col items-center justify-center gap-2 bg-canvas px-4 text-sm text-muted"
            :style="styles[leavingAt]"
        >
            <Icon name="separate-tabs" class="text-xl" aria-hidden="true" />
            <span class="max-w-full truncate">{{ t(`local.browser.tabPlace.separate`) }}</span>
        </div>
        <!-- It fades only over a page it is seen through to: over a hole in one there would be this page's empty plate. -->
        <Transition name="landing" :css="host.seesThrough === true">
            <LandingPreview
                v-if="marked"
                data-over-page
                class="split-landing pointer-events-none absolute inset-y-2"
                :face="marked.face"
                :low="marked.low"
                :style="{ left: `${marked.box.left + LANDING_INSET}px`, width: `${marked.box.width - 2 * LANDING_INSET}px` }"
            />
        </Transition>
        <slot />
        <!-- Asked for is not there yet: a sandbox takes seconds to come, and until then nothing lies over this. -->
        <div v-if="host.seesThrough !== true" class="pointer-events-none absolute inset-y-0 overflow-hidden" :style="styles[0]">
            <CardAhead :covered="isCovered" />
        </div>
    </div>
</template>

<style scoped>
.split-front {
    transition:
        left 160ms var(--ease-smooth),
        width 160ms var(--ease-smooth);
}

/* Over to the other side it goes there, rather than be gone and come again. */
.split-landing {
    transition:
        left 260ms var(--ease-smooth),
        width 260ms var(--ease-smooth);
}

/* Let go, it goes as what it stood for comes up under it. */
.landing-leave-active {
    transition: opacity 140ms ease-out;
}

.landing-leave-to {
    opacity: 0;
}

:root[data-motion="reduced"] :is(.split-landing, .landing-leave-active) {
    transition: none;
}
</style>
