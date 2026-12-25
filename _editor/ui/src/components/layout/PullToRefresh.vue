<!-- Pull-to-refresh scroll container. -->
<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { useT } from "../../i18n/index.js";
import { lockAxis } from "../../motion/swipe.js";
import Icon from "../primitives/Icon.vue";

const { onRefresh } = defineProps<{ onRefresh: () => unknown }>();
const t = useT();

const THRESHOLD = 64; // px of pull needed to arm a refresh
const MAX = 96; // px the indicator caps at
const DAMP = 0.5; // rubber-band resistance

const scroller = ref<HTMLElement>();
const pull = ref(0);
const refreshing = ref(false);
let pulling: { readonly id: number; readonly x: number; readonly y: number; originY: number } | undefined;
let decided = false;

const touchOf = (event: TouchEvent): Touch | undefined => [...event.changedTouches].find((touch) => touch.identifier === pulling?.id);

// Non-passive touchmove is attached ONLY while a single-finger touch started at scrollTop 0, so normal scrolling
// runs 100% on the compositor thread without waiting on main-thread JS.
const disarmMove = (): void => {
    scroller.value?.removeEventListener(`touchmove`, onTouchMove);
};

const abort = (): void => {
    pulling = undefined;
    decided = false;
    disarmMove();
    if (!refreshing.value) {
        pull.value = 0;
    }
};

const onTouchStart = (event: TouchEvent): void => {
    // Only arm on a single finger when already scrolled to the very top; a second finger aborts any active pull.
    if (refreshing.value || scroller.value === undefined || event.touches.length !== 1 || scroller.value.scrollTop > 0) {
        abort();
        return;
    }
    const touch = event.changedTouches[0];
    if (touch === undefined) {
        abort();
        return;
    }
    pulling = { id: touch.identifier, x: touch.clientX, y: touch.clientY, originY: touch.clientY };
    decided = false;
    scroller.value.addEventListener(`touchmove`, onTouchMove, { passive: false });
};

const onTouchMove = (event: TouchEvent): void => {
    const touch = pulling === undefined ? undefined : touchOf(event);
    if (pulling === undefined || touch === undefined) {
        return;
    }
    if (!decided) {
        const dy = touch.clientY - pulling.y;
        const axis = lockAxis(touch.clientX - pulling.x, dy);
        if (axis === undefined) {
            return;
        }
        if (axis === `x` || dy <= 0 || !event.cancelable || (scroller.value?.scrollTop ?? 1) > 0) {
            abort();
            return;
        }
        decided = true;
        // Start from where the finger crossed the slop threshold so the list doesn't jump.
        pulling.originY = touch.clientY;
    }
    const dy = touch.clientY - pulling.originY;
    if (dy <= 0) {
        pull.value = 0;
        return;
    }
    if (event.cancelable) {
        event.preventDefault();
    }
    pull.value = Math.min(MAX, dy * DAMP);
};

const onTouchEnd = async (event: TouchEvent): Promise<void> => {
    if (pulling === undefined || touchOf(event) === undefined) {
        return;
    }
    const wasPulled = decided;
    const distance = pull.value;
    pulling = undefined;
    decided = false;
    disarmMove();
    if (!wasPulled || distance < THRESHOLD) {
        pull.value = 0;
        return;
    }
    refreshing.value = true;
    pull.value = THRESHOLD;
    try {
        await onRefresh();
    } finally {
        refreshing.value = false;
        pull.value = 0;
    }
};

const onTouchCancel = (event: TouchEvent): void => {
    if (pulling !== undefined && touchOf(event) !== undefined) {
        abort();
    }
};

onBeforeUnmount(disarmMove);
</script>

<template>
    <div
        ref="scroller"
        class="relative min-h-0 flex-1 overflow-auto"
        style="overscroll-behavior: contain"
        @touchstart.passive="onTouchStart"
        @touchend.passive="onTouchEnd"
        @touchcancel.passive="onTouchCancel"
    >
        <div
            class="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-center overflow-hidden"
            :style="{ height: `${pull}px` }"
            :role="refreshing ? `status` : undefined"
            :aria-label="refreshing ? t(`ui.status.loading`) : undefined"
        >
            <Icon name="refresh" class="text-lg text-muted" :spin="refreshing" :style="{ opacity: Math.min(1, pull / THRESHOLD) }" aria-hidden="true" />
        </div>
        <div :style="pull > 0 ? { transform: `translateY(${pull}px)` } : undefined" :class="{ 'transition-transform': pull === 0 }">
            <slot />
        </div>
    </div>
</template>
