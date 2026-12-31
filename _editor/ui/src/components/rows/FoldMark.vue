<!-- A fold's chevron (<Fold>), turning as its rows are uncovered. For a press a host draws itself; <Fold>'s own head has one. -->
<script setup lang="ts">
import { FOLD_EASE, FOLD_MS } from "../../motion/fold.js";
import Icon from "../primitives/Icon.vue";

defineProps<{ open: boolean }>();

// It takes the pointer's ink as any hover does, beside the turn.
const TURN = { transition: `rotate ${FOLD_MS}ms ${FOLD_EASE}, color var(--motion-hover)` };
</script>

<template>
    <!-- Rotation, not an icon swap: `chevron-up`/`chevron-down` are two names a caller could get backwards. -->
    <Icon name="chevron-right" class="shrink-0" :class="open ? `rotate-90` : ``" :style="TURN" aria-hidden="true" />
</template>
