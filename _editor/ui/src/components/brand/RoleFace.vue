<script setup lang="ts">
import { computed } from "vue";
import { FACE_SIZES, type RoleLike } from "./roleFace.js";
import { roleMark } from "./roleMark.js";

const { role, size = FACE_SIZES.card } = defineProps<{ role: RoleLike; size?: number }>();
const mark = computed(() => roleMark(role));
</script>

<template>
    <svg
        class="role-mark block shrink-0"
        viewBox="0 0 32 32"
        :width="size"
        :height="size"
        :style="{ '--role-pigment': mark.pigment }"
        role="img"
        :aria-label="role.label ?? role.id"
        focusable="false"
        fill-rule="evenodd"
    >
        <g v-for="(cut, i) in mark.cuts" :key="i">
            <path :d="cut.body" fill="var(--role-ink)" />
            <path :d="cut.light" fill="var(--role-lit)" />
            <path :d="cut.shade" fill="var(--role-shade)" />
        </g>
    </svg>
</template>

<style scoped>
.role-mark {
    --role-ink: color-mix(in oklab, var(--role-pigment) 64%, var(--color-content));
    --role-lit: color-mix(in oklab, var(--role-ink) 70%, white);
    --role-shade: color-mix(in oklab, var(--role-ink) 70%, black);
}
</style>
