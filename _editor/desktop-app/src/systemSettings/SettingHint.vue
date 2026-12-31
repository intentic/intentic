<!-- The card on the name of a setting that takes something for what it brings (Row.vue `#hint`): what it does in a few
     words, then the two. -->
<script setup lang="ts">
import { Icon, type IconName, toneTint } from "@intentic/ui";

defineProps<{ does: string; brings: string; takes: string; icons: readonly [IconName, IconName] }>();

// The editor's cards draw with _editor/web's explainerAtoms; this window cannot import from there, so what it needs is
// restated here in the same classes (as in BackgroundExplainer.vue).
const BOX = `inline-flex min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs`;
const BRINGS = toneTint(`success`, `strong`, `${BOX} text-content`);
const TAKES = `${BOX} border-dashed border-line text-subtle`;
</script>

<template>
    <div class="flex flex-col gap-3 text-xs">
        <p class="m-0 font-medium text-content">{{ does }}</p>
        <figure class="m-0 flex flex-col items-start gap-1.5 rounded-lg border border-line-subtle bg-canvas/60 p-3">
            <span :class="BRINGS"><Icon :name="icons[0]" class="shrink-0 text-subtle" />{{ brings }}</span>
            <span :class="TAKES"><Icon :name="icons[1]" class="shrink-0" />{{ takes }}</span>
        </figure>
    </div>
</template>
