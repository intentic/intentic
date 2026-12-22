<script setup lang="ts">
import { BrandMark, type IconName } from "@intentic/ui";
import { computed } from "vue";

// A SITE'S BROWSER OPENING, AND THE PAGE OPENING OUT OF IT. While a window starts the stage holds one thing: the site's
// own mark on a tile, its outline drawing round as far as such a wait has usually got, over one line saying what is
// happening. When the page is there it grows out of that tile to fill the stage, as an app opens from its icon, so the
// wait turns into the page rather than being swapped for it. The page is the slot, kept hidden until `open`.

export interface SiteMark {
    readonly name: string;
    readonly logo?: string | undefined;
    readonly icon?: IconName | undefined;
    readonly favicon?: string | undefined;
}

const {
    open,
    mark,
    line,
    share,
    note,
    failed = false,
} = defineProps<{
    // The page is there to be seen.
    readonly open: boolean;
    readonly mark: SiteMark;
    // What is happening, in a few words.
    readonly line: string;
    // How far round the outline is drawn, 0 to 1; absent draws the bare outline.
    readonly share?: number | undefined;
    // A second, quieter line, for a wait that has outrun its usual length.
    readonly note?: string | undefined;
    // It stopped for good: nothing moves, and the mark is out of colour.
    readonly failed?: boolean;
}>();

const drawn = computed(() => (open ? 1 : (share ?? 0)));
</script>

<template>
    <Transition name="opening" appear>
        <div v-show="!open" class="opening pointer-events-none absolute inset-x-0 flex flex-col items-center">
            <div class="opening-mark relative flex items-center justify-center" aria-hidden="true">
                <!-- The mark's own colours as light on the stage behind it, breathing: what says the wait is alive once the outline slows. -->
                <span v-if="!failed" class="opening-light absolute overflow-hidden rounded-full">
                    <BrandMark flush :size="72" :name="mark.name" :logo="mark.logo" :icon="mark.icon" :favicon="mark.favicon" />
                </span>
                <span class="opening-outline absolute inset-0 bg-content/10" />
                <span v-if="!failed" class="opening-glint absolute inset-0">
                    <span
                        class="opening-outline opening-trace absolute inset-0"
                        :class="open ? `opening-trace-done` : ``"
                        :style="{ '--opening-share': drawn }"
                    />
                </span>
                <span class="opening-tile relative flex overflow-hidden bg-card shadow-lg">
                    <BrandMark flush :size="72" :name="mark.name" :logo="mark.logo" :icon="mark.icon" :favicon="mark.favicon" :idle="failed" />
                </span>
            </div>
            <div class="opening-words relative mt-5 flex w-full flex-col items-center gap-1 px-6 text-center" role="status">
                <Transition name="opening-line" mode="out-in">
                    <p :key="line" class="flex items-baseline gap-2 text-sm text-content">
                        <Icon v-if="failed" name="exclamation-triangle" class="text-warning" aria-hidden="true" />
                        <span>{{ line }}</span>
                    </p>
                </Transition>
                <Transition name="opening-line">
                    <p v-if="note" class="text-xs text-muted">{{ note }}</p>
                </Transition>
            </div>
        </div>
    </Transition>
    <Transition name="opened">
        <div v-show="open" class="absolute inset-0">
            <slot />
        </div>
    </Transition>
</template>

<style scoped>
/* How much of the outline is drawn: registered, so it moves between two values rather than jumping. */
@property --opening-drawn {
    syntax: "<number>";
    inherits: false;
    initial-value: 0;
}

/* The tile's centre sits a little above the stage's, for the words under it. The page opens from the same square, so
   the two are placed by the same numbers. */
.opening,
.opened-enter-from {
    --opening-lift: 1.75rem;
    --opening-tile: 4.5rem;
    --opening-corner: 1.25rem;
}
.opening {
    top: calc(50% - var(--opening-lift) - (var(--opening-tile) + 1rem) / 2);
}
.opening-mark {
    width: calc(var(--opening-tile) + 1rem);
    height: calc(var(--opening-tile) + 1rem);
}
.opening-tile,
.opening-light {
    width: var(--opening-tile);
    height: var(--opening-tile);
}
.opening-tile {
    border-radius: var(--opening-corner);
}
.opening-light {
    filter: blur(1.25rem) saturate(2.6);
    animation: opening-breath 2400ms ease-in-out infinite alternate;
}
:root[data-motion="reduced"] .opening-light {
    animation: none;
}
/* A mark's plate is near black here, and gives off nothing unless lifted. */
[data-mode="dark"] .opening-light {
    filter: blur(1.75rem) saturate(2) brightness(1.6);
}
/* A line round the tile, following its corners. */
.opening-outline {
    border-radius: calc(var(--opening-corner) + 0.5rem);
    padding: 2px;
    mask:
        linear-gradient(#000 0 0) content-box exclude,
        linear-gradient(#000 0 0);
}
/* Drawn from the middle of the top edge, brightest at its head. A hair off centre: a column of pixels exactly on the
   centre has no angle to be coloured by, and came out as a tick at the top and the bottom. */
.opening-trace {
    background: conic-gradient(
        at calc(50% + 0.05px) 50%,
        color-mix(in oklab, var(--color-primary-500) 12%, transparent),
        var(--color-primary-500) calc(var(--opening-drawn) * 1turn),
        transparent 0
    );
    /* The clock behind `share` ticks once a second; the outline is drawn through each of them without a step, and out of
       nothing each time it appears. */
    --opening-drawn: var(--opening-share);
    transition: --opening-drawn 1s linear;
}
@starting-style {
    .opening-trace {
        --opening-drawn: 0;
    }
}
.opening-trace-done {
    transition: --opening-drawn 220ms var(--ease-smooth);
}
.opening-glint {
    filter: drop-shadow(0 0 0.375rem color-mix(in oklab, var(--color-primary-500) 45%, transparent));
}

@keyframes opening-breath {
    from {
        opacity: 0.5;
        transform: scale(0.95);
    }
    to {
        opacity: 0.9;
        transform: scale(1.25);
    }
}

/* Arriving: the tile settles into place, then its words. */
.opening-enter-active .opening-mark {
    transition:
        opacity 420ms var(--ease-smooth),
        transform 520ms var(--ease-smooth);
}
.opening-enter-active .opening-words {
    transition: opacity 420ms var(--ease-smooth) 140ms;
}
.opening-enter-active {
    transition: opacity 560ms linear;
}
.opening-enter-from .opening-mark {
    opacity: 0;
    transform: scale(0.88);
}
.opening-enter-from .opening-words {
    opacity: 0;
}

/* Leaving: the words go at once; the tile stays for the page to open over. */
.opening-leave-active {
    transition: opacity 200ms linear 420ms;
}
.opening-leave-active .opening-words {
    transition: opacity 140ms linear;
}
.opening-leave-to,
.opening-leave-to .opening-words {
    opacity: 0;
}

.opening-line-enter-active,
.opening-line-leave-active {
    transition:
        opacity 180ms var(--ease-smooth),
        transform 180ms var(--ease-smooth);
}
.opening-line-enter-from {
    opacity: 0;
    transform: translateY(0.25rem);
}
.opening-line-leave-to {
    opacity: 0;
    transform: translateY(-0.25rem);
}

/* The page opening out of the tile, once its outline has closed: it takes the tile's place, then grows. */
.opened-enter-active {
    transition:
        clip-path 620ms cubic-bezier(0.6, 0, 0.1, 1) 140ms,
        opacity 120ms linear 140ms;
}
.opened-enter-from {
    opacity: 0;
    clip-path: inset(
        calc(50% - var(--opening-lift) - var(--opening-tile) / 2) calc(50% - var(--opening-tile) / 2)
            calc(50% + var(--opening-lift) - var(--opening-tile) / 2) round var(--opening-corner)
    );
}
.opened-enter-to {
    clip-path: inset(0 0 0 round 0.5rem);
}
.opened-leave-active {
    transition: opacity 200ms linear;
}
.opened-leave-to {
    opacity: 0;
}
</style>
