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
        role="img"
        :aria-label="role.label ?? role.id"
        focusable="false"
        fill-rule="evenodd"
    >
        <path :d="mark.path" :fill="mark.ink" />
    </svg>
</template>
