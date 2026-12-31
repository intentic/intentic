<!-- THAT A PAGE IS ON ITS WAY, along the edge of its own place, whether another loads or its site brings the next one itself
     (page-looks' moves.ts). A site the person pinned has no address bar over it, and what its tab says there is as small as an
     icon, so a press on such a page looked like one that did nothing (2026-12-31, the owner, of YouTube Music's logo).
     It lies on the last two points of what is over the page and never on the page, which the app would have to cut open for it.
     How far it is nobody knows: it sets out at once, goes slower the longer it takes, and goes to the end when the page is
     there. One that is left for another tab is just gone. -->
<script setup lang="ts">
import { computed } from "vue";
import type { LocalBrowserTab } from "../../app/environments/localHost";
import { isUnderWay } from "./localTabs";
import { paneStyles } from "./split/splitLayout";

const { tabs, shares } = defineProps<{
    /** What is in front, side by side. */
    tabs: readonly LocalBrowserTab[];
    shares: readonly number[];
}>();

const places = computed(() => paneStyles(shares));
const underWay = computed(() =>
    tabs.flatMap((tab, at) => {
        const place = places.value[at];
        return isUnderWay(tab) && place !== undefined ? [{ id: tab.id, place }] : [];
    }),
);

const ARRIVES_MS = 280;
const arrive = async (line: Element, done: () => void): Promise<void> => {
    const isHere = tabs.some(({ id }) => String(id) === line.getAttribute(`data-of`));
    const bar = line.firstElementChild;
    if (isHere && bar !== null) {
        const from = getComputedStyle(bar).transform;
        const end = `scaleX(1)`;
        const goes = bar.animate(
            [
                { transform: from, opacity: 1 },
                { transform: end, opacity: 1, offset: 0.5 },
                { transform: end, opacity: 0 },
            ],
            { duration: ARRIVES_MS, easing: `ease-out`, fill: `forwards` },
        );
        await goes.finished.catch(() => undefined);
    }
    done();
};
</script>

<template>
    <div aria-hidden="true" class="pointer-events-none relative z-20 h-0">
        <TransitionGroup :css="false" @leave="arrive">
            <div v-for="one in underWay" :key="one.id" :data-of="one.id" class="absolute bottom-0 h-0.5 overflow-hidden" :style="one.place">
                <div class="page-line size-full origin-left bg-primary-500" />
            </div>
        </TransitionGroup>
    </div>
</template>

<style scoped>
.page-line {
    animation: page-line-goes 12s linear forwards;
}

/* Most of it in the first second, in which most pages are there. */
@keyframes page-line-goes {
    from {
        transform: scaleX(0);
        animation-timing-function: ease-out;
    }

    2% {
        transform: scaleX(0.3);
        animation-timing-function: ease-out;
    }

    12% {
        transform: scaleX(0.65);
        animation-timing-function: ease-out;
    }

    to {
        transform: scaleX(0.94);
    }
}

/* It stands there, and is gone. */
:root[data-motion="reduced"] .page-line {
    transform: none;
    animation: none;
}
</style>
