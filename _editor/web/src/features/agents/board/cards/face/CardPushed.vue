<!-- A push it made itself put its work somewhere on purpose: a fact read on demand, so a glyph whose hover names every
     place, as on its rail row, rather than a line that wrapped to two under a long path. In `faint`, the ink of a
     receipt's landed disc: a push is a settled fact like a landing, and the pencil's link ink (words still waiting) must
     stand apart from both. -->
<script setup lang="ts">
import type { ReachLine } from "../../../../../models/fleet/board/reachLine";

defineProps<{ reach: ReachLine }>();
</script>

<template>
    <span role="img" class="flex shrink-0 items-center text-sm text-faint" :aria-label="reach.text" data-reach v-tooltip.bottom.lines="reach.detail">
        <Icon name="cloud-upload" />
    </span>
</template>
