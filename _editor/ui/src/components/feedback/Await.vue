<!-- The one place a read's `Loaded` becomes pixels: what a region looked like last time while its answer is on its way, the answer once it is here, and the failure in words when it gave up. -->
<script setup lang="ts" generic="T">
import { AWAIT_SCOPE, joinAwait, type Loaded } from "@intentic/extension-api";
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, provide, ref, shallowReactive, type VNode, watch } from "vue";
import { useNow } from "../../composables/useNow.js";
import { useScreenWait } from "../../composables/screenWait.js";
import { MINIMUM_HOLD_MS, PAGE_REVEAL_DELAY_MS, REVEAL_DELAY_MS, TURN_REVEAL_DELAY_MS, useLoadingReveal } from "../../composables/loadingReveal.js";
import { useT } from "../../i18n/index.js";
import { formatElapsed } from "../../lib/format.js";
import { vSkeletonSource } from "../../lib/skeleton/skeletonSource.js";
import { imprintOf } from "../../lib/skeleton/skeletonStore.js";
import { useSeen } from "../../motion/scene.js";
import { useMelt } from "./placeholderMelt.js";
import Icon from "../primitives/Icon.vue";
import Notice from "./Notice.vue";
import SkeletonRows from "./SkeletonRows.vue";
import SkeletonSnapshot from "./SkeletonSnapshot.vue";

// A REGION'S WAIT, OWNED HERE AND NOWHERE ELSE. Given what a region reads (`of`) and the name its look is remembered
// under (`imprint`), this decides every frame of the wait, so no view chooses them again:
// - nothing for a moment (a fast answer paints no placeholder), then the region as it last looked here, or the
//   `#fallback` until it has been seen once; held long enough to register once shown (useLoadingReveal). A page somebody
//   just opened (`page`) has no such moment to give: it stood empty for a fifth of a second on nearly every first visit,
//   then kept a placeholder up for longer than the answer needed;
// - the answer, and only the answer, is what the look is taken from, so a placeholder can never be taken for the region;
// - an answer that renders nothing is remembered as nothing, so a section that turned out empty is not promised again;
// - reads made inside the region as it first draws join its wait (`joinAwait`, which every daemon read does by itself),
//   and the region keeps its remembered look until they have answered or HOLD_BUDGET_MS has passed, instead of showing
//   its insides half-read. A region inside another joins it too, so a page settles once, not in pieces. A region with
//   no remembered look covers nothing: its insides draw at once, each with its own placeholder, and its look is taken
//   only once they have answered;
// - a wait that outlasts a blip says how long it has run, and offers to ask again, unless the read is held until the
//   sandbox answers (`held`): that wait is the sandbox's, which the shell already names and times, and a retry would
//   only be sent to a sandbox still waking, so the region just keeps its place;
// - a read that gave up is said, with a way to try again (`#failed` for a view's own words).

// Past this, the region draws with whatever has answered, and the reads still out are its own to draw: one slow read
// must not hide every quick one beside it.
const HOLD_BUDGET_MS = 2_500;
// A wait that ends in a moment says nothing about itself; past this, how long it has run is worth a look.
const SAY_ELAPSED_AFTER_MS = 5_000;

const { of, imprint, label, room, swift, page } = defineProps<{
    of: Loaded<T>;
    /**
     * The name the region's look is remembered under, in the sandbox's store. Carry what the region is about when it
     * shows different things (`acceptance.stories:${repo}`), never something that changes on every visit. Without one
     * nothing is remembered: the fallback stands for every wait, and the region draws as soon as its answer is here.
     */
    imprint?: string | undefined;
    /** What a screen reader hears while the region waits; the kit's "Loading…" by default. */
    label?: string | undefined;
    /**
     * Keeps the placeholder's room from the first frame, empty until the placeholder may be seen. For a region with more
     * of the page under it, which otherwise stands in its place for that moment and is then pushed down.
     */
    room?: boolean;
    /**
     * Draws the answer the moment it is here, however briefly the placeholder was up. For a region somebody just pressed
     * for, whose placeholder is its own outline: a held one is then only a wait added to theirs.
     */
    swift?: boolean;
    /**
     * The region is a whole page somebody just opened, and until it draws there is nothing but an empty pane: its
     * placeholder is up at once rather than after the usual moment, and gives way the moment the answer is here.
     */
    page?: boolean;
}>();

const emit = defineEmits<{
    /** Whether the region, or a read made inside it, is still out: said as it is mounted and at every change. */
    waits: [waiting: boolean];
}>();

defineSlots<{
    default?(props: { readonly data: T; readonly refreshing: boolean; readonly refreshError: string | undefined }): VNode[];
    fallback?(): VNode[];
    failed?(props: { readonly error: string; readonly retry: (() => void) | undefined }): VNode[];
    idle?(): VNode[];
}>();

const t = useT();

// The reads inside, joined while they live.
const joined = shallowReactive(new Set<() => Loaded<unknown>>());
const inside = computed(() => [...joined].map((read) => read()).filter((read) => read.state === `waiting`));

// Whether the region has been shown since its answer came: latched, so a read started later (a dialog, a poll) never
// takes the region back, and reset only when the region is about something else or its own answer goes.
const released = ref(false);
// Whether this answer's insides have been on screen uncovered: its remembered look had not come in from disk yet (the
// store reads it asynchronously), so nothing covered them. A look landing after that does not take them back. It did:
// a settings section opened on a waking sandbox drew itself, was covered by its own skeleton a tenth of a second later
// when the look arrived, and drew itself again once the hold ran out (2026-12-03).
const drawnBare = ref(false);
let budget: ReturnType<typeof setTimeout> | undefined;
const release = (): void => {
    clearTimeout(budget);
    budget = undefined;
    released.value = true;
};
const settle = (): void => {
    if (released.value || of.state !== `ready`) {
        return;
    }
    if (imprint === undefined || inside.value.length === 0) {
        release();
        return;
    }
    budget ??= setTimeout(release, HOLD_BUDGET_MS);
};
const rearm = (): void => {
    clearTimeout(budget);
    budget = undefined;
    released.value = false;
    drawnBare.value = false;
};
// "About something else" is a new name AND a new answer. A region whose answer stays the one it drew (a route's view,
// whose sections are different pages remembered apart) has insides that own their waits, so a new name alone only
// changes what its look is remembered under: re-holding it there drew the hub's whole outline, rail and title, over a
// mounted hub on every move to a section not yet seen. A new answer under the same name is a refresh (a poll), which
// never takes the region back either.
const answer = (): T | undefined => (of.state === `ready` ? of.data : undefined);
watch(
    () => [imprint, answer(), of.state === `ready`] as const,
    ([name, data, ready], previous) => {
        if (previous !== undefined && (!ready || (previous[0] !== name && previous[1] !== data))) {
            rearm();
        }
    },
);
// After the render that mounted the insides (they join as they set up), never in the middle of it.
watch(() => [of.state, inside.value.length] as const, settle, { flush: `post` });
onMounted(settle);
onBeforeUnmount(() => clearTimeout(budget));
// After the render that mounted the insides, as above, so what they read is counted from the first word.
const out = computed(() => of.state === `waiting` || inside.value.length > 0);
onMounted(() => watch(out, (waiting) => emit(`waits`, waiting), { flush: `post`, immediate: true }));
// A turn onto this region holds the screen it leaves a moment for its answer (regionsOut.ts), unless nobody was asked yet.
const isAsked = computed(() => out.value && !(of.state === `waiting` && of.held === true));
const anchor = getCurrentInstance()?.proxy;
// The box it is drawn in, past the wrappers that lay nothing out.
const drawnIn = (): Element | null => {
    let box: Element | null = (anchor?.$el as Node | undefined)?.parentElement ?? null;
    while (box !== null && getComputedStyle(box).display === `contents`) {
        box = box.parentElement;
    }
    return box;
};

const holding = computed(() => of.state === `ready` && !released.value);
// Held out of sight only under a look remembered for it. With none, the insides draw at once and each region inside
// draws its own placeholder (a view's hand-drawn shape, or its own remembered look) while its reads are out: covering
// them all with this region's fallback drew a generic page over every view whose look this sandbox had not taken yet.
const remembered = computed(() => imprint !== undefined && imprintOf(imprint) !== undefined);
const covering = computed(() => holding.value && remembered.value && !drawnBare.value);
const waiting = computed(() => of.state === `waiting` || covering.value);
const subject = computed(() => imprint ?? ``);
// A screen being opened is made behind the one being left (motion/stage.ts): the placeholder is there by the time
// that one gives way, or an empty pane would be what it turned into. Nobody having seen it, it owes no hold until then, and a
// moment's from there on.
let isTurnedTo = false;
const { isUnseen, standsFor } = useSeen();
const revealed = useLoadingReveal(
    waiting,
    subject,
    (stood) => (isTurnedTo ? stood + standsFor() : swift || page ? 0 : MINIMUM_HOLD_MS),
    () => {
        isTurnedTo = isUnseen();
        return isTurnedTo ? TURN_REVEAL_DELAY_MS : page ? PAGE_REVEAL_DELAY_MS : REVEAL_DELAY_MS;
    },
);
watch(
    () => holding.value && !covering.value && !revealed.value,
    (bare) => {
        if (bare) {
            drawnBare.value = true;
        }
    },
    { flush: `sync`, immediate: true },
);

// The region's own wait, joined to the region it sits in, which holds until this one has settled too, covered or not.
const since = computed(() =>
    of.state === `waiting` ? of.since : Math.min(Date.now(), ...inside.value.map((read) => (read.state === `waiting` ? read.since : Date.now()))),
);
// A held wait has no retry of its own to offer: nothing was asked yet, and asking now would only reach a sandbox still waking.
const held = computed(() => of.state === `waiting` && of.held === true);
const retry = computed(() => (held.value ? undefined : of.state === `waiting` || of.state === `failed` ? of.retry : undefined));
joinAwait(() => (of.state === `waiting` || holding.value ? { state: `waiting`, since: since.value, retry: retry.value } : { state: `idle` }));
provide(AWAIT_SCOPE, { join: (read) => joined.add(read), leave: (read) => joined.delete(read) });

// The insides stay mounted under the placeholder, so the reads they make keep going; they are shown once nothing covers
// them and the placeholder has been up long enough to register.
const hidden = computed(() => covering.value || revealed.value);
// Taken only from the answer on screen and only once its insides have answered: a hidden region measures as nothing,
// and a half-read one as its insides' placeholders, and neither is what the region looks like. The hold's budget running
// out shows a half-read region (`released`); it does not make it whole, so its look waits for the last of its reads.
const source = computed(() => (hidden.value || holding.value || inside.value.length > 0 ? undefined : imprint));

// What stood in for the answer fades over it, rather than going out before it.
const placeholder = ref<HTMLElement>();
const drawn = ref<HTMLElement>();
useScreenWait(() => isAsked.value, {
    at: drawnIn,
    // A view with no outline until its code is here: an empty pane is worse to turn to than the screen being left.
    isEmpty: () =>
        page && of.state === `waiting` && ![...(placeholder.value?.querySelectorAll(`*`) ?? [])].some((el) => el.getBoundingClientRect().height > 0),
});
useMelt(placeholder, drawn, revealed, isUnseen);

const now = useNow(() => revealed.value && of.state === `waiting` && !held.value);
const elapsed = computed(() =>
    of.state === `waiting` && !held.value && now.value - of.since >= SAY_ELAPSED_AFTER_MS ? formatElapsed((now.value - of.since) / 1000) : undefined,
);
const spoken = computed(() => label ?? t(`ui.status.loading`));
</script>

<template>
    <!-- A slot the view gave is the view's word, even an empty one (its own notice already says it): never the default. -->
    <template v-if="of.state === `failed`">
        <slot v-if="$slots[`failed`]" name="failed" :error="of.error" :retry="of.retry" />
        <Notice
            v-else
            :of="{
                tone: `danger`,
                title: t(`ui.await.couldntLoad`),
                detail: of.error,
                action: of.retry === undefined ? undefined : { label: t(`ui.action.tryAgain`), run: of.retry },
            }"
        />
    </template>
    <slot v-else-if="of.state === `idle`" name="idle" />
    <template v-else>
        <div v-if="room && waiting && !revealed" class="invisible" aria-hidden="true">
            <SkeletonSnapshot v-if="imprint !== undefined" :of="imprint"><slot name="fallback" /></SkeletonSnapshot>
            <slot v-else name="fallback" />
        </div>
        <template v-if="revealed">
            <div ref="placeholder" class="contents">
                <SkeletonSnapshot v-if="imprint !== undefined" :of="imprint" :label="spoken">
                    <slot v-if="$slots[`fallback`]" name="fallback" />
                    <div v-else role="status" aria-busy="true" :aria-label="spoken"><SkeletonRows /></div>
                </SkeletonSnapshot>
                <slot v-else-if="$slots[`fallback`]" name="fallback" />
                <div v-else role="status" aria-busy="true" :aria-label="spoken"><SkeletonRows /></div>
            </div>
            <!-- After the placeholder, never before it: the region's predicted look must not move when a wait runs long.
                 A row of its own in a grid, where it would otherwise take one of the region's cells. Centred, in a pill
                 of its own, so it reads as the app's word about the wait even
                 when the placeholder above it is blank and it is the only thing in the pane. -->
            <div v-if="elapsed !== undefined" key="elapsed" class="col-span-full flex justify-center px-4 py-3">
                <p
                    role="status"
                    class="ui-enter flex items-center gap-2 rounded-full border border-line bg-card py-1 text-xs text-muted shadow-sm"
                    :class="retry === undefined ? `px-3` : `ps-3 pe-1`"
                >
                    <!-- The one thing that moves when the placeholder has nothing to draw: says the wait is alive, not hung. -->
                    <Icon name="spinner" spin class="shrink-0" aria-hidden="true" />
                    <span class="tabular-nums">{{ t(`ui.await.stillWaiting`, { elapsed }) }}</span>
                    <button v-if="retry !== undefined" type="button" class="ui-chip ui-chip-sm font-medium text-link" @click="retry()">
                        {{ t(`ui.action.tryAgain`) }}
                    </button>
                </p>
            </div>
        </template>
        <div v-if="of.state === `ready`" key="answer" ref="drawn" v-skeleton-source.empty="source" class="contents">
            <div :class="hidden ? `hidden` : `contents`">
                <slot :data="of.data" :refreshing="of.refreshing" :refresh-error="of.refreshError" />
            </div>
        </div>
    </template>
</template>
