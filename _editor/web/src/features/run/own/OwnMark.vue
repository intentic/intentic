<!-- An app of the reader's own repositories as an icon: its initials on a pane of glass in its repository's colour. No brand
     and no picture exists for it, and a solid tile with a letter reads as an installed program whose icon did not load; on
     glass it is told from those at a glance. A program nobody's repository is known for has no colour. -->
<script setup lang="ts">
import { basePx, initialsOf } from "@intentic/ui";
import { computed } from "vue";
import { identityHue } from "../../../lib/identityHue";
import { markCorner } from "../apps/iconGrid";

const { name, repo, size } = defineProps<{
    name: string;
    repo: string | undefined;
    /** Pixels at the default text size. */
    size: number;
}>();

const letters = computed(() => initialsOf(name) ?? `?`);
const tint = computed(() => (repo === undefined ? `var(--color-muted)` : `hsl(${identityHue(repo)} 48% 54%)`));
</script>

<template>
    <span
        class="own-mark flex shrink-0 items-center justify-center leading-none font-semibold tracking-tight select-none"
        :style="{ '--own-tint': tint, width: basePx(size), height: basePx(size), borderRadius: basePx(markCorner(size)), fontSize: basePx(size * 0.36) }"
        aria-hidden="true"
        >{{ letters }}</span
    >
</template>

<style scoped>
/* A pane lit from above: the tint thins down it, a rim of itself round it and a glint along the top. Mixed with the look's
   own ink and nothing opaque, so it is glass by day and by night. */
.own-mark {
    color: color-mix(in oklab, var(--own-tint) 34%, var(--color-content));
    background: linear-gradient(165deg, color-mix(in oklab, var(--own-tint) 24%, transparent), color-mix(in oklab, var(--own-tint) 9%, transparent));
    box-shadow:
        inset 0 1px 0 rgb(255 255 255 / 0.16),
        inset 0 0 0 1px color-mix(in oklab, var(--own-tint) 26%, transparent);
}
</style>
