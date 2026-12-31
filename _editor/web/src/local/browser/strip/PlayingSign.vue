<!-- WHAT PLAYS, whichever tab it is in: first of the signs at the strip's right end on Intentic OS's screen, and there only
     while there is something to go on with. Two presses side by side, because the two things wanted of it are not alike:
     quiet, at once and without looking, and everything else, in the panel its name opens. That has the track's picture and
     name, which lead to its tab, how far it is, and the way to the next. What plays in other tabs too stands under it.
     What broke off by itself is said here as well, in place of all that: its page may be under another window as it says so.
     Nothing here knows a service by name: a site says what it plays by the web's own standard (its browser/playing.rs). How
     loud it is belongs to the sound's sign, two marks on. One of the bar's panels (barPanels.ts). -->
<script setup lang="ts">
import { AnchoredOverlay, Icon, Notice, ToggleSwitch, ui } from "@intentic/ui";
import { formatDuration } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import type { LocalBrowserPlay, LocalBrowserPlaying } from "../../../app/environments/localHost";
import { joinBar } from "./barPanels";
import { farOf, toggled } from "./usePlaying";

const { playing, small } = defineProps<{
    /** The one it is about first. */
    playing: readonly LocalBrowserPlaying[];
    /** Whether a film goes on in a small window as its tab is left; none where it cannot. */
    small?: boolean | undefined;
}>();
const emit = defineEmits<{ does: [id: number, does: LocalBrowserPlay]; small: [on: boolean]; go: [id: number]; look: [id: number] }>();

const t = useT();
const first = computed(() => playing[0]);
const others = computed(() => playing.slice(1));
const isGoing = computed(() => playing.some((one) => one.going));
const nameOf = ({ title, private: isPrivate }: LocalBrowserPlaying): string =>
    title ?? (isPrivate === true ? t(`local.browser.playing.private`) : t(`local.browser.playing.title`));
const lineOf = ({ artist, site }: LocalBrowserPlaying): string | undefined => artist ?? site;
const isBroken = computed(() => first.value?.broke === true);
const label = computed(() => {
    const one = first.value;
    return one === undefined ? `` : [nameOf(one), isBroken.value ? t(`local.browser.playing.stopped`) : lineOf(one)].filter(Boolean).join(`, `);
});

const toggle = (): void => toggled(playing).forEach(({ id, does }) => emit(`does`, id, does));
const turn = ({ id, going }: LocalBrowserPlaying): void => emit(`does`, id, { do: going ? `pause` : `play` });

const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const open = ref(false);
const arrive = joinBar(`playing`, {
    up: () => open.value,
    pressed: () => open.value,
    show: () => (open.value = true),
    hide: () => (open.value = false),
    surface: () => panel.value,
});
const go = ({ id, broke }: LocalBrowserPlaying): void => {
    open.value = false;
    if (broke === true) {
        emit(`look`, id);
    } else {
        emit(`go`, id);
    }
};

// The clock is followed only while somebody looks at it.
const now = ref(Date.now());
watch([open, first], ([isOpen], _was, onCleanup) => {
    now.value = Date.now();
    if (isOpen && first.value?.going === true) {
        const tick = setInterval(() => (now.value = Date.now()), 500);
        onCleanup(() => clearInterval(tick));
    }
});
watch(first, (one) => {
    if (one === undefined) {
        open.value = false;
    }
});

// While its handle is held it is where the hand has it.
const held = ref<number>();
const far = computed(() => held.value ?? (first.value === undefined ? 0 : farOf(first.value, now.value)));
const length = computed(() => (first.value?.can.includes(`seek`) === true ? first.value.length : undefined));
const slid = (event: Event): void => {
    // SAFETY: bound on the range input below, whose value is its number as text.
    held.value = Number((event.target as HTMLInputElement).value);
};
const letGo = (): void => {
    if (held.value !== undefined && first.value !== undefined) {
        emit(`does`, first.value.id, { do: `seek`, to: held.value });
    }
};
// It is let go of for good once its page has gone there.
watch(
    () => [first.value?.id, first.value?.since],
    () => (held.value = undefined),
);
const canSkip = computed(() => first.value?.can.some((hand) => hand !== `seek`) === true);
</script>

<template>
    <div
        v-if="first"
        class="flex h-(--icon-rail-tile-size) shrink-0 items-center"
        role="group"
        :aria-label="t(`local.browser.playing.title`)"
        data-playing
    >
        <button
            v-if="!isBroken"
            type="button"
            :class="ui.textButton({ tone: `quiet`, flush: true }, `h-full shrink-0 rounded-md px-1.5 hover:bg-overlay`)"
            :aria-label="isGoing ? t(`local.browser.playing.pause`) : t(`local.browser.playing.play`)"
            v-tooltip.bottom="isGoing ? t(`local.browser.playing.pause`) : t(`local.browser.playing.play`)"
            data-playing-toggle
            @click="toggle"
        >
            <Icon :name="isGoing ? `pause` : `play`" class="text-xs" aria-hidden="true" />
        </button>
        <button
            ref="trigger"
            type="button"
            :class="ui.textButton({ tone: `quiet`, flush: true }, `h-full min-w-0 rounded-md px-1.5 hover:bg-overlay`, open && `bg-overlay`)"
            :aria-label="label"
            aria-haspopup="dialog"
            :aria-expanded="open"
            data-playing-name
            @pointerenter="arrive"
            @click="open = !open"
        >
            <Icon v-if="isBroken" name="exclamation-circle" class="shrink-0 text-xs text-danger" aria-hidden="true" />
            <img v-else-if="first.art" :src="first.art" alt="" class="size-4 shrink-0 rounded-sm object-cover" />
            <Icon v-else name="music" class="shrink-0 text-xs" aria-hidden="true" />
            <!-- allow(tailwind): the bar's chrome does not grow with the text size, so its folds are pixels, not rems. -->
            <span class="max-w-40 truncate @max-[1100px]:hidden" :class="(isGoing || isBroken) && `text-content`" aria-hidden="true">{{ nameOf(first) }}</span>
            <span v-if="isBroken" class="shrink-0 text-danger" aria-hidden="true">{{ t(`local.browser.playing.stopped`) }}</span>
        </button>
    </div>
    <AnchoredOverlay v-if="first" v-model="open" :anchor="trigger ?? undefined" side="bottom" cross="center" restore-focus>
        <div ref="panel" class="flex w-80 flex-col gap-3 p-3" role="dialog" :aria-label="t(`local.browser.playing.title`)" data-playing-panel>
            <button type="button" class="group flex min-w-0 cursor-pointer items-center gap-3 text-start" @click="go(first)">
                <span class="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-overlay text-xl text-muted">
                    <img v-if="first.art" :src="first.art" alt="" class="size-full object-cover" />
                    <Icon v-else name="music" />
                </span>
                <span class="min-w-0 flex-1">
                    <span class="line-clamp-2 text-sm font-medium text-content group-hover:underline">{{ nameOf(first) }}</span>
                    <span v-if="lineOf(first)" class="mt-0.5 block truncate text-xs text-muted">{{ lineOf(first) }}</span>
                </span>
            </button>
            <Notice v-if="isBroken" tone="danger">
                {{ t(`local.browser.playing.brokeOff`, { at: formatDuration(first.at) }) }}
                <template #actions>
                    <button type="button" :class="ui.textButton({ flush: true }, `font-medium`)" data-playing-look @click="go(first)">
                        {{ t(`local.browser.playing.look`) }}
                    </button>
                </template>
            </Notice>
            <div v-else-if="length !== undefined" class="flex items-center gap-2.5 text-2xs text-muted tabular-nums">
                <span>{{ formatDuration(far) }}</span>
                <input
                    type="range"
                    min="0"
                    :max="length"
                    step="1"
                    :value="far"
                    class="ui-range min-w-0 flex-1"
                    :style="{ '--ui-range-fill': `${(far / length) * 100}%` }"
                    :aria-label="t(`local.browser.playing.position`)"
                    :aria-valuetext="formatDuration(far)"
                    @input="slid"
                    @change="letGo"
                />
                <span>{{ formatDuration(length) }}</span>
            </div>
            <div v-if="!isBroken" class="flex items-center justify-center gap-4">
                <button
                    v-if="canSkip"
                    type="button"
                    :class="ui.iconButton({ size: `lg`, round: true })"
                    :disabled="!first.can.includes(`previous`)"
                    :aria-label="t(`local.browser.playing.previous`)"
                    @click="emit(`does`, first.id, { do: `previous` })"
                >
                    <Icon name="skip-back" />
                </button>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xl`, round: true, solid: `ink` })"
                    :aria-label="first.going ? t(`local.browser.playing.pause`) : t(`local.browser.playing.play`)"
                    @click="turn(first)"
                >
                    <Icon :name="first.going ? `pause` : `play`" />
                </button>
                <button
                    v-if="canSkip"
                    type="button"
                    :class="ui.iconButton({ size: `lg`, round: true })"
                    :disabled="!first.can.includes(`next`)"
                    :aria-label="t(`local.browser.playing.next`)"
                    @click="emit(`does`, first.id, { do: `next` })"
                >
                    <Icon name="skip-next" />
                </button>
            </div>
            <ul v-if="others.length > 0" class="-mx-1.5 -mb-1.5 flex flex-col border-t border-line pt-1.5">
                <li v-for="one in others" :key="one.id" class="flex items-center gap-1 rounded-md pe-2 transition-colors hover:bg-overlay">
                    <span v-if="one.broke" class="flex size-7 shrink-0 items-center justify-center text-2xs text-danger">
                        <Icon name="exclamation-circle" :aria-label="t(`local.browser.playing.stopped`)" />
                    </span>
                    <button
                        v-else
                        type="button"
                        :class="ui.iconButton({ size: `md` })"
                        :aria-label="one.going ? t(`local.browser.playing.pause`) : t(`local.browser.playing.play`)"
                        @click="turn(one)"
                    >
                        <Icon :name="one.going ? `pause` : `play`" class="text-2xs" />
                    </button>
                    <button type="button" class="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 py-1.5 text-start" @click="go(one)">
                        <span class="min-w-0 flex-1 truncate text-xs text-content">{{ nameOf(one) }}</span>
                        <span v-if="lineOf(one)" class="max-w-28 shrink-0 truncate text-2xs text-muted">{{ lineOf(one) }}</span>
                    </button>
                </li>
            </ul>
            <label v-if="small !== undefined" class="flex cursor-pointer items-center gap-3 border-t border-line pt-3">
                <span class="min-w-0 flex-1 text-xs text-content">{{ t(`local.browser.playing.small`) }}</span>
                <ToggleSwitch :model-value="small" @update:model-value="(on: boolean) => emit(`small`, on)" />
            </label>
        </div>
    </AnchoredOverlay>
</template>
